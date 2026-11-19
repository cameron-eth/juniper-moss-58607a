import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lookupActions} from '../src/lookup-requests.js';
const published={generatedAt:'2026-11-19T18:56:13.804Z'};
const request=(id,job)=>({id,local_job_id:job});
test('a request whose local job is gone is requeued, not left running',()=>{
 assert.deepEqual(lookupActions([request('r1','lost')],[],published).map(a=>[a.type,a.request.id]),[['requeue','r1']]);
});
test('every finished request is reported, not only the oldest ten',()=>{
 const requests=[...Array.from({length:12},(_,i)=>request('lost'+i,'gone'+i)),request('late','j1')];
 const actions=lookupActions(requests,[{id:'j1',status:'complete',created_at:'2026-11-03T00:00:00Z',finished_at:'2026-11-19T18:00:00Z'}],published);
 assert.equal(actions.filter(a=>a.type==='requeue').length,12);
 assert.deepEqual(actions.find(a=>a.request.id==='late'),{type:'finish',request:requests.at(-1),status:'complete'});
});
test('results must be published after the job ended, not after it was created',()=>{
 const job={id:'j1',status:'partial',created_at:'2026-11-03T00:00:00Z',finished_at:'2026-11-19T19:15:00Z'};
 assert.deepEqual(lookupActions([request('r','j1')],[job],published),[]);
 assert.deepEqual(lookupActions([request('r','j1')],[job],{generatedAt:'2026-11-19T19:30:00Z'}).map(a=>a.status),['partial']);
});
test('running jobs, missing snapshots and requests without a job are left alone',()=>{
 assert.deepEqual(lookupActions([request('r','j1')],[{id:'j1',status:'running',created_at:new Date()}],published),[]);
 assert.deepEqual(lookupActions([request('r','j1')],[{id:'j1',status:'complete',created_at:new Date(0),finished_at:null}],null),[]);
 assert.deepEqual(lookupActions([{id:'q',local_job_id:null}],[],published),[]);
});
