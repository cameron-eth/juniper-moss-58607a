import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {rate} from '../src/rating.js';
import {careerRankings} from '../src/legacy/career-v7.js';
import {careerRankings as candidateRankings} from '../src/career.js';
test('background ranking calculation preserves main-thread results',async()=>{
 const managers=[{id:'a',username:'a'},{id:'b',username:'b'}];
 const leagues=[{id:'l',season:2025,eligible:true,cohort:'redraft',raw:{total_rosters:2,settings:{type:0}}}];
 const games=[{id:'g',league_id:'l',season:2025,week:1,phase:'regular',cohort:'redraft',a:'a',b:'b',points_a:100,points_b:90}];
 const data={managers,leagues,games,memberships:[],known:[],brackets:[],weeklyScores:[]};
 const expected=rate(games,managers,leagues);expected.career=careerRankings(expected,games,managers,leagues,[],[],[],[]);expected.algorithmVersion='career-v7';
 const actual=await new Promise((resolve,reject)=>{const worker=new Worker(new URL('../src/ranking-worker.js',import.meta.url),{workerData:data});worker.once('message',resolve);worker.once('error',reject);});
 delete actual.generatedAt;delete expected.generatedAt;assert.deepEqual(actual,expected);
 const targeted=await new Promise((resolve,reject)=>{const worker=new Worker(new URL('../src/ranking-worker.js',import.meta.url),{workerData:{...data,managerId:'a'}});worker.once('message',resolve);worker.once('error',reject);});
 assert.deepEqual(targeted.career,expected.career.filter(m=>m.id==='a'));
 const candidate=await new Promise((resolve,reject)=>{const worker=new Worker(new URL('../src/ranking-worker.js',import.meta.url),{workerData:{...data,managerId:'a'},env:{...process.env,SLEEPER_SKILL_V8:'1'}});worker.once('message',resolve);worker.once('error',reject);});
 assert.equal(candidate.career[0].scoreVersion,'career-v8');
 assert.deepEqual(candidate.career,candidateRankings(expected,games,managers,leagues,[],[],[],[], 'a'));

});
