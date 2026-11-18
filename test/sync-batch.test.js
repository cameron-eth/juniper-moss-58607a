import test from 'node:test';import assert from 'node:assert/strict';import {selectBatch,transferBatch} from '../src/sync-batch.js';
test('composite cursor retains numeric roster order and scopes snapshot',()=>{
 const q=selectBatch('memberships',['league_id','roster_id'],['123',9],500,{key:'league_id',value:'123'});
 assert.match(q.sql,/\(league_id,roster_id\)>\(\$2,\$3\)/);assert.doesNotMatch(q.sql,/OFFSET/);assert.deepEqual(q.values,['123','123',9,500]);
});
test('failed cloud write never advances cursor; retry reuses batch',async()=>{
 let saved=null,attempts=0;const opts={keys:['id'],read:async()=>[{id:'a'}],push:async()=>{if(!attempts++)throw Error('timeout');},checkpoint:async cursor=>{saved=cursor;}};
 await assert.rejects(transferBatch(opts),/timeout/);assert.equal(saved,null);await transferBatch(opts);assert.deepEqual(saved,['a']);
});
test('selection and push finish before acknowledgement',async()=>{
 const order=[];await transferBatch({keys:['id'],read:async()=>{order.push('read');return [{id:'b'}];},push:async()=>{order.push('push');},checkpoint:async(cursor,complete)=>{order.push('checkpoint');assert.deepEqual(cursor,['b']);assert.equal(complete,true);}});assert.deepEqual(order,['read','push','checkpoint']);
});
test('empty batch retains cursor and marks complete without remote write',async()=>{
 const result=await transferBatch({keys:['id'],cursor:['last'],read:async()=>[],push:async()=>assert.fail(),checkpoint:async()=>{}});assert.deepEqual(result,{cursor:['last'],complete:true,count:0});
});
test('checkpoint failure is safe to replay after cloud acknowledgement',async()=>{
 const remote=new Map();let saved=false;
 const opts={keys:['id'],read:async()=>[{id:'a',value:3}],push:async batch=>{for(const row of batch)remote.set(row.id,row);},checkpoint:async()=>{if(!saved){saved=true;throw Error('local crash');}}};
 await assert.rejects(transferBatch(opts),/local crash/);await transferBatch(opts);assert.equal(remote.size,1);assert.equal(remote.get('a').value,3);
});
