import {rankingComputationActive,computeManager} from './service.js';
import {selectBatch,transferBatch} from './sync-batch.js';
import {createHash} from 'node:crypto';
import {servingTables,servingRecord} from './cloud-records.js';
import pg from 'pg';
import {postgresOptions} from './postgres.js';
import {database,rows} from './db.js';
import {requestLookup} from './lookup.js';
import {lookupActions} from './lookup-requests.js';
import {upsertSql} from './cloud-upsert.js';
import {placeProfile} from './profile-placement.js';
import {nextDailyIo} from './daily-io.js';
import {dailyLimits,publishHourUtc,intakeFor} from './schedule.js';
import {rankingMeta,dropStaleRuns} from './ranking-store.js';
import {snapshotTables as partitionedSnapshots,isPartitioned,ensureRunPartition,dropRunPartitions,runPartitionExists,partitionSnapshotTable} from './cloud-snapshots.js';
const tables={
 managers:['id'],leagues:['id'],memberships:['league_id','roster_id'],games:['id'],
 week_sync:['league_id','week'],weekly_scores:['league_id','week','roster_id'],brackets:['league_id'],
 league_users:['league_id','manager_id'],jobs:['id'],league_ranking_rows:['run_id','league_id'],ranking_rows:['run_id','cohort','manager_id'],app_state:['key']
};
let remote,initialized=false,busy=false,lastCountsAt=0,leaguesChanged=true,profileBudget=0;
const snapshotTables=new Set(["ranking_rows","league_ranking_rows","app_state"]);
const columns=new Map();
const compact=()=>process.env.CLOUD_SERVING_ONLY==='1';
// Live rankings (CLOUD.md): the site reads the ranking where this worker publishes it, instead of a
// copy in the serving schema. The serving copy is then neither loaded nor dropped by the sync.
const live=()=>process.env.CLOUD_RANKINGS_LIVE==='1';
const identifier=/^[a-z_][a-z0-9_]{0,62}$/;
// insertOnly: dependency rows only need to exist, so parents are inserted when missing and otherwise
// left alone; their own changes arrive through the outbox. See src/cloud-upsert.js.
async function writeRemote(table,records,{insertOnly=false}={}){
 if(!records.length)return;
 if(!tables[table])throw Error('Unsupported sync table');
 if(compact()&&!servingTables.has(table))return;
 if(compact())records=records.map(r=>servingRecord(table,r));
 if(!columns.has(table)){
  const {rows:list}=await remote.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1 ORDER BY ordinal_position",[table]);
  columns.set(table,list.map(c=>c.column_name));
 }
 const {rows:[result]}=await remote.query(upsertSql(table,tables[table],columns.get(table),{insertOnly}),[JSON.stringify(records)]);
 if(table==='leagues'&&result.changed)leaguesChanged=true;
}
async function upsert(table,records){
 if(!records.length)return;
 if(!tables[table])throw Error('Unsupported sync table');
 if(compact()&&!servingTables.has(table))return;
 // Materialize dependency records before beginning network writes. No local
 // transaction or cursor stays open while the cloud acknowledges a batch.
 const parentKeys={ranking_rows:['manager_id'],memberships:['manager_id'],games:['a','b'],league_users:['manager_id']};
 const ids=[...new Set(records.flatMap(r=>(parentKeys[table]||[]).map(k=>r[k])).filter(Boolean))];
 const managers=ids.length?await rows('SELECT * FROM managers WHERE id=ANY($1::text[])',[ids]):[];
 const leagueIds=['memberships','games','week_sync','weekly_scores','brackets','league_users'].includes(table)?[...new Set(records.map(r=>r.league_id))]:[];
 const leagues=leagueIds.length?await rows('SELECT * FROM leagues WHERE id=ANY($1::text[])',[leagueIds]):[];
 for(let i=0;i<managers.length;i+=500)await writeRemote('managers',managers.slice(i,i+500),{insertOnly:true});
 for(let i=0;i<leagues.length;i+=500)await writeRemote('leagues',leagues.slice(i,i+500),{insertOnly:true});
 await writeRemote(table,records);
}
async function initialize(){
 if(initialized)return;
 const db=await database();
 if(!remote){// The local database (PGlite) runs on this thread; a long local query can delay a connection
 // handshake by tens of seconds, so allow 60 s before calling it a timeout.
 remote=new pg.Pool({...postgresOptions(process.env.SYNC_DATABASE_URL),max:2,connectionTimeoutMillis:60000,idleTimeoutMillis:20000,query_timeout:30000,statement_timeout:25000});remote.on('error',error=>console.error('Cloud connection interrupted:',error.message));}
 if(!compact())await remote.query('ALTER TABLE weekly_scores ADD COLUMN IF NOT EXISTS max_points DOUBLE PRECISION');
 await db.query('CREATE TABLE IF NOT EXISTS sync_outbox(id BIGSERIAL PRIMARY KEY,table_name TEXT NOT NULL,row_data JSONB NOT NULL)');
 await db.query('CREATE TABLE IF NOT EXISTS sync_progress(table_name TEXT PRIMARY KEY,row_offset INT NOT NULL DEFAULT 0,complete BOOLEAN NOT NULL DEFAULT false)');
 await db.query('ALTER TABLE sync_progress ADD COLUMN IF NOT EXISTS row_cursor JSONB');
 await db.query('ALTER TABLE sync_progress ADD COLUMN IF NOT EXISTS source_version TEXT');
 await db.query(`CREATE OR REPLACE FUNCTION queue_cloud_sync() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO sync_outbox(table_name,row_data) VALUES(TG_TABLE_NAME,to_jsonb(NEW)); RETURN NEW; END $$`);
 for(const table of Object.keys(tables)){
  if(snapshotTables.has(table)||(compact()&&!servingTables.has(table))){await db.query(`DROP TRIGGER IF EXISTS ${table}_cloud_sync ON ${table}`);continue;}
  await db.query(`INSERT INTO sync_progress(table_name) VALUES($1) ON CONFLICT DO NOTHING`,[table]);
  const exists=await db.query('SELECT 1 FROM pg_trigger WHERE tgname=$1',[table+'_cloud_sync']);
  if(!exists.rows.length)await db.query(`CREATE TRIGGER ${table}_cloud_sync AFTER INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION queue_cloud_sync()`);
 }
 if(live())await prepareLiveRankings(db);
 const destination=createHash('sha256').update(process.env.SYNC_DATABASE_URL).digest('hex');
 const previous=(await rows("SELECT value FROM app_state WHERE key='sync_destination'"))[0]?.value;
 if(previous!==destination){
  await db.transaction(async tx=>{
   await tx.query('UPDATE sync_progress SET row_offset=0,row_cursor=NULL,source_version=NULL,complete=false');
   await tx.query("INSERT INTO app_state VALUES('sync_destination',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(destination)]);
  });
 }
 initialized=true;
}
// The site's database role reads this worker's ranking tables: per-run partitions (a run is published
// without locking readers out, src/ranking-store.js), SELECT on the tables it reads, and row policies
// limiting it to them (app_state: the 'rankings' pointer only). Run on every start; idempotent.
export async function prepareLiveRankings(db){
 const reader=process.env.CLOUD_RANKINGS_READER||'sleeper_rank';
 if(!identifier.test(reader))throw Error('Invalid CLOUD_RANKINGS_READER');
 for(const table of partitionedSnapshots){
  if(await isPartitioned(db,table))continue;
  const started=Date.now(),result=await db.withClient(client=>partitionSnapshotTable(client,table));
  console.log(`Ranking table ${table} partitioned by run: ${result.rows} rows of run ${result.runId} kept (${Math.round((Date.now()-started)/1000)} s)`);
 }
 const schema=(await rows('SELECT current_schema() AS schema'))[0].schema;
 if(!(await rows('SELECT has_schema_privilege($1,$2,$3) AS ok',[reader,schema,'USAGE']))[0].ok)await db.query(`GRANT USAGE ON SCHEMA ${schema} TO ${reader}`);
 for(const table of ['ranking_rows','league_ranking_rows','app_state','ranking_activity'])
  if(!(await rows('SELECT has_table_privilege($1,to_regclass($2),$3) AS ok',[reader,table,'SELECT']))[0].ok)await db.query(`GRANT SELECT ON ${table} TO ${reader}`);
 for(const [table,rule] of [['ranking_rows','true'],['league_ranking_rows','true'],['app_state',"key='rankings'"]]){
  if((await rows('SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename=$1 AND policyname=$2',[table,'live_rankings_read'])).length)continue;
  await db.query(`CREATE POLICY live_rankings_read ON ${table} FOR SELECT TO ${reader} USING (${rule})`);
 }
 return schema;
}
// New requests are started a few at a time; every request with a job is checked on each pass, so
// one request that can never finish no longer hides the ones behind it.
async function processRequests(){
 const {rows:requests}=await remote.query("SELECT * FROM lookup_requests WHERE status IN ('queued','running') ORDER BY (local_job_id IS NOT NULL),created_at LIMIT 200");
 for(const request of requests.filter(r=>!r.local_job_id).slice(0,10)){
  try{
   const job=await requestLookup(request.username);
   await remote.query("UPDATE lookup_requests SET local_job_id=$2,manager_id=$3,status='running' WHERE id=$1",[request.id,job.jobId,job.managerId]);
  }catch(error){
   if(error.message.includes('was not found'))await remote.query("UPDATE lookup_requests SET status='not_found' WHERE id=$1",[request.id]);
   else throw error;
  }
 }
 const tracked=requests.filter(r=>r.local_job_id);
 if(!tracked.length)return;
 const jobs=await rows('SELECT j.id,j.status,j.created_at,(SELECT max(t.updated_at) FROM tasks t WHERE t.job_id=j.id) AS finished_at FROM jobs j WHERE j.id=ANY($1::text[])',[tracked.map(r=>r.local_job_id)]);
 // Do not finish a request before a ranking snapshot containing its results reaches the cloud.
 const published=live()?await rankingMeta():(await remote.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0]?.value;
 for(const action of lookupActions(tracked,jobs,published)){
  if(action.type==='requeue'){await remote.query("UPDATE lookup_requests SET status='queued',local_job_id=NULL WHERE id=$1 AND local_job_id=$2",[action.request.id,action.request.local_job_id]);continue;}
  if(action.type==='publish'){
   // A profile computation reads every local game (about two minutes), so at most one per sync
   // tick; the rest wait for later ticks. On failure the request waits for the daily publish.
   if(profileBudget<1)continue;profileBudget--;
   try{await publishProfile(action.request.manager_id,published);}
   catch(error){console.error('Profile publish deferred:',error.message);continue;}
  }
  await remote.query('UPDATE lookup_requests SET status=$2 WHERE id=$1',[action.request.id,action.status]);
 }
}
// Lookups don't wait for the daily publish: compute this one manager and write only their 1-2 rows
// into the published run (src/profile-placement.js).
async function publishProfile(managerId,published){
 if(!managerId||!published?.runId)throw Error('No published ranking run');
 if(live()){
  // Into this worker's published run, which the site reads.
  const db=await database();
  const records=await placeProfile((sql,args)=>db.query(sql,args),published.runId,managerId,await computeManager(managerId));
  for(const r of records)await db.query(`INSERT INTO ranking_rows(run_id,cohort,manager_id,ranked,rank,score,games,provisional,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
   ON CONFLICT(run_id,cohort,manager_id) DO UPDATE SET ranked=excluded.ranked,rank=excluded.rank,score=excluded.score,games=excluded.games,provisional=excluded.provisional,payload=excluded.payload`,
   [r.run_id,r.cohort,r.manager_id,r.ranked,r.rank,r.score,r.games,r.provisional,JSON.stringify(r.payload)]);
  return;
 }
 const records=await placeProfile((sql,args)=>remote.query(sql,args),published.runId,managerId,await computeManager(managerId));
 if(records.length)await upsert('ranking_rows',records);
}
async function syncLatestRankings(deadline){
 if(live())return pointAtLiveRankings();
 // Back to the copy: the site stops reading this worker's tables.
 await remote.query("DELETE FROM app_state WHERE key='rankings_live'");
 const meta=await rankingMeta();if(!meta.runId)return;
 const published=(await remote.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0]?.value;
 const freshness=m=>Math.max(...['generatedAt','scoreUpdatedAt','lastProfilePublishedAt'].map(k=>Date.parse(m?.[k])||0));
 if(freshness(meta)<freshness(published))return;
 // Partitioned snapshot tables: drop runs that are neither published nor being loaded, including
 // a previous run whose drop timed out behind readers.
 const partitioned=new Set();
 for(const table of partitionedSnapshots)if(await isPartitioned(remote,table))partitioned.add(table);
 if(partitioned.size)await withRemoteClient(async client=>{for(const table of partitioned)await dropRunPartitions(client,table,[published?.runId,meta.runId]);});
 const version=JSON.stringify([meta.runId,meta.scoreUpdatedAt||null,meta.algorithmVersion||null,meta.lastProfilePublishedAt||null]);
 const publishedVersion=JSON.stringify([published?.runId,published?.scoreUpdatedAt||null,published?.algorithmVersion||null,published?.lastProfilePublishedAt||null]);
 if(version===publishedVersion&&(!compact()||published.servingComplete===true))return;
 const db=await database();
 for(const table of ['ranking_rows','league_ranking_rows']){
  const name='snapshot:'+table,keys=tables[table];
  await db.query(`INSERT INTO sync_progress(table_name,source_version) VALUES($1,$2) ON CONFLICT(table_name) DO UPDATE SET row_cursor=CASE WHEN sync_progress.source_version IS DISTINCT FROM $2 THEN NULL ELSE sync_progress.row_cursor END,complete=CASE WHEN sync_progress.source_version IS DISTINCT FROM $2 THEN false ELSE sync_progress.complete END,source_version=$2`,[name,version]);
  // A new run sits beside the published one until the pointer moves. Skip the publish (yesterday's
  // rankings stay live) rather than let it push the database past its storage budget mid-load.
  if(partitioned.has(table)&&!(await withRemoteClient(client=>runPartitionExists(client,table,meta.runId)))&&!(await publishFits(table)))return;
  // A newly created partition is empty, so any earlier progress for this run no longer applies.
  if(partitioned.has(table)&&await withRemoteClient(client=>ensureRunPartition(client,table,meta.runId)))
   await db.query('UPDATE sync_progress SET row_cursor=NULL,complete=false WHERE table_name=$1',[name]);
  let progress=(await rows('SELECT * FROM sync_progress WHERE table_name=$1',[name]))[0];
  while(!progress.complete&&Date.now()<deadline){
   progress=await transferBatch({keys,cursor:progress.row_cursor||progress.cursor,read:async(cursor,limit)=>{const q=selectBatch(table,keys,cursor,limit,{key:'run_id',value:meta.runId});return rows(q.sql,q.values);},push:batch=>upsert(table,batch),checkpoint:(cursor,complete)=>db.query('UPDATE sync_progress SET row_cursor=$2,complete=$3 WHERE table_name=$1',[name,JSON.stringify(cursor),complete])});
  }
  if(!progress.complete)return;
 }
 const current=await rankingMeta();
 if(version!==JSON.stringify([current.runId,current.scoreUpdatedAt||null,current.algorithmVersion||null,current.lastProfilePublishedAt||null]))return;
 // Switch the published pointer only after every batch is acknowledged.
 await upsert('app_state',[{key:'rankings',value:{...meta,servingComplete:true}}]);
 for(const table of ['ranking_rows','league_ranking_rows']){
  if(!partitioned.has(table)){await remote.query(`DELETE FROM ${table} WHERE run_id<>$1`,[meta.runId]);continue;}
  // A lock timeout here is retried on the next tick by the cleanup above.
  try{await withRemoteClient(client=>dropRunPartitions(client,table,[meta.runId]));}
  catch(error){console.error(`Old ${table} run kept until next sync:`,error.message);}
 }
}
// Room is needed for the run about to be loaded, which is as large as the local copy of it (one run,
// same rows). A run can be much larger than the published one, so that one's size is no guide.
async function publishFits(table){
 const limit=Number(process.env.CLOUD_SYNC_MAX_MB||700)*1024*1024;
 const pending=table==='ranking_rows'?['ranking_rows','league_ranking_rows']:[table];
 const run=Number((await rows('SELECT coalesce(sum(pg_total_relation_size(to_regclass(t))),0)::bigint AS bytes FROM unnest($1::text[]) t',[pending]))[0].bytes);
 const db=Number((await remote.query('SELECT pg_database_size(current_database())::bigint AS db')).rows[0].db);
 if(db+run<=limit)return true;
 console.error(`Ranking publish skipped: ${Math.round(db/1048576)} MB database + ${Math.round(run/1048576)} MB new run exceeds CLOUD_SYNC_MAX_MB`);
 return false;
}
// Over budget, an unpublished run is the one thing that can go: superseded runs, and a run still
// being loaded (it is loaded again once it fits). Without this a load that crossed the budget
// paused the whole sync, including the step that would have removed it.
async function dropUnpublishedRuns(){
 const published=(await remote.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0]?.value;
 if(!published?.runId)return [];
 const dropped=[];
 for(const table of partitionedSnapshots){
  if(!(await isPartitioned(remote,table)))continue;
  dropped.push(...await withRemoteClient(client=>dropRunPartitions(client,table,[published.runId])));
 }
 if(dropped.length)console.error('Over storage budget: dropped unpublished ranking runs',dropped.join(', '));
 return dropped;
}
// Points the site at this worker's published run, and removes runs it has replaced (the ranking
// thread publishes inside transactions, where a run can't be detached without blocking readers).
async function pointAtLiveRankings(){
 const db=await database(),meta=await rankingMeta();
 if(!meta.runId)return;
 const schema=(await rows('SELECT current_schema() AS schema'))[0].schema;
 const current=(await remote.query("SELECT value FROM app_state WHERE key='rankings_live'")).rows[0]?.value;
 if(current?.schema!==schema){
  await upsert('app_state',[{key:'rankings_live',value:{schema,since:new Date().toISOString()}}]);
  console.log(`Site now reads rankings live from ${schema} (run ${meta.runId})`);
 }
 try{await dropStaleRuns(db,meta.runId);}
 catch(error){console.error('Replaced ranking run kept until next sync:',error.message);}
}
async function withRemoteClient(fn){
 const client=await remote.connect();
 try{return await fn(client);}finally{client.release();}
}
// Overview totals without scanning: managers/leagues/games come from the planner's row estimates
// (reltuples, or the live-tuple counter when it is newer). League backlogs are counted exactly (one
// pass over leagues), but only after this process changed a league row, since nothing else writes
// cloud leagues.
async function cloudTotals(previous){
 const {rows:estimates}=await remote.query(`SELECT c.relname,greatest(c.reltuples,coalesce(s.n_live_tup,0))::bigint n FROM pg_class c LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
 WHERE c.oid=ANY(ARRAY[to_regclass('managers'),to_regclass('leagues'),to_regclass('games')]::oid[])`);
 const counts=Object.fromEntries(['managers','leagues','games'].map(name=>[name,Number(estimates.find(r=>r.relname===name)?.n||0)]));
 const backlog=['pending_leagues','discovery_backlog','import_backlog'];
 for(const key of backlog)counts[key]=previous?.[key];
 if(leaguesChanged||backlog.some(key=>!Number.isFinite(counts[key]))){
  leaguesChanged=false;
  try{Object.assign(counts,(await remote.query(`SELECT count(*) FILTER (WHERE coverage='pending')::int AS pending_leagues,
   count(*) FILTER (WHERE coverage='pending' AND eligible)::int AS discovery_backlog,
   count(*) FILTER (WHERE coverage='participants discovered' AND eligible)::int AS import_backlog FROM leagues`)).rows[0]);}
  catch(error){leaguesChanged=true;throw error;}
 }
 return counts;
}
export async function syncCloud(){
 if(!process.env.SYNC_DATABASE_URL||process.env.CLOUD_SYNC_PAUSED==='1'||process.env.VERCEL||busy||rankingComputationActive())return;
 busy=true;
 try{
  await initialize();const db=await database();profileBudget=1;
  await processRequests();
  // Live rankings first: pointing the site at the worker's run is one small write, and it must not
  // wait behind the storage budget below (the run is already in the database either way).
  if(live())await pointAtLiveRankings();
  const databaseSize=async()=>Number((await remote.query('SELECT pg_database_size(current_database()) bytes')).rows[0].bytes);
  const budget=Number(process.env.CLOUD_SYNC_MAX_MB||700)*1024*1024;
  let size=await databaseSize();
  if(compact()&&size>budget){
   try{if((live()?await dropStaleRuns(db,(await rankingMeta()).runId):await dropUnpublishedRuns()).length)size=await databaseSize();}
   catch(error){console.error('Unpublished ranking runs kept:',error.message);}
  }
  if(compact()&&size>budget)throw Error('Cloud sync paused: serving database exceeded its configured storage budget');
  await processRequests();
  // The time budgets below start here, after the lookups: a profile publish takes minutes, and
  // counted against them it left no time to load a new ranking run or replay the outbox for as
  // long as lookups were queued.
  const started=Date.now();
  await syncLatestRankings(started+40000);
  // Initial copy is bounded and resumable. Changes during it are preserved by the outbox.
  for(const [table,keys] of Object.entries(tables)){
   if(snapshotTables.has(table)||(compact()&&!servingTables.has(table)))continue;
   const progress=(await rows('SELECT * FROM sync_progress WHERE table_name=$1',[table]))[0];
   if(progress.complete)continue;
   let cursor=progress.row_cursor;
   while(Date.now()-started<40000){
    const result=await transferBatch({keys,cursor,read:async(cursor,limit)=>{const q=selectBatch(table,keys,cursor,limit);return rows(q.sql,q.values);},push:batch=>upsert(table,batch),checkpoint:(next,complete,count)=>db.query('UPDATE sync_progress SET row_cursor=$2,row_offset=row_offset+$3,complete=$4 WHERE table_name=$1',[table,JSON.stringify(next),count,complete])});
    cursor=result.cursor;if(result.complete)break;
   }
   if(Date.now()-started>=40000)break;
  }
  // Replay in commit order. Delete only successfully acknowledged batches.
  while(Date.now()-started<50000){
   const pending=await rows('SELECT * FROM sync_outbox ORDER BY id LIMIT 500');
   if(!pending.length)break;
   const grouped=new Map();
   for(const item of pending){if(!grouped.has(item.table_name))grouped.set(item.table_name,[]);grouped.get(item.table_name).push(item);}
   for(const [table,batch] of grouped){
    if(tables[table]&&!snapshotTables.has(table)&&(!compact()||servingTables.has(table))){
     const dedup=new Map(batch.map(r=>[JSON.stringify(tables[table].map(k=>r.row_data[k])),r.row_data]));
     await upsert(table,[...dedup.values()]);
    }
    await db.query('DELETE FROM sync_outbox WHERE id=ANY($1::bigint[])',[batch.map(r=>r.id)]);
   }
  }
  // Totals are a separate, infrequent read; failure must not block batch delivery.
  if(Date.now()-lastCountsAt>300000){
   try{
    const state=Object.fromEntries((await remote.query("SELECT key,value FROM app_state WHERE key IN ('rankings','overview')")).rows.map(r=>[r.key,r.value]));
    const meta=live()?await rankingMeta():state.rankings,counts=await cloudTotals(state.overview?.counts);
    if(compact())counts.games=(await rows('SELECT count(*)::int n FROM games'))[0].n;
    const intake=intakeFor((await rows("SELECT value FROM app_state WHERE key='intake'"))[0]?.value,new Date());
    const schedule={publishHourUtc:publishHourUtc(),dailyLimits:dailyLimits(),today:intake};
    let io=null;
    try{
     const {rows:[position]}=await remote.query('SELECT pg_current_wal_lsn()::text AS lsn,pg_database_size(current_database())::bigint AS bytes');
     const daily=nextDailyIo((await rows("SELECT value FROM app_state WHERE key='daily_io'"))[0]?.value,new Date(),position.lsn,position.bytes);
     await db.query("INSERT INTO app_state(key,value) VALUES('daily_io',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(daily.state)]);
     io=daily.io;
    }catch(error){console.error('Daily IO line skipped:',error.message);}
    await upsert('app_state',[{key:'overview',value:{counts,jobs:[],generatedAt:meta?.generatedAt,cohorts:Object.keys(meta?.counts||{}),demo:false,storageMode:compact()?'serving-only':'full',schedule,io,syncedAt:new Date().toISOString()}}]);
    lastCountsAt=Date.now();
   }catch(error){console.error('Sync totals refresh deferred:',error.message);}
  }
  await processRequests();
  await remote.query(`INSERT INTO app_state VALUES('sync_health',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[JSON.stringify({lastSuccessAt:new Date().toISOString()})]);
  const pending=(await rows('SELECT 1 FROM sync_progress WHERE NOT complete AND table_name=ANY($1::text[]) LIMIT 1',[[...(compact()?[...servingTables]:Object.keys(tables)).filter(t=>!snapshotTables.has(t)),'snapshot:ranking_rows','snapshot:league_ranking_rows']])).length;
  return pending>0;
 }finally{busy=false;}
}
export function startCloudSync(){
 if(!process.env.SYNC_DATABASE_URL)return;
 const tick=async()=>{let pending=false;try{pending=await syncCloud();}catch(error){console.error('Cloud sync failed:',error.message);}finally{setTimeout(tick,pending?1000:60000);}};
 tick();
}
