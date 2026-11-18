import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {consumeQuota,apiRateLimit,publicCors,publicApi}=await import('../src/public-api.js');
test('shared quota is atomic, expires, and read-only API returns CORS and bounded errors',async()=>{
 const db=await database();
 const batch=await Promise.all(Array.from({length:70},()=>consumeQuota(db,'parallel')));
 assert.equal(batch.filter(q=>q.allowed).length,60);
 assert.equal((await consumeQuota(db,'other')).remaining,59);
 await db.query("UPDATE public_api_limits SET reset_at=now()-interval '1 second' WHERE client='parallel'");
 assert.equal((await consumeQuota(db,'parallel')).remaining,59);
 const app=express();app.use('/api/v1',publicCors,apiRateLimit,publicApi);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const url=`http://127.0.0.1:${server.address().port}/api/v1`;
 try{
 await db.query("INSERT INTO managers(id,username) VALUES('fixture','TestManager'),('empty','NoResults')");
 await db.query("INSERT INTO app_state VALUES('rankings',$1)",[JSON.stringify({runId:'fixture-run',generatedAt:'2026-01-01',counts:{redraft:1,dynasty:1}})]);
 for(const [cohort,rank,score] of [['redraft',3,85],['dynasty',null,30]]){
 const payload={id:'fixture',cohort,rank,score,games:40,wins:25,losses:15,ties:0,provisional:false};
 await db.query('INSERT INTO ranking_rows(run_id,cohort,manager_id,ranked,rank,score,games,payload) VALUES($1,$2,$3,$4,$5,$6,40,$7)',['fixture-run',cohort,'fixture',rank!=null,rank,score,JSON.stringify(payload)]);
 }
 const exact=await fetch(url+'/rankings/by-username/%40TESTmanager');assert.equal(exact.status,200);
 const ranks=(await exact.json()).ranks;assert.equal(ranks.redraft.rank,3);assert.equal(ranks.dynasty.status,'unranked');assert.equal(ranks.dynasty.rank,null);
 assert.equal((await fetch(url+'/rankings/by-username/Test')).status,404);
 assert.equal((await fetch(url+'/rankings/by-username/bad%20name')).status,400);
 const unavailable=await(await fetch(url+'/rankings/by-username/NoResults')).json();assert.equal(unavailable.ranks.redraft.status,'not_available');
 await db.query("INSERT INTO leagues(id,name,season,cohort,eligible,raw) VALUES('league-fixture','League',2025,'redraft',true,'{}'),('unrated','Unrated',2025,'redraft',true,'{}')");
 await db.query("INSERT INTO league_ranking_rows VALUES('fixture-run','league-fixture',$1)",[JSON.stringify({rank:2,population:8,score:60,cohort:'redraft',season:2025,provisional:true,status:'provisional'})]);
 const leagueResult=await(await fetch(url+'/leagues/league-fixture/rank')).json();assert.equal(leagueResult.ranking.rank,2);assert.equal(leagueResult.ranking.status,'provisional');
 const leagueMissing=await(await fetch(url+'/leagues/unrated/rank')).json();assert.equal(leagueMissing.ranking.status,'not_available');
 assert.equal((await fetch(url+'/leagues/unknown/rank')).status,404);
 const read=await fetch(url+'/managers?limit=1');assert.equal(read.status,200);assert.equal(read.headers.get('access-control-allow-origin'),'*');assert.equal(read.headers.get('ratelimit-limit'),'60');
 assert.equal((await fetch(url+'/managers?limit=1000')).status,400);
 assert.equal((await fetch(url+'/rankings?cohort=bad')).status,400);
 assert.equal((await fetch(url+'/managers/missing')).status,404);
 for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal((await fetch(url+'/lookup',{method})).status,405);
 assert.equal((await fetch(url+'/rankings',{method:'OPTIONS'})).status,204);
 await db.query('UPDATE public_api_limits SET hits=60');
 const denied=await fetch(url+'/overview');assert.equal(denied.status,429);assert.ok(Number(denied.headers.get('retry-after'))>0);
 }finally{await new Promise(r=>server.close(r));await db.close();}
});
