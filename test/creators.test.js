import test from 'node:test';import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {publishRankings,rankingPage}=await import('../src/ranking-store.js');
const {creatorIds,creatorFilter}=await import('../src/creators.js');
test('creator filtering preserves global scores, excludes unknown accounts, and binds pagination to the filter',async()=>{
 const db=await database();
 try{
 const career=[...creatorIds.slice(0,3).map((id,i)=>({id,username:'creator'+i,cohort:'dynasty',rank:100+i,score:80-i,games:60,provisional:false})),{id:'not-creator',username:'outsider',cohort:'dynasty',rank:1,score:99,games:100,provisional:false}];
 await db.transaction(tx=>publishRankings(tx,{generatedAt:'creator-test',career}));
 const first=await rankingPage({cohort:'dynasty',creators:'true',limit:2});assert.equal(first.total,3);assert.equal(first.managers[0].rank,100);assert.equal(first.managers[0].score,80);assert.ok(first.managers.every(m=>m.creator));
 const second=await rankingPage({cohort:'dynasty',creators:true,limit:2,after:first.nextCursor});assert.equal(second.managers.length,1);
 await assert.rejects(rankingPage({cohort:'dynasty',after:first.nextCursor}),/cursor/);
 assert.equal((await rankingPage({cohort:'dynasty',creators:true,q:'outsider'})).total,0);
 assert.equal((await rankingPage({cohort:'dynasty',creators:false})).total,4);
 assert.throws(()=>creatorFilter('maybe'),/creator/);
 }finally{await db.close();}
});
