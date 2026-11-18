import {test} from 'node:test';
import assert from 'node:assert/strict';
import {careerMetrics} from '../src/career-metrics.js';
const leagues=[{id:'l',raw:{total_rosters:6,settings:{playoff_teams:4}}}];
const members=[1,2,3,4,5,6].map(roster_id=>({league_id:'l',roster_id,manager_id:String(roster_id)}));
const brackets=[{league_id:'l',raw:[{t1:1,t2:4,w:1},{t1:2,t2:3,w:2},{t1:1,t2:2,w:1,p:1},{t1:3,t2:4,w:3,p:3}]}];
test('only title-game winner earns championship; nonqualifiers and missing data differ',()=>{
 const winner=careerMetrics('1',[],leagues,members,brackets);
 assert.equal(winner.championships,1);assert.equal(winner.playoffAppearances,1);
 assert.equal(winner.metrics.championships,100);assert.equal(winner.metrics.playoffs,75);
 assert.equal(careerMetrics('3',[],leagues,members,brackets).championships,0);
 assert.equal(careerMetrics('5',[],leagues,members,brackets).playoffAppearances,0);
 assert.equal(careerMetrics('5',[],leagues,members,[]).playoffAppearances,null);
 assert.equal(careerMetrics('5',[],leagues,members,[{league_id:'l',raw:[]}]).championships,null);
});
test('incomplete bracket is unknown and repeated membership cannot double count a title',()=>{
 assert.equal(careerMetrics('1',[],leagues,members,[{league_id:'l',raw:[{t1:1,t2:2,w:1,p:1}]}]).postseasonSeasons,0);
 assert.equal(careerMetrics('1',[],leagues,[...members,members[0]],brackets).championships,1);
});
test('margins include losses, victory margin only wins, and PF/PA uses totals',()=>{
 const games=[{a:'1',b:'2',points_a:120,points_b:100,phase:'regular'},{a:'2',b:'1',points_a:150,points_b:100,phase:'regular'}];
 const stats=careerMetrics('1',games,[],[],[]);
 assert.equal(stats.pointsFor,220);assert.equal(stats.pointsAgainst,250);
 assert.equal(stats.pfPaRatio,.88);assert.equal(stats.averageMargin,-15);assert.equal(stats.averageVictoryMargin,20);
 assert.ok(stats.metrics.margin<50);assert.ok(stats.metrics.pfpa<50);
 const scaled=careerMetrics('1',games.map(g=>({...g,points_a:g.points_a*2,points_b:g.points_b*2})),[],[],[]);
 assert.equal(stats.metrics.margin,scaled.metrics.margin);assert.equal(stats.metrics.pfpa,scaled.metrics.pfpa);
 assert.equal(careerMetrics('1',[{...games[0],points_b:0}],[],[],[]).pfPaRatio,null);
});
