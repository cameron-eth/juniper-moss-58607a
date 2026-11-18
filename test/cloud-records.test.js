import {test} from 'node:test';import assert from 'node:assert/strict';import {servingRecord,servingTables} from '../src/cloud-records.js';
test('cloud serving records retain API metrics without raw import payloads',()=>{
 const row={id:'x',raw:{players:['large'],settings:{wins:12}}};
 assert.deepEqual(servingRecord('leagues',row).raw,{});
 assert.deepEqual(servingRecord('memberships',row).raw,{settings:{wins:12}});
 const rating={payload:{rank:1,wins:12,breakdown:[{value:80}],evidence:{},seasonResults:['large'],leagues:['large']}};
 assert.deepEqual(servingRecord('ranking_rows',rating).payload,{rank:1,wins:12,breakdown:[{value:80}],evidence:{}});
 assert.equal(rating.payload.leagues.length,1);
 for(const table of ['games','weekly_scores','week_sync','brackets','league_users'])assert.equal(servingTables.has(table),false);
});
