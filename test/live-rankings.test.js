import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {publishRankings,rankingPage,rankingMeta,rankingTable,managerRankings}=await import('../src/ranking-store.js');
const {partitionSnapshotTable,runPartitions,partitionName}=await import('../src/cloud-snapshots.js');
const {readRankingActivity}=await import('../src/ranking-activity.js');
const career=(n,score=90)=>Array.from({length:n},(_,i)=>({id:'m'+String(i).padStart(3,'0'),username:'user'+i,cohort:'redraft',rank:i+1,score:score-i/10,games:40,provisional:false}));

test('a partitioned publish loads the run beside the last one, then drops the last one',async()=>{
 const db=await database();
 const client={query:async(sql,args=[])=>{const r=await db.query(sql,args);return {...r,rowCount:r.rowCount??r.affectedRows};}};
 await db.transaction(tx=>publishRankings(tx,{generatedAt:'run-one',career:career(40),leagues:[]}));
 for(const table of ['ranking_rows','league_ranking_rows'])await partitionSnapshotTable(client,table);
 const leagues=Array.from({length:6},(_,i)=>({id:'l'+i,cohort:'redraft',season:2025,score:50+i,coverageReady:true}));
 await publishRankings(db,{generatedAt:'run-two',career:career(50),leagues});
 assert.deepEqual(await runPartitions(db,'ranking_rows'),[partitionName('ranking_rows','run-two')]);
 assert.deepEqual(await runPartitions(db,'league_ranking_rows'),[partitionName('league_ranking_rows','run-two')]);
 assert.equal((await rankingMeta()).runId,'run-two');
 const page=await rankingPage({limit:100});assert.equal(page.total,50);assert.equal(page.managers[0].id,'m000');
 assert.equal((await db.query('SELECT count(*)::int n FROM league_ranking_rows')).rows[0].n,6);
 // The same run published again replaces its rows rather than keeping the first copy.
 await publishRankings(db,{generatedAt:'run-two',career:career(50,70),leagues});
 assert.equal((await db.query('SELECT count(*)::int n FROM ranking_rows')).rows[0].n,50);
 assert.equal((await managerRankings('m000'))[0].score,70);
});

test('the site reads the worker schema named by rankings_live, and falls back to its copy',async()=>{
 const db=await database();
 await db.query(`CREATE SCHEMA worker_live;
  CREATE TABLE worker_live.app_state(key TEXT PRIMARY KEY,value JSONB NOT NULL);
  CREATE TABLE worker_live.ranking_rows(LIKE ranking_rows INCLUDING DEFAULTS);
  CREATE TABLE worker_live.league_ranking_rows(LIKE league_ranking_rows INCLUDING DEFAULTS);
  CREATE TABLE worker_live.ranking_activity(LIKE ranking_activity INCLUDING DEFAULTS);`);
 await db.query(`INSERT INTO worker_live.app_state VALUES('rankings','{"runId":"live-run","generatedAt":"2026-12-12T09:16:45.163Z","counts":{"redraft":3,"dynasty":0}}')`);
 for(const m of career(3,99))await db.query(`INSERT INTO worker_live.ranking_rows(run_id,cohort,manager_id,ranked,rank,score,games,provisional,payload) VALUES('live-run','redraft',$1,true,$2,$3,40,false,$4)`,[m.id,m.rank,m.score,JSON.stringify(m)]);
 await db.query(`INSERT INTO worker_live.league_ranking_rows VALUES('live-run','l9','{"id":"l9","rank":1}')`);
 await db.query(`INSERT INTO worker_live.ranking_activity VALUES('m001','redraft','user1',now())`);
 const copied=await rankingPage({limit:100});
 await db.query(`INSERT INTO app_state VALUES('rankings_live','{"schema":"worker_live"}')`);
 const meta=await rankingMeta();
 assert.equal(meta.runId,'live-run');assert.equal(meta.schema,'worker_live');
 const page=await rankingPage({limit:100});
 assert.equal(page.total,3);assert.deepEqual(page.managers.map(m=>m.score),[99,98.9,98.8]);
 assert.equal((await managerRankings('m002'))[0].score,98.8);
 assert.equal((await db.query(`SELECT payload FROM ${rankingTable(meta,'league_ranking_rows')} WHERE run_id=$1`,[meta.runId])).rows[0].payload.id,'l9');
 const activity=await readRankingActivity(sql=>db.query(sql),rankingTable(meta,'ranking_activity'));
 assert.deepEqual(activity.managers.map(m=>m.manager_id),['m001']);
 // An unreadable or invalid live schema serves the copy.
 await db.query(`UPDATE app_state SET value='{"schema":"no_such_schema"}' WHERE key='rankings_live'`);
 assert.deepEqual((await rankingPage({limit:100})).managers.map(m=>m.id),copied.managers.map(m=>m.id));
 await db.query(`UPDATE app_state SET value='{"schema":"x; DROP TABLE app_state"}' WHERE key='rankings_live'`);
 assert.equal((await rankingMeta()).schema,undefined);
 assert.throws(()=>rankingTable(meta,'managers'),/Unsupported/);
 await db.close();
});
