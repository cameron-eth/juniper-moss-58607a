import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {postgresOptions} from '../src/postgres.js';
import {servingRecord} from '../src/cloud-records.js';
const id=process.argv[2],file=process.argv[3];
if(!/^\d+$/.test(id||'')||!file)throw Error('Supply manager ID and calculated JSON file');
const result=JSON.parse(await readFile(file,'utf8'));
if(!result.career?.length||result.career.some(r=>r.id!==id))throw Error('Invalid profile result');
const profile=await fetch('http://127.0.0.1:3000/api/managers/'+id).then(r=>r.json());
const pool=new pg.Pool({...postgresOptions(process.env.SYNC_DATABASE_URL),max:1,connectionTimeoutMillis:10000,query_timeout:60000});
pool.on('error',e=>console.error(e.message));
const db=await pool.connect();
try{
 await db.query('BEGIN');
 const meta=(await db.query("SELECT value FROM app_state WHERE key='rankings' FOR UPDATE")).rows[0].value;
 const m=profile.manager;
 await db.query(`INSERT INTO managers(id,username,display_name,avatar) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name,avatar=excluded.avatar`,[id,m.username,m.display_name,m.avatar]);
 for(const row of result.career){
  const payload=servingRecord('ranking_rows',{payload:{...row,calculatedAt:result.generatedAt}}).payload;
  await db.query(`INSERT INTO ranking_rows(run_id,manager_id,cohort,ranked,rank,score,games,provisional,payload) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8)
   ON CONFLICT(run_id,cohort,manager_id) DO UPDATE SET ranked=excluded.ranked,score=excluded.score,games=excluded.games,provisional=excluded.provisional,payload=excluded.payload`,[meta.runId,id,row.cohort,row.rankEligible,row.score,row.games,row.provisional,JSON.stringify(payload)]);
  await db.query(`WITH positions AS (
    SELECT manager_id,rank() OVER(ORDER BY score DESC)::int place,count(*) OVER()::int population
    FROM ranking_rows WHERE run_id=$1 AND cohort=$2 AND ranked=true
   ) UPDATE ranking_rows r SET rank=p.place,payload=r.payload||jsonb_build_object('rank',p.place,'percentile',CASE WHEN p.population>1 THEN round(100.0*(p.population-p.place)/(p.population-1)) ELSE NULL END)
   FROM positions p WHERE r.run_id=$1 AND r.cohort=$2 AND r.manager_id=p.manager_id`,[meta.runId,row.cohort]);
  await db.query(`UPDATE ranking_rows SET rank=NULL,payload=payload||'{"rank":null,"percentile":null}'::jsonb WHERE run_id=$1 AND cohort=$2 AND manager_id=$3 AND NOT ranked`,[meta.runId,row.cohort,id]);
 }
 const counts=Object.fromEntries((await db.query('SELECT cohort,count(*)::int n FROM ranking_rows WHERE run_id=$1 GROUP BY cohort',[meta.runId])).rows.map(r=>[r.cohort,r.n]));
 await db.query("UPDATE app_state SET value=value||$1::jsonb WHERE key='rankings'",[JSON.stringify({counts,lastProfilePublishedAt:new Date().toISOString()})]);
 await db.query("UPDATE lookup_requests SET status=$2 WHERE manager_id=$1 AND status IN ('queued','running')",[id,profile.backfill?.status==='complete'?'complete':'partial']);
 await db.query('COMMIT');
 console.log(JSON.stringify((await db.query('SELECT cohort,rank,score,games FROM ranking_rows WHERE run_id=$1 AND manager_id=$2',[meta.runId,id])).rows));
}catch(e){await db.query('ROLLBACK');console.error(e.message);process.exitCode=1;}finally{db.release();await pool.end()}
