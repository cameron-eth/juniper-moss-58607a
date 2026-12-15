import {test,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {backfillScores,purgeExpiredCache}=await import('../src/score-backfill.js');
after(async()=>(await database()).close());

const players={p1:{position:'QB',fantasy_positions:['QB'],full_name:'unused'},p2:{position:'RB',fantasy_positions:['RB']},p3:{position:'RB',fantasy_positions:['RB']},retired:null};
// Roster 1 started the wrong back (ceiling 30); roster 2's starters do not add up to its score.
const entries=[
 {roster_id:1,points:25,starters:['p1','p2'],starters_points:[10,15],players_points:{p1:10,p2:15,p3:20}},
 {roster_id:2,points:40,custom_points:44,starters:['p1','p3'],starters_points:[20,20],players_points:{p1:20,p2:5,p3:20}}];
const cache=(db,path,payload)=>db.query("INSERT INTO api_cache VALUES($1,$2,now()-interval '1 day')",[path,JSON.stringify(payload)]);
const scores=async(db,league)=>(await db.query('SELECT week,roster_id,manager_id,points,max_points FROM weekly_scores WHERE league_id=$1 ORDER BY week,roster_id',[league])).rows;

test('cached matchup responses fill missing scores and lineup ceilings, once',async()=>{
 const db=await database();
 await db.query("INSERT INTO managers(id,username) VALUES('a','a'),('b','b')");
 await db.query(`INSERT INTO leagues(id,name,season,cohort,eligible,raw) VALUES('L','L',2026,'c',true,'{"roster_positions":["QB","RB","BN"]}')`);
 await db.query(`INSERT INTO memberships VALUES('L',1,'a','{}'),('L',2,'b','{}')`);
 await cache(db,'players/nfl',players);
 // Week 1: scores stored without ceilings. Week 2: imported, but no scores. Week 3: not imported.
 await db.query("INSERT INTO weekly_scores VALUES('L',1,1,'a',25,NULL),('L',1,2,'b',44,NULL)");
 await db.query("INSERT INTO week_sync VALUES('L',1),('L',2)");
 for(const week of [1,2,3])await cache(db,`league/L/matchups/${week}`,entries);
 await cache(db,'league/L/rosters',[{roster_id:1}]);

 assert.deepEqual(await backfillScores(db),{weeks:2,scored:1,ceilings:1,unfillable:1});
 assert.deepEqual(await scores(db,'L'),[
  {week:1,roster_id:1,manager_id:'a',points:25,max_points:30},{week:1,roster_id:2,manager_id:'b',points:44,max_points:null},
  {week:2,roster_id:1,manager_id:'a',points:25,max_points:30},{week:2,roster_id:2,manager_id:'b',points:44,max_points:null}]);
 assert.deepEqual((await db.query('SELECT league_id,week FROM ceiling_backfill_skips')).rows,[{league_id:'L',week:1}]);

 // Week 1 is not read again. Week 2, stored a moment ago, is tried once more and then recorded.
 assert.deepEqual(await backfillScores(db),{weeks:1,scored:0,ceilings:0,unfillable:1});
 const statements=[];
 assert.deepEqual(await backfillScores({query:(sql,args)=>{statements.push(sql);return db.query(sql,args);}}),{weeks:0,scored:0,ceilings:0,unfillable:0});
 assert.equal(statements.length,2,'only the cached paths and the check of which weeks need work');
});

test('without a cached player list only missing scores are filled',async()=>{
 const db=await database();
 await db.query("DELETE FROM api_cache WHERE path='players/nfl'");
 await db.query(`INSERT INTO leagues(id,name,season,cohort,eligible,raw) VALUES('M','M',2026,'c',true,'{}')`);
 await db.query("INSERT INTO weekly_scores VALUES('M',1,1,NULL,25,NULL)");
 await db.query("INSERT INTO week_sync VALUES('M',1),('M',2)");
 await cache(db,'league/M/matchups/1',entries);
 await cache(db,'league/M/matchups/2',entries);
 assert.deepEqual(await backfillScores(db),{weeks:1,scored:1,ceilings:0,unfillable:0});
 assert.equal((await scores(db,'M')).length,3);
 assert.equal((await db.query("SELECT count(*)::int n FROM ceiling_backfill_skips WHERE league_id='M'")).rows[0].n,0);
});

test('expired responses are purged, except the player list and matchups the backfill still needs',async()=>{
 const db=await database();
 const put=(path,age)=>db.query(`INSERT INTO api_cache VALUES($1,'[]',now()-$2::interval) ON CONFLICT(path) DO UPDATE SET expires_at=excluded.expires_at`,[path,age]);
 await db.query(`INSERT INTO leagues(id,name,season,cohort,eligible,raw) VALUES('P','P',2026,'c',true,'{}') ON CONFLICT DO NOTHING`);
 // Week 1 scored with ceilings, week 2 imported but unscored, week 3 scored without a ceiling,
 // week 4 without a ceiling but recorded as unfillable.
 await db.query("INSERT INTO weekly_scores VALUES('P',1,1,'a',10,12),('P',3,1,'a',10,NULL),('P',4,1,'a',10,NULL)");
 await db.query("INSERT INTO week_sync VALUES('P',1),('P',2),('P',3),('P',4)");
 await db.query("INSERT INTO ceiling_backfill_skips(league_id,week) VALUES('P',4)");
 for(const week of [1,2,3,4])await put(`league/P/matchups/${week}`,'3 days');
 await put('players/nfl','3 days');
 await put('league/P/users','3 days');
 await put('league/P/rosters','2 hours');
 await put('league/P','-1 day');
 // Also gone: the first test's four responses for league L, all handled by its backfill.
 assert.equal(await purgeExpiredCache(db,{batch:2}),7);
 const left=(await db.query("SELECT path FROM api_cache WHERE path LIKE 'league/P%' OR path='players/nfl' ORDER BY path")).rows.map(r=>r.path);
 assert.deepEqual(left,['league/P','league/P/matchups/2','league/P/matchups/3','league/P/rosters','players/nfl']);
 assert.equal(await purgeExpiredCache(db),0);
});
