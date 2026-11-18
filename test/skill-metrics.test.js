import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizedScoring,scheduleAdjustedRecords,lineupEfficiency} from '../src/skill-metrics.js';
import {maximumLineupPoints} from '../src/maxpf.js';

test('weekly scoring normalization is invariant to league scoring scale',()=>{
 const make=(factor,league)=>[80,100,120].map((points,i)=>({league_id:league,week:1,roster_id:i+1,manager_id:String(i+1),points:points*factor}));
 const small=normalizedScoring(make(1,'small'));
 const large=normalizedScoring(make(2,'large'));
 for(const id of ['1','2','3'])assert.equal(small.get(id).value,large.get(id).value);
 assert.equal(small.get('2').value,50);
});

test('schedule adjustment recognizes stronger opposition without using opponent Elo',()=>{
 const rows=[40,70,100,130].map((points,i)=>({league_id:'l',week:1,roster_id:i+1,manager_id:String(i+1),points}));
 const games=[{league_id:'l',week:1,phase:'regular',a:'1',b:'4',points_a:40,points_b:130},
  {league_id:'l',week:1,phase:'regular',a:'2',b:'3',points_a:70,points_b:100}];
 const result=scheduleAdjustedRecords(games,rows);
 assert.ok(result.get('1').value>result.get('2').value);
 assert.ok(result.get('4').value<result.get('3').value);
});

test('MaxPF uses an exact one-player-per-slot assignment and rejects incomplete metadata',()=>{
 const players={qb:{fantasy_positions:['QB']},rb:{fantasy_positions:['RB']},wr:{fantasy_positions:['WR']}};
 const entry={points:29,starters:['qb','wr'],starters_points:[20,9],players_points:{qb:20,rb:19,wr:9}};
 assert.equal(maximumLineupPoints(entry,['QB','FLEX','BN'],players),39);
 const multi={...entry,points:39,starters:['b','a'],starters_points:[19,20],players_points:{a:20,b:19}};
 assert.equal(maximumLineupPoints(multi,['WR','RB'],{a:{fantasy_positions:['WR','RB']},b:{fantasy_positions:['WR']}}),39);
 assert.equal(maximumLineupPoints(entry,['QB','FLEX'],{qb:players.qb}),null);
 assert.equal(maximumLineupPoints({...entry,custom_points:45},['QB','FLEX'],players),null);
});

test('lineup efficiency compares actual output against MaxPF and omits missing ceilings',()=>{
 const metrics=lineupEfficiency([{league_id:'l',week:1,manager_id:'a',points:90,max_points:100},{league_id:'l',week:2,manager_id:'a',points:80,max_points:100},
  {league_id:'l',week:3,manager_id:'a',points:70,max_points:null},{league_id:'l',week:1,manager_id:'b',points:100,max_points:100}]);
 assert.equal(metrics.get('a').value,85);
 assert.equal(metrics.get('a').weeks,2);
 assert.equal(metrics.get('b').value,100);
});
