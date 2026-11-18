// Catch up identities through the running local server without opening its database.
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
import {postgresOptions} from '../src/postgres.js';
const pool=new pg.Pool({...postgresOptions(process.env.SYNC_DATABASE_URL||process.env.DATABASE_URL),max:1,connectionTimeoutMillis:10000,query_timeout:30000});
pool.on('error',e=>console.error('Cloud connection:',e.message));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const checkpoint=new URL('../data/directory-upload.json',import.meta.url);
let state={cursor:'',uploaded:0,complete:false};
try{state=JSON.parse(await readFile(checkpoint,'utf8'));}catch{}
if(state.complete)state={cursor:'',uploaded:0,complete:false};
try{
 const size=Number((await pool.query('SELECT pg_database_size(current_database()) bytes')).rows[0].bytes);
 if(size>400*1024*1024)throw Error('Cloud database exceeds the sync storage budget');
 while(!state.complete){
  const batch=[];let cursor=state.cursor,complete=false;
  for(let i=0;i<10;i++){
   const response=await fetch('http://127.0.0.1:3000/api/network/managers?limit=100&after='+encodeURIComponent(cursor),{signal:AbortSignal.timeout(60000)});
   if(response.status===429){await sleep(Math.min(60,Number(response.headers.get('retry-after'))||60)*1000);i--;continue;}
   if(!response.ok)throw Error('Local directory returned '+response.status);
   const page=await response.json();await sleep(1100);batch.push(...page.managers);cursor=page.nextCursor||'';
   if(!page.nextCursor){complete=true;break;}
  }
  const unique=[...new Map(batch.map(m=>[m.id,m])).values()];
  await pool.query(`INSERT INTO managers(id,username,display_name)
   SELECT id,username,display_name FROM jsonb_to_recordset($1::jsonb) AS r(id text,username text,display_name text)
   ON CONFLICT(id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name
   WHERE (managers.username,managers.display_name) IS DISTINCT FROM (excluded.username,excluded.display_name)`,[JSON.stringify(unique)]);
  state={cursor,uploaded:state.uploaded+batch.length,complete};
  await writeFile(checkpoint,JSON.stringify(state));
  const count=(await pool.query('SELECT count(*)::int n FROM managers')).rows[0].n;
  await pool.query(`UPDATE app_state SET value=jsonb_set(value,'{counts,managers}',to_jsonb($1::int)) WHERE key='overview'`,[count]);
  console.log(JSON.stringify({scanned:state.uploaded,cloudUsers:count,complete}));
 }
}catch(error){console.error('Directory upload paused:',error.message);process.exitCode=1;}finally{await pool.end()}
