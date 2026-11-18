import {database} from './db.js';
import {workOne} from './ingest.js';
import {compute} from './service.js';
const backgroundId='background-enrichment-v1';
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
export function startPipeline(){
 let dirty=false,computing=false,discoveryTurn=0;
 const started=new Set();
 const run=async lane=>{
  let worked=false;if(!started.has(lane)){console.log('Starting '+lane+' queue');started.add(lane);}
  try{worked=await workOne({lane,preferKind:lane==='discovery'?(discoveryTurn++%2?'user':'league'):null});if(worked&&!worked.discoveryOnly)dirty=true;}
  catch(e){console.error('Pipeline '+lane+':',e.message);}
  finally{setTimeout(()=>run(lane),worked?50:2000);}
 };
 // Bounded concurrency shares the same persistent request limits and cache.
 // SLEEPER_DISCOVERY_PAUSED=1 stops finding new leagues so the discovered backlog can drain;
 // lookups (priority) and imports (enrichment) keep running.
 const lanes=['priority','discovery','enrichment'].filter(l=>l!=='discovery'||process.env.SLEEPER_DISCOVERY_PAUSED!=='1');
 if(lanes.length<3)console.log('Discovery paused (SLEEPER_DISCOVERY_PAUSED=1)');
 for(const lane of lanes)run(lane);
 const feed=async()=>{try{await feedEnrichment();}catch(e){console.error('Enrichment feeder:',e.message);}finally{setTimeout(feed,15000);}};feed();
 const publish=async()=>{if(dirty&&!computing){dirty=false;computing=true;try{await compute();}catch(e){dirty=true;console.error('Ranking computation:',e.message);}finally{computing=false;}}setTimeout(publish,Math.max(120000,Number(process.env.RANKING_REFRESH_MS)||900000));};publish();
}
