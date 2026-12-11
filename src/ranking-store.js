import {creatorIds,creatorFor,creatorFilter} from './creators.js';
import {database,rows} from './db.js';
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
export async function publishRankings(tx,result){
 const runId=result.generatedAt;
 // A run replaces the one before it. Emptying the tables first (TRUNCATE is transactional: a failed
 // publish keeps the old run) means they hold one run, not two; inserting beside the old run and
 // then deleting it left each table twice its size for good (1.4 GB for 0.7 GB of rows).
 await tx.query('TRUNCATE ranking_rows, league_ranking_rows');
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
export async function rankingMeta(){return (await rows("SELECT value FROM app_state WHERE key='rankings'"))[0]?.value||{runId:null,generatedAt:null,counts:{}};}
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
 const total=(q||creators)?Number((await rows(`SELECT count(*) AS count FROM ranking_rows WHERE ${conditions.join(' AND ')}`,args))[0].count):meta.counts[cohort]||0;
 if(after){
  let c;try{c=JSON.parse(Buffer.from(after,'base64url').toString());}catch{throw Error('Invalid ranking cursor');}
  if(c.runId!==meta.runId)return {managers:[],nextCursor:null,generatedAt:meta.generatedAt,total:meta.counts[cohort]||0,reset:true};
  if(typeof c.ranked!=='boolean'||!Number.isFinite(c.score)||typeof c.id!=='string'||c.cohort!==cohort||(c.q||'')!==q||(c.confidence||'all')!==confidence||Boolean(c.creators)!==creators)throw Error('Invalid ranking cursor');
  const offset=args.length;args.push(c.ranked,c.score,c.id);
  conditions.push(`(ranked,coalesce(score,-1),manager_id COLLATE "C") < ($${offset+1},$${offset+2},$${offset+3} COLLATE "C")`);
 }
 args.push(size+1);
 const result=await rows(`SELECT payload - ARRAY['leagues','leagueStrengths','seasonResults','recordSources','seasons'] AS payload,ranked,coalesce(score,-1) score,manager_id FROM ranking_rows WHERE ${conditions.join(' AND ')}
 ORDER BY ranked DESC,coalesce(score,-1) DESC,manager_id COLLATE "C" DESC LIMIT $${args.length}`,args);
 const more=result.length>size,page=result.slice(0,size),last=page.at(-1);
 return {managers:page.map(r=>({...r.payload,creator:creatorFor(r.manager_id)})),nextCursor:more?Buffer.from(JSON.stringify({runId:meta.runId,cohort,q,confidence,creators,ranked:last.ranked,score:last.score,id:last.manager_id})).toString('base64url'):null,generatedAt:meta.generatedAt,total};
}
export async function managerRankings(id){
 const meta=await rankingMeta();
 return (await rows('SELECT payload FROM ranking_rows WHERE run_id=$1 AND manager_id=$2',[meta.runId,id])).map(r=>r.payload);
}
export async function migrateRankingSnapshot(){
 const meta=await rankingMeta();if(meta.runId&&(await rows('SELECT 1 FROM league_ranking_rows WHERE run_id=$1 LIMIT 1',[meta.runId])).length)return;
 const old=(await rows('SELECT payload FROM rating_runs ORDER BY created_at DESC LIMIT 1'))[0]?.payload;
 if(old?.generatedAt)await (await database()).transaction(tx=>publishRankings(tx,old));
}
