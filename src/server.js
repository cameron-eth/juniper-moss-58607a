import {creators} from './creators.js';
import {readRankingActivity} from './ranking-activity.js';
import {reweightSnapshot} from './reweight-history.js';
import {annualStandings} from './annual.js';
import {startPipeline,feedRefresh} from './pipeline.js';
import {sleeper} from './sleeper.js';
import {fileURLToPath} from 'node:url';
import {apiRateLimit,publicApi,publicCors} from './public-api.js';
import {startCloudSync} from './cloud-sync.js';
import {randomUUID} from 'node:crypto';
import {rankingPage,rankingMeta,rankingTable,managerRankings,migrateRankingSnapshot} from './ranking-store.js';
import express from 'express';
import {capacityReport} from './capacity.js';
import {requestLookup} from './lookup.js';
import {z} from 'zod';
import {database,rows} from './db.js';
import {startJob,workOne} from './ingest.js';
import {networkPage} from './network.js';
import {compute,snapshot,computeManager} from './service.js';
export const app=express();
app.set('trust proxy',1);
app.use('/api/v1',publicCors);
app.use('/api',apiRateLimit);
app.use('/api/v1',publicApi);
app.use(express.json({limit:'16kb'}));
app.use((req,res,next)=>{res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');next();});
app.use('/api',(req,res,next)=>{
  if(process.env.VERCEL&&(req.path.startsWith('/jobs')||req.path==='/ratings/recompute'||req.path==='/capacity'))return res.status(403).json({error:'Administration is available only on the local worker'});

  if(req.method!=='GET'&&req.headers.origin&&req.headers.origin!==`${req.protocol}://${req.headers.host}`) return res.status(403).json({error:'Cross-origin writes are disabled'});
  next();
});
app.get('/get-my-rank',(req,res)=>res.sendFile(fileURLToPath(new URL('../public/get-my-rank.html',import.meta.url))));
app.use(express.static('public'));
app.get('/',(req,res)=>res.sendFile(fileURLToPath(new URL('../public/index.html',import.meta.url))));
const config=z.object({seed:z.string().trim().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  seasons:z.array(z.number().int().min(2017).max(new Date().getFullYear())).min(1).max(10),
  depth:z.number().int().min(0).max(100).default(1),maxUsers:z.number().int().min(1).max(2000000).default(50),
  maxLeagues:z.number().int().min(1).max(2000000).default(30),discoveryOnly:z.boolean().default(false),refresh:z.boolean().default(false)});
let cachedCounts,cachedAt=0;
app.get('/api/annual',async(req,res)=>{
 const season=Number(req.query.season),cohort=req.query.cohort;
 if(!Number.isInteger(season)||season<2017||season>new Date().getFullYear()||!['redraft','dynasty'].includes(cohort))return res.status(400).json({error:'Invalid season or format'});
 if(req.query.q!==undefined&&(typeof req.query.q!=='string'||req.query.q.length>80))return res.status(400).json({error:'Invalid search'});
 res.json(await annualStandings(season,cohort,req.query.q||'',req.query.creators));
});
let activityCache,activityCachedAt=0;
app.get('/api/ranking-activity',async(req,res)=>{
 if(!activityCache||Date.now()-activityCachedAt>30000){
  const db=await database(),meta=await rankingMeta();activityCache=await readRankingActivity((sql)=>db.query(sql),rankingTable(meta,'ranking_activity'));activityCachedAt=Date.now();
 }
 res.json(activityCache);
});
app.get('/api/chart-population',async(req,res)=>{
 const cohort=req.query.cohort||'redraft',confidence=req.query.confidence||'all',after=req.query.after||'';
 if(!['redraft','dynasty'].includes(cohort)||!['all','established'].includes(confidence)||typeof after!=='string'||after.length>100)return res.status(400).json({error:'Invalid chart parameters'});
 const limit=Math.max(1,Math.min(5000,Number(req.query.limit)||1000));
 const meta=await rankingMeta();
 if(!meta.runId)return res.json({managers:[],total:0,nextCursor:null});
 const eligible="run_id=$1 AND cohort=$2 AND jsonb_typeof(payload->'allPlayWinPct')='number' AND jsonb_typeof(payload->'winPct')='number' AND coalesce((payload->>'allPlayComparisons')::numeric,0)>0"+(confidence==='established'?' AND NOT provisional':'');
 const result=await rows(`SELECT manager_id id,payload->>'username' username,rank,score,games,(payload->>'allPlayWinPct')::float AS "allPlayWinPct",(payload->>'winPct')::float AS "winPct" FROM ${rankingTable(meta,'ranking_rows')} WHERE ${eligible} AND manager_id>$3 ORDER BY manager_id LIMIT $4`,[meta.runId,cohort,after,limit+1]);
 const total=Number((await rows(`SELECT count(*) n FROM ${rankingTable(meta,'ranking_rows')} WHERE ${eligible}`,[meta.runId,cohort]))[0].n);
 res.json({managers:result.slice(0,limit),total,nextCursor:result.length>limit?result[limit-1].id:null,runId:meta.runId});
});
app.get('/api/capacity',async(req,res)=>res.json(await capacityReport()));
app.get('/api/overview',async(req,res)=>{
  if(process.env.VERCEL){
    const overview=(await rows("SELECT value FROM app_state WHERE key='overview'"))[0]?.value;
    return res.json(overview||{counts:{managers:0,leagues:0,games:0,pending_leagues:0},jobs:[],cohorts:[],demo:false});
  }

  if(!cachedCounts||Date.now()-cachedAt>30000){cachedCounts=await rows(`SELECT (SELECT count(*)::int FROM managers) managers,(SELECT count(*)::int FROM leagues) leagues,
    (SELECT count(*)::int FROM games) games,(SELECT count(*)::int FROM leagues WHERE coverage='pending') pending_leagues,
    (SELECT count(*)::int FROM leagues WHERE coverage='participants discovered' AND eligible) import_backlog`);cachedAt=Date.now();}
  const counts=cachedCounts;
  const jobs=await rows(`SELECT j.*, (SELECT jsonb_object_agg(status,n) FROM (SELECT status,sum(total)::bigint n FROM task_totals WHERE job_id=j.id GROUP BY status) t) counts FROM jobs j ORDER BY created_at DESC LIMIT 20`);
  const ratings=await rankingMeta();res.json({counts:counts[0],jobs,generatedAt:ratings.generatedAt,cohorts:Object.keys(ratings.counts),demo:await rows("SELECT id FROM managers WHERE id LIKE 'demo-%' LIMIT 1").then(r=>r.length>0)});
});
app.post('/api/lookup',async(req,res)=>{
 const name=z.string().trim().regex(/^[a-zA-Z0-9_-]{1,80}$/).parse(req.body.username).toLowerCase();
 // Verify unknown names before admitting them to the priority queue.
 const known=(await rows('SELECT id FROM managers WHERE lower(username)=$1 OR id=$1 LIMIT 1',[name]))[0];
 if(!known){
  let user;try{user=await sleeper(`user/${encodeURIComponent(name)}`);}catch(error){
   if(error.message==='Sleeper returned 404')return res.status(404).json({error:'Sleeper username not found. Check the spelling and try again.'});
   return res.status(503).json({error:'Sleeper verification is temporarily unavailable. Please try again.'});
  }
  if(!user?.user_id)return res.status(404).json({error:'Sleeper username not found. Check the spelling and try again.'});
 }
 if(!process.env.VERCEL)return res.status(202).json(await requestLookup(name));
 const db=await database();
 const admitted=await db.transaction(async tx=>{
  await tx.query('SELECT pg_advisory_xact_lock(731902)');
  const existing=(await tx.query("SELECT * FROM lookup_requests WHERE username=$1 AND (status IN ('queued','running') OR created_at>now()-interval '24 hours') ORDER BY created_at DESC LIMIT 1",[name])).rows[0];
  if(existing)return {jobId:existing.id,status:existing.status};
  // Persist verified requests regardless of backlog size. Worker concurrency,
  // shared Sleeper budgets, and the per-client API quota bound processing.
  const id=randomUUID();await tx.query("INSERT INTO lookup_requests(id,username) VALUES($1,$2)",[id,name]);
  return {jobId:id,status:'queued'};
 });
 res.status(202).json(admitted);
});
app.get('/api/lookup/:id',async(req,res)=>{
 const job=process.env.VERCEL?(await rows('SELECT id,manager_id seed,status,created_at FROM lookup_requests WHERE id=$1',[req.params.id]))[0]:(await rows('SELECT id,seed,status,created_at FROM jobs WHERE id=$1',[req.params.id]))[0];
 if(!job)return res.status(404).json({error:'Lookup not found'});
 const ratings=job.seed?await managerRankings(job.seed):[];
 const terminal=['complete','partial'].includes(job.status);
 const meta=await rankingMeta();
 // Cloud requests become terminal only after their local job results are published.
 // A reused recent job may predate this request, so request time is not a freshness boundary.
 const finished=terminal&&(!!process.env.VERCEL||Date.parse(meta.generatedAt)>=Date.parse(job.created_at));
 const queuePosition=['queued','running'].includes(job.status)?Number((await rows(process.env.VERCEL?
  "SELECT count(*)::int n FROM lookup_requests WHERE status IN ('queued','running') AND (created_at,id)<=($1,$2)":
  "SELECT count(*)::int n FROM jobs WHERE status='running' AND config->>'lookupName' IS NOT NULL AND (created_at,id)<=($1,$2)",[job.created_at,job.id]))[0].n):null;
 res.json({...job,priority:'requested',queuePosition,finished,ready:finished&&ratings.length>0,ranked:finished&&ratings.some(r=>r.rank!=null)});
});
app.post('/api/jobs',async(req,res)=>{
  if((await rows("SELECT id FROM managers WHERE id LIKE 'demo-%' LIMIT 1")).length) return res.status(409).json({error:'Use a separate database for live discovery; this database contains synthetic demo data'});
  const parsed=config.parse(req.body); const {seed,...options}=parsed;
  if((await rows("SELECT id FROM jobs WHERE status='running'")).length>=3) return res.status(409).json({error:'Three discovery jobs are already active'});
  res.status(201).json({id:await startJob(seed,options)});
});
app.get('/api/network/managers',async(req,res)=>res.json(await networkPage(req.query)));
app.post('/api/jobs/:id/pause',async(req,res)=>{await (await database()).query("UPDATE jobs SET status='paused' WHERE id=$1 AND status='running'",[req.params.id]);res.json({ok:true});});
app.post('/api/jobs/:id/resume',async(req,res)=>{await (await database()).query("UPDATE jobs SET status='running' WHERE id=$1 AND status='paused'",[req.params.id]);res.json({ok:true});});
app.get('/api/jobs/:id',async(req,res)=>res.json(await rows('SELECT id,kind,entity,depth,source,status,attempts,error,updated_at FROM tasks WHERE job_id=$1 AND id>$2 ORDER BY id LIMIT 100',[req.params.id,Math.max(0,Number(req.query.after)||0)])));
app.post('/api/jobs/:id/retry',async(req,res)=>{
  const db=await database();await db.transaction(async tx=>{
    await tx.query("UPDATE tasks SET status='pending',attempts=0,available_at=now() WHERE job_id=$1 AND status='failed'",[req.params.id]);
    await tx.query("UPDATE jobs SET status='running' WHERE id=$1",[req.params.id]);
  });res.json({ok:true});
});
app.post('/api/jobs/reweight-history',async(req,res)=>{res.json(await reweightSnapshot(await database()));});
app.post('/api/jobs/profile/:id',async(req,res)=>{res.json(await computeManager(req.params.id));});
app.post('/api/ratings/recompute',async(req,res)=>{await compute();res.json({ok:true});});
app.get('/api/creators',(req,res)=>res.json({creators}));
app.get('/api/rankings',async(req,res)=>res.json(await rankingPage(req.query)));
app.get('/api/managers/:id',async(req,res)=>{
  const ratings=await managerRankings(req.params.id);
  const historyOffset=Math.max(0,Math.min(100000,Number(req.query.historyOffset)||0));
  const memberships=await rows(`SELECT l.id,l.name,l.season,l.cohort,l.coverage,l.exclusion,m.raw FROM memberships m JOIN leagues l ON l.id=m.league_id WHERE m.manager_id=$1 ORDER BY l.season DESC,l.id,m.roster_id LIMIT 26 OFFSET $2`,[req.params.id,historyOffset]);
  const manager=(await rows('SELECT * FROM managers WHERE id=$1',[req.params.id]))[0];
  if(!manager)return res.status(404).json({error:'Manager not found'});
  const backfill=(await rows("SELECT status,config FROM jobs WHERE seed=$1 AND config->>'scope'='career-v3' ORDER BY created_at DESC LIMIT 1",[req.params.id]))[0]||null;
  res.json({manager,ratings,memberships:memberships.slice(0,25),nextHistoryOffset:memberships.length>25?historyOffset+25:null,backfill});
});
app.get('/api/leagues/:id',async(req,res)=>{
 const league=(await rows('SELECT * FROM leagues WHERE id=$1',[req.params.id]))[0];
 if(!league)return res.status(404).json({error:'League not found'});
 const meta=await rankingMeta();
 const members=await rows(`SELECT r.payload FROM ${rankingTable(meta,'ranking_rows')} r WHERE r.run_id=$1 AND r.manager_id IN (SELECT manager_id FROM memberships WHERE league_id=$2) LIMIT 100`,[meta.runId,req.params.id]);
 res.json({league,members:members.map(m=>m.payload),bracket:(await rows('SELECT raw FROM brackets WHERE league_id=$1',[req.params.id]))[0]?.raw||null});
});
app.use((error,req,res,next)=>{console.error(error.message);res.status(error instanceof z.ZodError?400:500).json({error:error instanceof z.ZodError?'Invalid discovery settings':error.message});});
if(!process.env.VERCEL){
await database();
let shuttingDown=false;
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{if(shuttingDown)return;shuttingDown=true;try{await (await database()).close();process.exit(0);}catch(error){console.error('Database shutdown:',error.message);process.exit(1);}});
await migrateRankingSnapshot();
startCloudSync();
const port=Number(process.env.PORT)||3000;
app.listen(port,process.env.HOST||'127.0.0.1',()=>console.log(`Sleeper Rank: http://localhost:${port}`));
if(!process.env.EXTERNAL_WORKER && process.env.SLEEPER_SPLIT_BUDGET==='1'){startPipeline();}
else if(!process.env.EXTERNAL_WORKER) {
  let dirty=false,lastComputed=0,lastRefreshFeed=0,workerTurns=0;
  const tick=async()=>{try{if(Date.now()-lastRefreshFeed>900000){await feedRefresh();lastRefreshFeed=Date.now();}const turn=workerTurns++;const worked=await workOne({preferDiscovery:turn%5===0,preferRefresh:turn%5===1});if(worked&&!worked.discoveryOnly)dirty=true;if(dirty&&Date.now()-lastComputed>30000){await compute();dirty=false;lastComputed=Date.now();}}catch(e){console.error(e.message);}finally{setTimeout(tick,100);}};
  tick();
}

}
export default app;
