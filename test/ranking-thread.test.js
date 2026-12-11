import {test,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {compute,computeManager}=await import('../src/service.js');
const {stopRankingThread,rankingHeapMb,processHeapFlagMb}=await import('../src/ranking-thread.js');
const {calculate}=await import('../src/ranking-calc.js');
const {pagedQuery}=await import('../src/ranking-data.js');
after(async()=>{await stopRankingThread();await (await database()).close();});

// Two league series over two seasons, with the awkward rows: a roster without an owner, a roster
// without a standings record, a week missing one score, an empty bracket and a non-array bracket.
async function seed(db){
 const owner=(league,roster)=>league===3&&roster===4?null:`m${(league*3+roster*5)%14}`;
 for(let m=0;m<14;m++)await db.query('INSERT INTO managers(id,username,display_name,avatar) VALUES($1,$2,$3,$4)',[`m${m}`,`user${m}`,m%2?`Name ${m}`:null,m%3?`avatar${m}`:null]);
 for(let l=0;l<4;l++){
  const raw={league_id:`L${l}`,status:l<2?'complete':'in_season',total_rosters:4,roster_positions:['QB','RB','BN'],scoring_settings:{rec:1},unused:'x'.repeat(50),
   settings:{type:l%2?2:0,playoff_week_start:5,playoff_teams:2,league_average_match:0,waiver_budget:100}};
  await db.query('INSERT INTO leagues(id,name,season,previous_id,cohort,eligible,raw,coverage) VALUES($1,$2,$3,$4,$5,true,$6,$7)',[`L${l}`,`League ${l}`,l<2?2025:2026,l>=2?`L${l-2}`:null,`stored cohort ${l}`,JSON.stringify(raw),'regular-season observed']);
  for(let r=1;r<=4;r++){
   const settings=l===1&&r===2?undefined:{wins:r,losses:4-r,ties:r===3?1:0,fpts:900+r};
   await db.query('INSERT INTO memberships VALUES($1,$2,$3,$4)',[`L${l}`,r,owner(l,r),JSON.stringify({owner_id:owner(l,r),players:['1','2'],settings})]);
   if(owner(l,r))await db.query('INSERT INTO league_users VALUES($1,$2) ON CONFLICT DO NOTHING',[`L${l}`,owner(l,r)]);
  }
  for(let w=1;w<=4;w++){
   const points=r=>100+((l*7+w*13+r*29)%50)+(r===w?.5:0);
   for(let r=1;r<=4;r++){
    if(l===2&&w===4&&r===4)continue;
    await db.query('INSERT INTO weekly_scores VALUES($1,$2,$3,$4,$5,$6)',[`L${l}`,w,r,owner(l,r),points(r),(l+w+r)%4?points(r)+10:null]);
   }
   for(const [k,[ra,rb]] of [[1,2],[3,4]].map(p=>w%2?p:[p[0],5-p[1]+2*(p[1]>2?0:1)]).entries()){
    const a=owner(l,ra),b=owner(l,rb);
    if(!a||!b||a===b)continue;
    await db.query("INSERT INTO games VALUES($1,$2,$3,$4,$5,$6,$7,$8,'regular',$9)",[`L${l}:${w}:${k}`,`L${l}`,l<2?2025:2026,w,a,b,points(ra),points(rb),`stored cohort ${l}`]);
   }
  }
 }
 await db.query('INSERT INTO brackets VALUES($1,$2)',['L0',JSON.stringify([{r:1,m:1,t1:1,t2:2,w:2,l:1,p:1,t1_from:{w:9}}])]);
 await db.query('INSERT INTO brackets VALUES($1,$2)',['L1',JSON.stringify([{r:1,m:1,t1:3,t2:4,w:3,l:4,p:1},{r:1,m:2,t1:1,t2:2,w:1,l:2,p:3}])]);
 await db.query("INSERT INTO brackets VALUES('L2','[]'),('L3','null')");
}
// The reads the ranking used before it moved into its own thread: whole rows, one result each.
async function wholeRows(db,managerId=null){
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
 const games=await q('SELECT * FROM games ORDER BY season,week,id COLLATE "C"');
 const leagues=await q(`SELECT id,name,season,previous_id,cohort,eligible,exclusion,coverage,synced_at,jsonb_build_object('settings',raw->'settings','status',raw->'status','total_rosters',raw->'total_rosters') raw FROM leagues`);
 const members=`SELECT league_id,roster_id,manager_id,jsonb_build_object('settings',raw->'settings') raw FROM memberships`;
 if(!managerId)return {games,leagues,managers:await q('SELECT * FROM managers WHERE id IN (SELECT a FROM games UNION SELECT b FROM games UNION SELECT manager_id FROM memberships WHERE manager_id IS NOT NULL)'),
  memberships:await q(members),weeklyScores:await q('SELECT * FROM weekly_scores'),brackets:await q('SELECT * FROM brackets'),known:await q('SELECT * FROM league_users')};
 const mine='(SELECT league_id FROM memberships WHERE manager_id=$1)';
 return {managerId,games,leagues,managers:await q('SELECT * FROM managers WHERE id=$1',[managerId]),memberships:await q(members+' WHERE manager_id=$1',[managerId]),
  weeklyScores:await q(`SELECT * FROM weekly_scores WHERE league_id IN ${mine}`,[managerId]),brackets:await q(`SELECT * FROM brackets WHERE league_id IN ${mine}`,[managerId]),known:await q('SELECT * FROM league_users WHERE manager_id=$1',[managerId])};
}
const json=value=>JSON.parse(JSON.stringify(value));
const byKey=rows=>new Map(rows.map(r=>[r.cohort+':'+r.id,r]));

test('the ranking thread publishes what the calculation gives for whole rows',async()=>{
 const db=await database();
 await seed(db);
 const expected=calculate(await wholeRows(db));
 const {leagueRanks}=await import('../src/ranking-store.js');
 const summary=await compute();
 assert.equal(summary.career,expected.career.length);
 assert.ok(summary.career>10&&expected.career.some(r=>r.championships>0),'the fixture exercises careers and titles');
 assert.equal(summary.algorithmVersion,'career-v7');
 assert.deepEqual(summary.rows,{games:30,managers:14,leagues:4,memberships:16,weeklyScores:63,brackets:4,known:15});
 assert.ok(summary.memory.peakRssMb>0);
 const meta=(await db.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0].value;
 assert.equal(meta.runId,summary.generatedAt);
 const published=byKey((await db.query('SELECT payload FROM ranking_rows WHERE run_id=$1',[meta.runId])).rows.map(r=>r.payload));
 assert.equal(published.size,expected.career.length);
 for(const row of json(expected.career))assert.deepEqual(published.get(row.cohort+':'+row.id),row);
 const leagues=new Map((await db.query('SELECT payload FROM league_ranking_rows')).rows.map(r=>[r.payload.id,r.payload]));
 for(const row of json(leagueRanks(expected.leagues)))assert.deepEqual(leagues.get(row.id),row);
});

test('a profile from the thread matches the calculation, and uses the network it kept',async()=>{
 const db=await database();
 for(const id of ['m3','m8']){
  const expected=calculate(await wholeRows(db,id));
  const actual=await computeManager(id);
  assert.ok(expected.career.length>0);
  assert.deepEqual(json(actual.career),json(expected.career));
 }
 // A week imported after the network was read is picked up through league_changes.
 await db.query("INSERT INTO games VALUES('L3:5:0','L3',2026,5,'m10','m0',150,90,'regular','x')");
 await db.query("INSERT INTO league_changes VALUES('L3',now()) ON CONFLICT(league_id) DO UPDATE SET changed_at=excluded.changed_at");
 const expected=calculate(await wholeRows(db,'m10'));
 assert.deepEqual(json((await computeManager('m10')).career),json(expected.career));
});

test('a new run replaces the previous one',async()=>{
 const db=await database();
 const first=(await db.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0].value.runId;
 const summary=await compute();
 assert.notEqual(summary.generatedAt,first);
 assert.deepEqual((await db.query('SELECT DISTINCT run_id FROM ranking_rows')).rows,[{run_id:summary.generatedAt}]);
 assert.deepEqual((await db.query('SELECT DISTINCT run_id FROM league_ranking_rows')).rows,[{run_id:summary.generatedAt}]);
});

test('a failed statement fails the request and leaves the thread usable',async()=>{
 const db=await database();
 await db.query('ALTER TABLE league_users RENAME TO league_users_away');
 try{await assert.rejects(compute(),/league_users/);}
 finally{await db.query('ALTER TABLE league_users_away RENAME TO league_users');}
 assert.equal((await compute()).rows.known,15);
});

test('paged reads return every row in order, a page at a time',async()=>{
 const db=await database();
 await db.transaction(async tx=>{
  const statements=[];
  const query=pagedQuery((sql,args)=>{statements.push(sql);return tx.query(sql,args);},5);
  const ids=[];
  await query.each('SELECT id FROM games ORDER BY id COLLATE "C"',row=>ids.push(row.id));
  assert.deepEqual(ids,(await tx.query('SELECT id FROM games ORDER BY id COLLATE "C"')).rows.map(r=>r.id));
  assert.equal(statements.filter(s=>s.startsWith('FETCH')).length,Math.floor(ids.length/5)+1);
  const exact=[];
  await query.each('SELECT id FROM games ORDER BY id LIMIT 5',row=>exact.push(row.id));
  assert.equal(exact.length,5);
 });
});

test('the ranking heap limit comes from RANKING_HEAP_MB',()=>{
 assert.equal(rankingHeapMb({}),8192);
 assert.equal(rankingHeapMb({RANKING_HEAP_MB:'6144'}),6144);
 assert.equal(rankingHeapMb({RANKING_HEAP_MB:'lots'}),8192);
 // A process-wide flag caps the thread too; the last one given wins.
 assert.equal(processHeapFlagMb(['--trace-gc']),null);
 assert.equal(processHeapFlagMb(['--max-old-space-size=8192','','--max_old_space_size=2048']),2048);
});
