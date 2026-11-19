import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {publishRankings}=await import('../src/ranking-store.js');
const {placeProfile}=await import('../src/profile-placement.js');
test('a looked-up manager is placed against the published run without moving anyone else',async()=>{
 const db=await database();
 const career=Array.from({length:10},(_,i)=>({id:'m'+i,username:'u'+i,cohort:'redraft',rank:i+1,score:90-i,games:40,provisional:false}));
 await db.transaction(tx=>publishRankings(tx,{generatedAt:'run-1',career,leagues:[]}));
 const before=(await db.query("SELECT manager_id,rank FROM ranking_rows ORDER BY manager_id")).rows;
 const query=(sql,args)=>db.query(sql,args);
 const result={generatedAt:'2026-11-19T20:30:00Z',career:[
  {id:'new',cohort:'redraft',rankEligible:true,score:86.5,games:30,provisional:false},
  {id:'new',cohort:'dynasty',rankEligible:false,score:20,games:4,provisional:true}]};
 const records=await placeProfile(query,'run-1','new',result);
 const redraft=records.find(r=>r.cohort==='redraft'),dynasty=records.find(r=>r.cohort==='dynasty');
 // Scores 90..87 are higher (4 rows), so rank 5 of 11, percentile 100*(11-5)/10 = 60.
 assert.equal(redraft.rank,5);assert.equal(redraft.payload.rank,5);assert.equal(redraft.payload.percentile,60);
 assert.equal(redraft.ranked,true);assert.equal(redraft.payload.placedAgainst,'run-1');
 assert.equal(dynasty.rank,null);assert.equal(dynasty.ranked,false);assert.equal(dynasty.payload.percentile,null);
 // A manager already in the run is not counted against themselves.
 const again=await placeProfile(query,'run-1','m0',{generatedAt:'x',career:[{id:'m0',cohort:'redraft',rankEligible:true,score:95}]});
 assert.equal(again[0].rank,1);
 assert.deepEqual((await db.query("SELECT manager_id,rank FROM ranking_rows ORDER BY manager_id")).rows,before);
 assert.deepEqual(await placeProfile(query,'run-1','none',{career:[]}),[]);
 await db.close();
});
