import {test} from 'node:test';import assert from 'node:assert/strict';import {backtest} from '../src/backtest.js';
test('held-out standings, brackets and weekly scores do not leak into historical predictions',()=>{
 const leagues=[2024,2025].map(season=>({id:String(season),season,eligible:true,cohort:'redraft',raw:{status:'complete',total_rosters:2,settings:{type:0,playoff_week_start:15,playoff_teams:2}}}));
 const games=leagues.flatMap(l=>Array.from({length:14},(_,i)=>({id:l.id+':'+i,league_id:l.id,season:l.season,week:i+1,phase:'regular',a:'a',b:'b',points_a:110,points_b:100})));
 const data={leagues,games,managers:[{id:'a'},{id:'b'}],memberships:[],brackets:[],weeklyScores:games.flatMap(g=>[{league_id:g.league_id,week:g.week,roster_id:1,manager_id:'a',points:110,max_points:120},{league_id:g.league_id,week:g.week,roster_id:2,manager_id:'b',points:100,max_points:120}])};
 const before=backtest(data);data.memberships.push({league_id:'2025',manager_id:'a',roster_id:1,raw:{settings:{wins:100,losses:0}}});data.brackets.push({league_id:'2025',raw:[{p:1,t1:1,t2:2,w:1}]});data.weeklyScores.filter(s=>s.league_id==='2025').forEach(s=>s.points=999);
 const after=backtest(data);assert.deepEqual(after.summary,before.summary);assert.deepEqual(after.windows,before.windows);assert.equal(before.summary.pairedGames,14);
 for(const field of ['candidateAccuracy','previousAccuracy','winPercentageAccuracy','allPlayAccuracy'])assert.ok(Number.isFinite(before.summary[field]));
 assert.equal(before.summary.chanceAccuracy,.5);
 const missing={...data,weeklyScores:data.weeklyScores.map(({max_points,...row})=>row)};
 assert.equal(backtest(missing).summary.pairedGames,0,'missing MaxPF cannot enter the paired evaluation');
});
