import {test} from 'node:test';
import assert from 'node:assert/strict';
import {allPlayRecord} from '../src/all-play.js';
const scores=[120,110,110,90].map((points,i)=>({league_id:'l',week:1,roster_id:i+1,manager_id:String(i+1),points}));
test('all-play compares each other roster once, ties half-weighted',()=>{
 assert.deepEqual(allPlayRecord('1',scores),{allPlayWins:3,allPlayLosses:0,allPlayTies:0,allPlayComparisons:3,allPlayWeeks:1,allPlayWinPct:100});
 const middle=allPlayRecord('2',scores);
 assert.equal(middle.allPlayWins,1);assert.equal(middle.allPlayLosses,1);assert.equal(middle.allPlayTies,1);assert.equal(middle.allPlayWinPct,50);
 assert.equal(allPlayRecord('1',[...scores,scores[0]]).allPlayComparisons,3);
});
test('all-play includes bye/unowned roster scores and isolates league-weeks',()=>{
 const other=[{league_id:'other',week:1,roster_id:1,manager_id:'1',points:1},{league_id:'other',week:1,roster_id:2,manager_id:null,points:200}];
 const result=allPlayRecord('1',[...scores,...other]);
 assert.equal(result.allPlayWins,3);assert.equal(result.allPlayLosses,1);assert.equal(result.allPlayWeeks,2);assert.equal(result.allPlayWinPct,75);
 assert.equal(allPlayRecord('missing',scores).allPlayWins,null);
});
