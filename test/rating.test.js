import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rate,expected,composite,WEIGHTS} from '../src/rating.js';
import {classify,pairMatchups,completedRegularWeeks} from '../src/sleeper.js';
const game=(week,a='a',b='b',points_a=100,points_b=90,league_id='l1')=>({id:`${league_id}:${week}:${a}`,season:2024,week,a,b,points_a,points_b,league_id,phase:'regular',cohort:'test'});
const manager=id=>({id,username:id});
const leagues=[{id:'l1',cohort:'test'},{id:'l2',cohort:'test'}];
const model=g=>rate(g,['a','b','c','d'].map(manager),leagues);
test('composite weights sum to 100 and contributions determine score',()=>{
 assert.equal(Object.values(WEIGHTS).reduce((a,b)=>a+b),100);
 assert.equal(composite({winning:100,quality:0,schedule:0,scoring:0,consistency:0}).score,35);
 assert.equal(composite({winning:100,quality:100,schedule:100,scoring:100,consistency:100}).score,100);
});
test('stronger opponents yield a lower expected win probability',()=>assert.ok(expected(1500,1700)<expected(1500,1400)));
test('ties have zero Elo change and count as half wins',()=>{const s=model([game(1,'a','b',100,100)]).managers;assert.equal(s[0].rating,1500);assert.equal(s[0].winPct,50);assert.equal(s[0].ties,1);});
test('same-week games share pre-week strength and do not leak results',()=>{
 const g=[game(1),game(1,'a','c',110,90,'l2')],r=model(g),reordered=model([...g].reverse());
 assert.deepEqual(r.managers.map(m=>[m.id,m.rating]).sort(),reordered.managers.map(m=>[m.id,m.rating]).sort());
 assert.ok(r.predictions.every(p=>p.p===.5));
 assert.equal(r.managers.reduce((s,m)=>s+m.rating,0),4500);
});
test('duplicating identical concurrent play does not add ranking points',()=>{
 const first=model([game(1)]).managers.find(m=>m.id==='a');
 const doubled=model([game(1),game(1,'a','b',100,90,'l2')]).managers.find(m=>m.id==='a');
 assert.equal(first.score,doubled.score);assert.equal(first.rating,doubled.rating);
});
test('closed single-league groups remain provisional',()=>{
 const r=model(Array.from({length:30},(_,i)=>game(i+1)));
 assert.ok(r.managers.every(m=>m.provisional&&m.rank===null));
});
test('future games cannot alter historical predictions or snapshots',()=>{
 const early=Array.from({length:10},(_,i)=>game(i+1));
 const before=model(early),after=model([...early,game(11,'a','b',0,200)]);
 assert.deepEqual(before.predictions,after.predictions.slice(0,10));
 assert.deepEqual(before.managers[0].history,after.managers[0].history.slice(0,10));
});
test('points performance compares every observed opponent in the league-week',()=>{
 const r=model([game(1,'a','b',120,100),game(1,'c','d',110,90)]);
 assert.equal(r.managers.find(m=>m.id==='a').breakdown.find(b=>b.key==='scoring').value,100);
 assert.equal(r.managers.find(m=>m.id==='d').breakdown.find(b=>b.key==='scoring').value,0);
});
test('season boundary does not regress Elo toward the average',()=>{
 const r=model([game(1),{...game(1,'a','b',100,100),id:'next',season:2025}]);
 const m=r.managers.find(m=>m.id==='a');
 assert.equal(r.predictions[1].p,expected(m.history[0].rating,3000-m.history[0].rating));
});
test('custom scores override points, byes and missing ownership are excluded',()=>{
 const entries=[{roster_id:1,matchup_id:1,points:100,custom_points:0},{roster_id:2,matchup_id:1,points:90},{roster_id:3,matchup_id:null,points:99}];
 const paired=pairMatchups(entries,new Map([[1,'a'],[2,'b'],[3,'c']]));assert.equal(paired.length,1);assert.equal(paired[0].points_a,0);
 assert.equal(pairMatchups(entries,new Map([[1,'a']])).length,0);
});
test('current week is never ingested before completion',()=>{
 const l={season:'2026',status:'in_season',settings:{playoff_week_start:15}};
 assert.deepEqual(completedRegularWeeks(l,{season:'2026',season_type:'regular',week:3}),[1,2]);
 assert.equal(completedRegularWeeks({...l,season:'2027'},{season:'2026',week:3}).length,0);
});
test('cohorts separate scoring rules and exclude median scoring',()=>{
 const l={sport:'nfl',season_type:'regular',total_rosters:12,settings:{type:0,playoff_week_start:15},roster_positions:['QB','RB'],scoring_settings:{rec:1}};
 assert.notEqual(classify(l).cohort,classify({...l,scoring_settings:{rec:.5}}).cohort);
 assert.equal(classify({...l,settings:{...l.settings,league_average_match:1}}).eligible,false);
});
