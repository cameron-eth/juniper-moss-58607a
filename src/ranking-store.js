import {creatorIds,creatorFor,creatorFilter} from './creators.js';
import {database,rows} from './db.js';
import {isPartitioned,partitionName,runLiteral,runPartitions} from './cloud-snapshots.js';
export function leagueRanks(leagues){
 const groups=new Map();
 for(const league of leagues||[]){
  if(!Number.isFinite(league.score))continue;
  const key=JSON.stringify([league.cohort,league.season]);
  if(!groups.has(key))groups.set(key,[]);groups.get(key).push(league);
 }
 const result=[];
 for(const group of groups.values()){
  group.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  let rank=0;
  group.forEach((league,i)=>{if(i===0||league.score!==group[i-1].score)rank=i+1;
   const eligible=group.filter(l=>l.coverageReady);
   const ranked=league.coverageReady&&eligible.length>=5;
   const publishedRank=ranked?1+eligible.filter(l=>l.score>league.score).length:null;
   result.push({...league,rank:publishedRank,observedPosition:rank,population:group.length,eligiblePopulation:eligible.length,minimumPopulation:5,rankBasis:'Imported league-seasons in the same format group and season',scoreType:'League strength index',status:!ranked?'insufficient_evidence':league.provisional?'provisional':'ranked'});
  });
 }
 return result;
}
// Publishes a run. db is a transaction ({query}) or anything with transaction(fn), which lets a
// partitioned publish use short transactions of its own (see below).
//
// Unpartitioned tables (local and test databases): the run replaces the one before it in one
// transaction. Emptying the tables first (TRUNCATE is transactional: a failed publish keeps the old
// run) means they hold one run, not two; inserting beside the old run and then deleting it left each
// table twice its size for good (1.4 GB for 0.7 GB of rows).
//
// Partitioned by run (the cloud worker, whose tables the site reads live): nothing here may take a
// lock that site reads wait for. The run's partition is built as a table of its own and attached
// (ATTACH takes a lock readers don't conflict with), then loaded and the pointer moved in one
// transaction. The replaced run is removed by dropStaleRuns, which needs a connection outside any
// transaction: here when db has one (query and transaction), otherwise by the caller (the cloud sync).
export async function publishRankings(db,result){
 const step=fn=>typeof db.transaction==='function'?db.transaction(fn):fn(db);
 const runId=result.generatedAt;
 const partitioned=await step(async tx=>await isPartitioned(tx,'ranking_rows')&&await isPartitioned(tx,'league_ranking_rows'));
 if(!partitioned){await step(tx=>loadRun(tx,result,{truncate:true}));return;}
 const reused=[];
 for(const table of ['ranking_rows','league_ranking_rows']){
  const name=partitionName(table,runId);
  await step(async tx=>{
   await tx.query("SET LOCAL lock_timeout='5s'");
   if((await runPartitions(tx,table)).includes(name)){reused.push(name);return;}
   await tx.query(`CREATE TABLE ${name} (LIKE ${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
   await tx.query(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`);
   await tx.query(`ALTER TABLE ${table} ATTACH PARTITION ${name} FOR VALUES IN (${runLiteral(runId)})`);
  });
 }
 await step(async tx=>{
  // Only when the same run is published again; readers of the published run never wait here.
  for(const name of reused)await tx.query(`DELETE FROM ${name}`);
  await loadRun(tx,result,{truncate:false});
 });
 if(typeof db.query==='function'&&typeof db.transaction==='function'){
  try{await dropStaleRuns(db,runId);}
  catch(error){console.error('Replaced ranking run kept until the next cleanup:',error.message);}
 }
}
// Removes every run partition except keep's, without blocking readers: DETACH ... CONCURRENTLY
// waits for queries still reading a partition instead of locking new ones out, and the detached
// table is then dropped. A detach that was interrupted is finished first. db.query must run outside
// a transaction. Returns the dropped names.
export async function dropStaleRuns(db,keep){
 const dropped=[];
 if(!keep)return dropped;
 for(const table of ['ranking_rows','league_ranking_rows']){
  if(!(await isPartitioned(db,table)))continue;
  const {rows:children}=await db.query('SELECT c.relname AS name,i.inhdetachpending AS pending FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE i.inhparent=to_regclass($1)',[table]);
  for(const {name,pending} of children){
   if(name===partitionName(table,keep))continue;
   await db.query(`ALTER TABLE ${table} DETACH PARTITION ${name} ${pending?'FINALIZE':'CONCURRENTLY'}`);
   await db.query(`DROP TABLE ${name}`);
   dropped.push(name);
  }
 }
 return dropped;
}
async function loadRun(tx,result,{truncate}){
 const runId=result.generatedAt;
 if(truncate)await tx.query('TRUNCATE ranking_rows, league_ranking_rows');
 for(let i=0;i<(result.career||[]).length;i+=500){
  const batch=result.career.slice(i,i+500).map(m=>({manager_id:m.id,cohort:m.cohort,ranked:m.rank!=null,rank:m.rank,score:m.score,games:m.games,provisional:m.provisional,payload:m}));
  await tx.query(`INSERT INTO ranking_rows(run_id,manager_id,cohort,ranked,rank,score,games,provisional,payload)
   SELECT $1,manager_id,cohort,ranked,rank,score,games,provisional,payload
   FROM jsonb_to_recordset($2::jsonb) AS x(manager_id text,cohort text,ranked boolean,rank int,score double precision,games int,provisional boolean,payload jsonb)
   ON CONFLICT(run_id,cohort,manager_id) DO NOTHING`,[runId,JSON.stringify(batch)]);
 }
 const leagueRows=leagueRanks(result.leagues);
 for(let i=0;i<leagueRows.length;i+=500){
  await tx.query(`INSERT INTO league_ranking_rows(run_id,league_id,payload)
   SELECT $1,x->>'id',x FROM jsonb_array_elements($2::jsonb) x
   ON CONFLICT(run_id,league_id) DO UPDATE SET payload=excluded.payload`,[runId,JSON.stringify(leagueRows.slice(i,i+500))]);
 }
 const counts=Object.fromEntries(['redraft','dynasty'].map(c=>[c,(result.career||[]).filter(m=>m.cohort===c).length]));
 await tx.query(`INSERT INTO app_state(key,value) VALUES('rankings',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[JSON.stringify({runId,generatedAt:result.generatedAt,counts,algorithmVersion:result.algorithmVersion||result.career?.[0]?.scoreVersion||'unknown'})]);
}
// The published run. The serving database normally holds a copy made by the cloud sync. When its
// app_state has a 'rankings_live' entry ({schema}), the run is read where the worker publishes it
// (that schema's ranking tables), so a new run is live as soon as the worker commits it. If that
// schema can't be read, the copy is served.
const identifier=/^[a-z_][a-z0-9_]{0,62}$/;
export async function rankingMeta(){
 const state=Object.fromEntries((await rows("SELECT key,value FROM app_state WHERE key IN ('rankings','rankings_live')")).map(r=>[r.key,r.value]));
 const schema=state.rankings_live?.schema;
 if(typeof schema==='string'&&identifier.test(schema)){
  try{
   const live=(await rows(`SELECT value FROM ${schema}.app_state WHERE key='rankings'`))[0]?.value;
   if(live?.runId)return {...live,schema};
  }catch(error){console.error('Live rankings unavailable; serving the copied run:',error.message);}
 }
 return state.rankings||{runId:null,generatedAt:null,counts:{}};
}
// The table holding meta's run.
export function rankingTable(meta,table){
 if(!['ranking_rows','league_ranking_rows','ranking_activity'].includes(table))throw Error('Unsupported ranking table');
 return typeof meta?.schema==='string'&&identifier.test(meta.schema)?`${meta.schema}.${table}`:table;
}
export async function rankingPage({cohort='redraft',confidence='all',after='',limit=50,q='',creators=false}={}){
 creators=creatorFilter(creators);
 if(!['redraft','dynasty'].includes(cohort))throw Error('Invalid ranking group');
 if(typeof q!=='string'||q.length>80)throw Error('Invalid username search');
 q=q.trim().replace(/^@/,'').toLowerCase();
 if(!['all','established'].includes(confidence))throw Error('Invalid confidence');
 const size=Math.max(1,Math.min(100,Number(limit)||50)),meta=await rankingMeta();
 if(!meta.runId)return {managers:[],nextCursor:null,generatedAt:null,total:0};
 const args=[meta.runId,cohort],conditions=['run_id=$1','cohort=$2'];
 if(creators){args.push(creatorIds);conditions.push(`manager_id=ANY($${args.length}::text[])`);}
 if(confidence==='established')conditions.push('NOT provisional');
 if(q){args.push(q.replace(/[\\%_]/g,'\\$&')+'%');conditions.push(`lower(payload->>'username') LIKE $${args.length}`);}
 const table=rankingTable(meta,'ranking_rows');
 const total=(q||creators)?Number((await rows(`SELECT count(*) AS count FROM ${table} WHERE ${conditions.join(' AND ')}`,args))[0].count):meta.counts[cohort]||0;
 if(after){
  let c;try{c=JSON.parse(Buffer.from(after,'base64url').toString());}catch{throw Error('Invalid ranking cursor');}
  if(c.runId!==meta.runId)return {managers:[],nextCursor:null,generatedAt:meta.generatedAt,total:meta.counts[cohort]||0,reset:true};
  if(typeof c.ranked!=='boolean'||!Number.isFinite(c.score)||typeof c.id!=='string'||c.cohort!==cohort||(c.q||'')!==q||(c.confidence||'all')!==confidence||Boolean(c.creators)!==creators)throw Error('Invalid ranking cursor');
  const offset=args.length;args.push(c.ranked,c.score,c.id);
  conditions.push(`(ranked,coalesce(score,-1),manager_id COLLATE "C") < ($${offset+1},$${offset+2},$${offset+3} COLLATE "C")`);
 }
 args.push(size+1);
 const result=await rows(`SELECT payload - ARRAY['leagues','leagueStrengths','seasonResults','recordSources','seasons'] AS payload,ranked,coalesce(score,-1) score,manager_id FROM ${table} WHERE ${conditions.join(' AND ')}
 ORDER BY ranked DESC,coalesce(score,-1) DESC,manager_id COLLATE "C" DESC LIMIT $${args.length}`,args);
 const more=result.length>size,page=result.slice(0,size),last=page.at(-1);
 return {managers:page.map(r=>({...r.payload,creator:creatorFor(r.manager_id)})),nextCursor:more?Buffer.from(JSON.stringify({runId:meta.runId,cohort,q,confidence,creators,ranked:last.ranked,score:last.score,id:last.manager_id})).toString('base64url'):null,generatedAt:meta.generatedAt,total};
}
export async function managerRankings(id){
 const meta=await rankingMeta();
 return (await rows(`SELECT payload FROM ${rankingTable(meta,'ranking_rows')} WHERE run_id=$1 AND manager_id=$2`,[meta.runId,id])).map(r=>r.payload);
}
export async function migrateRankingSnapshot(){
 const meta=await rankingMeta();if(meta.runId&&(await rows('SELECT 1 FROM league_ranking_rows WHERE run_id=$1 LIMIT 1',[meta.runId])).length)return;
 const old=(await rows('SELECT payload FROM rating_runs ORDER BY created_at DESC LIMIT 1'))[0]?.payload;
 if(old?.generatedAt)await (await database()).transaction(tx=>publishRankings(tx,old));
}
