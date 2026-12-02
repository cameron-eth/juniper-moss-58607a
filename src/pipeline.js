import {database,rows} from './db.js';
import {workOne} from './ingest.js';
import {compute} from './service.js';
import {rankingMeta} from './ranking-store.js';
import {dailyLimits,publishDue,publishHourUtc,remaining,record,utcDay} from './schedule.js';
import {pruneApiCache,storageGuard} from './storage.js';
const backgroundId='background-enrichment-v1';
export const knownDiscoveryId='background-discovery-v1';
// Discovery limited to leagues already known (coverage 'pending'): fetch each league's participants,
// newest season first, with depth 0 so newly seen users are stored but their leagues are not queued.
// DISCOVERY_SCOPE=expand restores the old behaviour (the discovery lane works every crawl job).
export const discoveryExpands=()=>process.env.DISCOVERY_SCOPE==='expand';
export async function feedDiscovery(){
 const db=await database();
 const config={depth:0,maxUsers:1,maxLeagues:2000000,discoveryOnly:true,followHistory:false,refresh:false};
 await db.transaction(async tx=>{
  await tx.query("INSERT INTO jobs(id,seed,config) VALUES($1,'known-leagues',$2) ON CONFLICT(id) DO NOTHING",[knownDiscoveryId,JSON.stringify(config)]);
  await tx.query('SELECT id FROM jobs WHERE id=$1 FOR UPDATE',[knownDiscoveryId]);
  const {rows:[counts]}=await tx.query("SELECT coalesce(sum(total),0)::int n FROM task_totals WHERE job_id=$1 AND status IN ('pending','processing')",[knownDiscoveryId]);
  if(counts.n>=100)return;
  await tx.query(`INSERT INTO tasks(job_id,kind,entity,depth,source)
   SELECT $1,'league',l.id,0,'known-discovery' FROM leagues l
   WHERE l.coverage='pending' AND l.eligible=true
   AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.job_id=$1 AND t.kind='league' AND t.entity=l.id)
   ORDER BY l.season DESC,l.id LIMIT 100 ON CONFLICT DO NOTHING`,[knownDiscoveryId]);
  await tx.query("UPDATE jobs SET status='running' WHERE id=$1 AND EXISTS(SELECT 1 FROM tasks WHERE job_id=$1 AND status IN ('pending','processing'))",[knownDiscoveryId]);
 });
}
export async function feedEnrichment(){
 const db=await database();
 const config={depth:0,maxUsers:1,maxLeagues:2000000,discoveryOnly:false,followHistory:false,refresh:false};
 await db.transaction(async tx=>{
  await tx.query("INSERT INTO jobs(id,seed,config) VALUES($1,'discovered-leagues',$2) ON CONFLICT(id) DO NOTHING",[backgroundId,JSON.stringify(config)]);
  await tx.query('SELECT id FROM jobs WHERE id=$1 FOR UPDATE',[backgroundId]);
  const {rows:[counts]}=await tx.query("SELECT coalesce(sum(total),0)::int n FROM task_totals WHERE job_id=$1 AND status IN ('pending','processing')",[backgroundId]);
  if(counts.n>=100)return;
  await tx.query(`INSERT INTO tasks(job_id,kind,entity,depth,source)
   SELECT $1,'league',l.id,0,'discovery' FROM leagues l
   WHERE l.coverage='participants discovered' AND l.eligible=true
   AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.job_id=$1 AND t.kind='league' AND t.entity=l.id)
   ORDER BY l.season DESC,l.id LIMIT 100 ON CONFLICT DO NOTHING`,[backgroundId]);
  await tx.query("UPDATE jobs SET status='running' WHERE id=$1 AND EXISTS(SELECT 1 FROM tasks WHERE job_id=$1 AND status IN ('pending','processing'))",[backgroundId]);
 });
}
export async function feedRefresh(now=new Date()){
 const db=await database(),season=now.getUTCFullYear(),day=now.toISOString().slice(0,10),jobId=`season-refresh-${day}`;
 const config={depth:0,maxUsers:1,maxLeagues:2000000,discoveryOnly:false,followHistory:false,refresh:true,refreshWeeks:2};
 await db.transaction(async tx=>{
  await tx.query("INSERT INTO jobs(id,seed,config) VALUES($1,'season-refresh',$2) ON CONFLICT(id) DO NOTHING",[jobId,JSON.stringify(config)]);
  await tx.query('SELECT id FROM jobs WHERE id=$1 FOR UPDATE',[jobId]);
  const {rows:[counts]}=await tx.query("SELECT coalesce(sum(total),0)::int n FROM task_totals WHERE job_id=$1 AND status IN ('pending','processing')",[jobId]);
  if(counts.n>=100)return;
  await tx.query(`INSERT INTO tasks(job_id,kind,entity,depth,source)
    SELECT $1,'league',l.id,0,'daily-refresh' FROM leagues l
    WHERE l.season=$2 AND l.eligible=true AND l.coverage IN ('regular-season observed','partial ownership')
      AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.job_id=$1 AND t.kind='league' AND t.entity=l.id)
    ORDER BY l.synced_at,l.id LIMIT 100 ON CONFLICT DO NOTHING`,[jobId,season]);
  await tx.query("UPDATE jobs SET status='running' WHERE id=$1 AND EXISTS(SELECT 1 FROM tasks WHERE job_id=$1 AND status IN ('pending','processing'))",[jobId]);
 });
}
export function startPipeline(){
 let dirty=false,computing=false,discoveryTurn=0,intake=null,quietSince=null;
 const started=new Set(),limited=new Set(),limits=dailyLimits();
 const saveIntake=async()=>{const db=await database();await db.query("INSERT INTO app_state(key,value) VALUES('intake',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(intake)]);};
 const storage=storageGuard({query:async(sql,args)=>(await database()).query(sql,args)});
 const intakeReady=rows("SELECT value FROM app_state WHERE key='intake'").then(r=>{intake=r[0]?.value||null;}).catch(e=>console.error('Intake state:',e.message));
 const run=async lane=>{
  let worked=false,wait=2000;if(!started.has(lane)){console.log('Starting '+lane+' queue');started.add(lane);}
  try{
   await intakeReady;
   // Near the sync's storage budget, growth stops; lookups, refreshes and the sync carry on.
   if((lane==='enrichment'||lane==='discovery')&&await storage.paused()){wait=60000;return;}
   if(remaining(intake,lane,new Date(),limits)<=0){
    // Daily limit reached: idle until the next UTC day.
    if(!limited.has(lane+utcDay(new Date()))){limited.add(lane+utcDay(new Date()));console.log(`Daily ${lane} limit reached (${limits[lane]} leagues); resumes 00:00 UTC`);}
    wait=60000;return;
   }
   worked=await workOne(lane==='discovery'&&!discoveryExpands()?{lane,jobId:knownDiscoveryId}:{lane,preferKind:lane==='discovery'?(discoveryTurn++%2?'user':'league'):null});
   if(worked&&!worked.discoveryOnly)dirty=true;
   if(worked?.kind==='league'&&lane in limits){intake=record(intake,lane,new Date());await saveIntake();}
  }
  catch(e){console.error('Pipeline '+lane+':',e.message);}
  finally{setTimeout(()=>run(lane),worked?50:wait);}
 };
 // Bounded concurrency shares the same persistent request limits and cache.
 // SLEEPER_DISCOVERY_PAUSED=1 stops finding new leagues so the discovered backlog can drain;
 // lookups (priority), refreshes and imports (enrichment) keep running.
 const lanes=['priority','discovery','refresh','enrichment'].filter(l=>l!=='discovery'||process.env.SLEEPER_DISCOVERY_PAUSED!=='1');
 console.log(!lanes.includes('discovery')?'Discovery paused (SLEEPER_DISCOVERY_PAUSED=1)':discoveryExpands()?'Discovery expands to newly found users (DISCOVERY_SCOPE=expand)':'Discovery limited to known leagues');
 console.log(`Daily schedule: rankings publish at ${publishHourUtc()}:00 UTC; limits ${JSON.stringify(limits)}`);
 for(const lane of lanes)run(lane);
 // Long-expired Sleeper responses are deleted hourly, up to 20 batches of 5,000 a second apart,
 // so the cache cannot grow the shared database without bound (src/storage.js).
 const prune=async()=>{
  try{const db=await database();let total=0;for(let batch=0;batch<20;batch++){const n=await pruneApiCache(db,5000);total+=n;if(n<5000)break;await new Promise(r=>setTimeout(r,1000));}if(total)console.log(`Pruned ${total} expired Sleeper responses`);}
  catch(e){console.error('Cache prune:',e.message);}
  setTimeout(prune,60*60*1000);
 };
 prune();
 let lastRefreshFeed=0;
 const feed=async()=>{try{await feedEnrichment();}catch(e){console.error('Enrichment feeder:',e.message);}if(lanes.includes('discovery')&&!discoveryExpands()){try{await feedDiscovery();}catch(e){console.error('Discovery feeder:',e.message);}}if(Date.now()-lastRefreshFeed>900000){try{await feedRefresh();lastRefreshFeed=Date.now();}catch(e){console.error('Refresh feeder:',e.message);}}setTimeout(feed,15000);};feed();
 // One full publish per day, once the scheduled hour has passed and league work finished since the
 // last run. After a restart the in-memory flag is gone, so the task table is checked once instead.
 const publish=async()=>{
  try{
   const meta=await rankingMeta(),now=new Date();
   if(!computing&&publishDue(now,meta.generatedAt)){
    if(!dirty&&quietSince!==meta.generatedAt){
     const changed=await rows("SELECT 1 FROM tasks t JOIN jobs j ON j.id=t.job_id WHERE t.status IN ('done','failed') AND t.updated_at>$1 AND NOT coalesce((j.config->>'discoveryOnly')::boolean,false) LIMIT 1",[meta.generatedAt||'epoch']);
     if(changed.length)dirty=true;else quietSince=meta.generatedAt;
    }
    if(dirty){dirty=false;computing=true;try{await compute();}catch(e){dirty=true;console.error('Ranking computation:',e.message);}finally{computing=false;}}
   }
  }catch(e){console.error('Ranking schedule:',e.message);}
  setTimeout(publish,300000);
 };
 publish();
}
