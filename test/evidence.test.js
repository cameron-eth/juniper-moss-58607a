import {test} from 'node:test';import assert from 'node:assert/strict';
import {evidenceSummary} from '../src/evidence.js';import {rate} from '../src/rating.js';
test('confidence grows with independent evidence; missing coverage lowers it',()=>{
 const base={ratedGames:100,expectedGames:100,completeWeeks:100,independentWeeks:52,seasons:3,series:3,knownLeagues:3,recordLeagues:3,connected:true};
 assert.equal(evidenceSummary(base).confidence,100);assert.ok(evidenceSummary({...base,independentWeeks:13}).confidence<100);assert.equal(evidenceSummary({...base,completeWeeks:50}).confidence,50);
});
test('future seasons cannot change an earlier league strength index',()=>{
 const ls=[{id:'old',cohort:'redraft',season:2023,raw:{total_rosters:2}},{id:'new',cohort:'redraft',season:2024,raw:{total_rosters:2}}];
 const g=(id,l,season)=>({id,league_id:l,cohort:'redraft',season,week:1,a:'a',b:'b',points_a:120,points_b:90,phase:'regular'});
 const past=[g('1','old',2023)],future=[...past,g('2','new',2024)];const names=[{id:'a'},{id:'b'}];
 assert.equal(rate(past,names,ls).leagues[0].score,rate(future,names,ls).leagues.find(l=>l.id==='old').score);
});
