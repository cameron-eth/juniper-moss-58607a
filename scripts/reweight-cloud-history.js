import pg from 'pg';
import {mkdir,writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {postgresOptions} from '../src/postgres.js';
import {reweightSnapshot} from '../src/reweight-history.js';
const pool=new pg.Pool({...postgresOptions(process.env.SYNC_DATABASE_URL),max:1,connectionTimeoutMillis:10000,query_timeout:120000});
pool.on('error',e=>console.error(e.message));
try{
 const saved=(await pool.query("SELECT payload FROM ranking_rows WHERE run_id=(SELECT value->>'runId' FROM app_state WHERE key='rankings')")).rows;
 await mkdir('backups',{recursive:true});
 await writeFile('backups/scores-before-history-'+Date.now()+'.json.gz',gzipSync(JSON.stringify(saved)));
 console.log(await reweightSnapshot({transaction:async fn=>{const client=await pool.connect();try{await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}}));
}catch(e){console.error(e.message);process.exitCode=1;}finally{await pool.end()}
