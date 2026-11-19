import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lastScheduledPublish,publishDue,remaining,record,intakeFor} from '../src/schedule.js';
test('one publish per day at the configured UTC hour',()=>{
 assert.equal(lastScheduledPublish(new Date('2026-11-19T08:59:00Z'),9).toISOString(),'2026-11-18T09:00:00.000Z');
 assert.equal(lastScheduledPublish(new Date('2026-11-19T09:00:00Z'),9).toISOString(),'2026-11-19T09:00:00.000Z');
 assert.equal(publishDue(new Date('2026-11-19T20:00:00Z'),'2026-11-19T18:56:13.804Z',9),false);
 assert.equal(publishDue(new Date('2026-11-20T08:00:00Z'),'2026-11-19T18:56:13.804Z',9),false);
 assert.equal(publishDue(new Date('2026-11-20T09:00:01Z'),'2026-11-19T18:56:13.804Z',9),true);
 assert.equal(publishDue(new Date('2026-11-20T09:00:01Z'),null,9),true);
});
test('background lanes stop at their daily limit and reset at UTC midnight; lookups are never capped',()=>{
 const limits={enrichment:2,discovery:1,refresh:1};
 const day=new Date('2026-11-19T23:59:00Z'),next=new Date('2026-11-20T00:00:01Z');
 let intake=null;
 assert.equal(remaining(intake,'enrichment',day,limits),2);
 intake=record(intake,'enrichment',day);intake=record(intake,'enrichment',day);
 assert.equal(remaining(intake,'enrichment',day,limits),0);
 assert.equal(remaining(intake,'discovery',day,limits),1);
 assert.equal(remaining(intake,'priority',day,limits),Infinity);
 assert.equal(remaining(intake,'enrichment',next,limits),2);
 assert.deepEqual(intakeFor(record(intake,'refresh',next),next),{day:'2026-11-20',counts:{refresh:1}});
});
