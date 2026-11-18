// Dedicated cloud-to-local admission, independent of bulk data uploads.
import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';
const pool=new pg.Pool({...postgresOptions(process.env.SYNC_DATABASE_URL),max:1,connectionTimeoutMillis:10000,query_timeout:15000});
pool.on('error',e=>console.error(e.message));
for(;;){
 try{
  const {rows}=await pool.query("SELECT id,username FROM lookup_requests WHERE status='queued' AND local_job_id IS NULL ORDER BY created_at LIMIT 20");
  for(const request of rows){
   const response=await fetch('http://127.0.0.1:3000/api/lookup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:request.username}),signal:AbortSignal.timeout(60000)});
   if(!response.ok)throw Error('Local lookup returned '+response.status);
   const job=await response.json();
   await pool.query("UPDATE lookup_requests SET local_job_id=$2,manager_id=$3,status='running' WHERE id=$1 AND local_job_id IS NULL",[request.id,job.jobId,job.managerId]);
   console.log('Dispatched',request.username,job.jobId);
  }
 }catch(e){console.error('Request dispatch:',e.message)}
 await new Promise(r=>setTimeout(r,30000));
}
