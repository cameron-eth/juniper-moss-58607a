import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rate} from '../src/rating.js';
import {careerRankings} from '../src/career.js';
const managers=['a','b'].map(id=>({id,username:id}));
function fixture({n=26,type=0,withScores=true,standings=n}={}){
 const leagues=[{id:'l',season:2024,eligible:true,cohort:type===2?'dynasty':'redraft',raw:{status:'complete',total_rosters:2,settings:{type,playoff_week_start:15,playoff_teams:2}}}];
 const games=Array.from({length:n},(_,i)=>({id:String(i),league_id:'l',cohort:leagues[0].cohort,season:2024,week:i+1,a:'a',b:'b',points_a:110,points_b:100,phase:'regular'}));
 const scores=withScores?games.flatMap(g=>[{league_id:'l',week:g.week,roster_id:1,manager_id:'a',points:110,max_points:120},{league_id:'l',week:g.week,roster_id:2,manager_id:'b',points:100,max_points:120}]):[];
 const memberships=[{league_id:'l',roster_id:1,manager_id:'a',raw:{settings:{wins:standings,losses:0,ties:0}}}];
 const evaluate=(brackets=[])=>careerRankings(rate(games,managers,leagues),games,managers,leagues,memberships,[],brackets,scores).find(r=>r.id==='a');
 return {leagues,games,scores,memberships,evaluate};
}
test('qualification remains 26 games and NR cap remains 30',()=>{
 for(const n of [13,25,26,27]){const r=fixture({n}).evaluate();assert.equal(r.games,n);assert.equal(r.qualified,n>=26);assert.equal(r.rankEligible,n>=26);assert.equal(r.rank,n>=26?1:null);assert.equal(r.score,n>=26?r.uncappedScore:30);}
});
test('missing core scores never redistribute weights or publish a rank',()=>{
 const full=fixture().evaluate(),missing=fixture({withScores:false}).evaluate();
 assert.equal(full.rank,1);assert.equal(missing.qualified,true);assert.equal(missing.rank,null);assert.equal(missing.score,null);
 assert.deepEqual(missing.breakdown.map(x=>x.effectiveWeight),full.breakdown.map(x=>x.effectiveWeight));
});
test('missing MaxPF evidence withholds the candidate score instead of imputing efficiency',()=>{
 const f=fixture();f.scores.forEach(score=>delete score.max_points);
 const row=f.evaluate();
 assert.equal(row.score,null);assert.equal(row.rank,null);
 assert.equal(row.breakdown.find(part=>part.key==='lineup').value,null);
 assert.equal(row.evidence.maxPfCoverage,0);
 assert.match(row.reason,/MaxPF/);
});
test('partial matchup coverage withholds rank even when standings qualify',()=>{
 const r=fixture({n:13,standings:50}).evaluate();assert.equal(r.qualified,true);assert.equal(r.rankEligible,false);assert.equal(r.score,30);assert.equal(r.evidence.matchupCoverage,26);
});
test('verified championships increase the score without redistributing missing-data weights',()=>{
 const f=fixture();const title=f.evaluate([{league_id:'l',raw:[{p:1,t1:1,t2:2,w:1}]}]),loss=f.evaluate([{league_id:'l',raw:[{p:1,t1:1,t2:2,w:2}]}]),missing=f.evaluate();
 assert.ok(title.score>loss.score);assert.equal(loss.score,missing.score);assert.equal(title.championships,1);assert.ok(title.achievementIndex>loss.achievementIndex);assert.equal(missing.achievementIndex,null);
 assert.deepEqual(title.breakdown.map(b=>b.key),['winning','scoring','schedule','lineup','championships']);
});
test('dynasty needs a completed full season independently from core readiness',()=>{
 assert.equal(fixture({n:13,type:2}).evaluate().qualified,false);
 assert.equal(fixture({n:14,type:2}).evaluate().qualified,true);
 const f=fixture({n:14,type:2});f.leagues[0].season=new Date().getFullYear()+1;f.leagues[0].raw.status='in_season';assert.equal(f.evaluate().qualified,false);
});
test('unknown roster size or partial all-play roster prevents a core score',()=>{
 const f=fixture();f.leagues[0].raw.total_rosters=3;assert.equal(f.evaluate().score,null);
 delete f.leagues[0].raw.total_rosters;assert.equal(f.evaluate().score,null);
});
test('keeper and redraft combine, dynasty remains separate, records are not double counted',()=>{
 const f=fixture({n:26,type:1});const d=fixture({n:14,type:2});
 d.leagues[0].id='d';d.games.forEach(g=>{g.id='d'+g.id;g.league_id='d';});d.memberships.forEach(m=>m.league_id='d');d.scores.forEach(s=>s.league_id='d');
 const games=[...f.games,...d.games],leagues=[...f.leagues,...d.leagues];
 const rows=careerRankings(rate(games,managers,leagues),games,managers,leagues,[...f.memberships,...d.memberships],[],[],[...f.scores,...d.scores]).filter(r=>r.id==='a');
 assert.equal(rows.find(r=>r.cohort==='redraft').games,26);assert.equal(rows.find(r=>r.cohort==='dynasty').games,14);
});

test('winning component discounts the displayed standings win percentage by history',()=>{
 const f=fixture();f.memberships[0].raw.settings={wins:20,losses:6,ties:0};
 const r=f.evaluate();assert.equal(r.winPct,100*20/26);assert.equal(r.winningHistoryWeight,.5);assert.equal(r.breakdown.find(b=>b.key==='winning').value,r.winPct*.5);
});
test('additional completed titleless seasons reduce championship credit',()=>{
 const f=fixture();const brackets=[{league_id:'l',raw:[{p:1,t1:1,t2:2,w:1}]}];
 const before=f.evaluate(brackets);
 f.leagues.push({...f.leagues[0],id:'other'});f.memberships.push({...f.memberships[0],league_id:'other'});
 const after=f.evaluate(brackets);assert.equal(before.championshipScoreRate,100);assert.equal(after.championshipScoreRate,50);
});
test('updating a stored score matches a fresh calculation and is idempotent',async()=>{
 const {reweightHistory}=await import('../src/reweight-history.js');
 for(const type of [0,2])for(const n of [13,26,104]){
  const fresh=fixture({n,type}).evaluate();
  const old={...fresh,breakdown:fresh.breakdown.map(b=>b.key==='winning'?{...b,value:fresh.winPct,contribution:fresh.winPct*b.weight/100}:b)};
  const updated=reweightHistory(old);
  for(const key of ['score','rawIndex','uncappedScore','winningScorePct','winningHistoryWeight','scoreCapped'])assert.equal(updated[key],fresh[key]);
  assert.deepEqual(reweightHistory(updated),updated);
 }
 const legacy={...fixture().evaluate(),scoreVersion:'career-v7'};
 assert.equal(reweightHistory(legacy).scoreVersion,'career-v7','reweighting never relabels an old snapshot as v8');
});
