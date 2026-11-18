import {rows} from './db.js';
import {startJob} from './ingest.js';
const pending=new Map();
export function requestLookup(username){
 const name=username.trim().toLowerCase();
 if(!/^[a-z0-9_-]{1,80}$/.test(name))throw new Error('Enter a valid Sleeper username or user ID');
 if(pending.has(name))return pending.get(name);
 const result=(async()=>{
  const existing=await rows(`SELECT id,seed,status FROM jobs WHERE config->>'lookupName'=$1 AND config->>'scope'='career-v3' AND (status='running' OR created_at>now()-interval '24 hours') ORDER BY created_at DESC LIMIT 1`,[name]);
  if(existing.length)return {jobId:existing[0].id,managerId:existing[0].seed,status:existing[0].status};
  const year=new Date().getFullYear();
  const jobId=await startJob(name,{scope:'career-v3',followHistory:true,seasons:Array.from({length:year-2016},(_,i)=>2017+i),depth:0,maxUsers:1,maxLeagues:1000,discoveryOnly:false,refresh:false,lookupName:name});
  const job=(await rows('SELECT seed FROM jobs WHERE id=$1',[jobId]))[0];
  return {jobId,managerId:job.seed,status:'running'};
 })();
 pending.set(name,result);result.finally(()=>pending.delete(name)).catch(()=>{});return result;
}
