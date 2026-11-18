import {test} from 'node:test';
import assert from 'node:assert/strict';
import {leagueRanks} from '../src/ranking-store.js';
test('league ranking isolates pods and seasons, preserves ties and flags provisional evidence',()=>{
 const rows=leagueRanks([
 {id:'a',cohort:'redraft',season:2025,score:70,provisional:false},
 {id:'b',cohort:'redraft',season:2025,score:70,provisional:true},
 {id:'c',cohort:'redraft',season:2025,score:60,provisional:false},
 {id:'d',cohort:'dynasty',season:2025,score:40,provisional:true},
 {id:'e',cohort:'redraft',season:2024,score:30,provisional:false}]);
 const byId=Object.fromEntries(rows.map(r=>[r.id,r]));
 assert.equal(byId.a.observedPosition,1);assert.equal(byId.b.observedPosition,1);assert.equal(byId.c.observedPosition,3);assert.equal(byId.a.rank,null);
 assert.equal(byId.a.population,3);assert.equal(byId.d.rank,null);assert.equal(byId.e.population,1);assert.equal(byId.b.status,'insufficient_evidence');
});

test('league ranks require five covered comparators',()=>{
 const ls=Array.from({length:5},(_,i)=>({id:String(i),cohort:'redraft',season:2025,score:70-i,coverageReady:true,provisional:false}));
 assert.equal(leagueRanks(ls)[0].rank,1);assert.equal(leagueRanks(ls.slice(0,4))[0].rank,null);
});
