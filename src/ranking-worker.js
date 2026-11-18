import {parentPort,workerData} from 'node:worker_threads';
import {careerRankings} from './career.js';
import {careerRankings as careerV7} from './legacy/career-v7.js';
import {rate} from './rating.js';
const data=workerData;
    const careerLeagues=data.leagues.map(l=>({...l,cohort:l.raw?.settings?.type===2?'dynasty':[0,1].includes(l.raw?.settings?.type)?'redraft':'unknown'}));
    const typeByLeague=new Map(careerLeagues.map(l=>[l.id,l.cohort]));
    const careerGames=data.games.map(g=>({...g,cohort:typeByLeague.get(g.league_id)||'unknown'}));
    const result=rate(careerGames,data.managers,careerLeagues);
    const useV8=process.env.SLEEPER_SKILL_V8==='1';
    if(useV8){
      const previous=careerV7(result,careerGames,data.managers,careerLeagues,data.memberships,data.known,data.brackets,data.weeklyScores,data.managerId||null);
      const candidate=careerRankings(result,careerGames,data.managers,careerLeagues,data.memberships,data.known,data.brackets,data.weeklyScores,data.managerId||null);
      if(!data.managerId){
        const priorReady=previous.filter(row=>row.rankEligible).length;
        const candidateReady=candidate.filter(row=>row.rankEligible).length;
        if(priorReady===0||candidateReady/priorReady<.8)throw Error(`V8 publication withheld: ${candidateReady}/${priorReady} ranked profiles have complete MaxPF evidence`);
      }
      result.career=candidate;
    }else result.career=careerV7(result,careerGames,data.managers,careerLeagues,data.memberships,data.known,data.brackets,data.weeklyScores,data.managerId||null);
    result.algorithmVersion=useV8?'career-v8':'career-v7';

parentPort.postMessage(data.managerId?{generatedAt:result.generatedAt,career:result.career}:result);
