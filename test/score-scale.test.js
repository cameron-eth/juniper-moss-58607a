import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scaleScore,CAREER_WEIGHTS} from '../src/score-scale.js';
test('fixed scale is monotonic, bounded and places strong indices in 80s and 90s',()=>{
 let previous=0;
 for(let i=0;i<=1000;i++){const score=scaleScore(i/10);assert.ok(score>=previous&&score<=99.9);previous=score;}
 assert.equal(scaleScore(45),80);assert.equal(scaleScore(55),88);assert.equal(scaleScore(70),95);
 assert.equal(scaleScore(null),null);assert.equal(scaleScore(-1),0);assert.equal(scaleScore(101),99.9);
});
test('100 requires perfect metrics and a verified undefeated career',()=>{
 const evidence={historyComplete:true,wins:100,losses:0,ties:0};
 assert.equal(scaleScore(100,evidence),100);
 for(const options of [{...evidence,historyComplete:false},{...evidence,losses:1},{...evidence,ties:1},{...evidence,wins:0}])assert.ok(scaleScore(100,options)<100);
 assert.ok(scaleScore(99.999,evidence)<100,'rounding cannot award a perfect score');
});
test('dynasty perfection requires every league to meet the difficulty threshold',()=>{
 const evidence={dynasty:true,historyComplete:true,wins:100,leagueStrengths:[65,80]};
 assert.equal(scaleScore(100,evidence),100);
 for(const strengths of [[],[64.9,90],[null,90]])assert.ok(scaleScore(100,{...evidence,leagueStrengths:strengths})<100);
});
test('pod weights sum to 100 without duplicate scoring or achievement bonuses',()=>{
 for(const weights of Object.values(CAREER_WEIGHTS))assert.equal(Object.values(weights).reduce((a,b)=>a+b),100);
 assert.ok(CAREER_WEIGHTS.redraft.scoring>CAREER_WEIGHTS.dynasty.scoring);
 assert.ok(CAREER_WEIGHTS.dynasty.lineup>CAREER_WEIGHTS.redraft.lineup);
 assert.ok(CAREER_WEIGHTS.redraft.championships<10);
 assert.deepEqual(Object.keys(CAREER_WEIGHTS.redraft),['winning','scoring','schedule','lineup','championships']);
});

 test('history gives sustained winning more credit without changing raw results',async()=>{
 const {historyAdjustedWinning}=await import('../src/score-scale.js');
 const short=historyAdjustedWinning(21,5),long=historyAdjustedWinning(156,104);
 assert.ok(long.winningScorePct>short.winningScorePct);
 assert.equal(historyAdjustedWinning(13,13).winningHistoryWeight,.5);
 assert.equal(historyAdjustedWinning(52,52).winningHistoryWeight,.8);
 assert.equal(historyAdjustedWinning(0,104).winningScorePct,0);
 assert.equal(historyAdjustedWinning(0,0).winningScorePct,null);
 assert.equal(historyAdjustedWinning(12,12,2).winningScorePct,25);
 });
