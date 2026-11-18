import {parentPort,workerData} from 'node:worker_threads';
import {careerRankings} from './career.js';
import {rate} from './rating.js';
const data=workerData;
    const careerLeagues=data.leagues.map(l=>({...l,cohort:l.raw?.settings?.type===2?'dynasty':[0,1].includes(l.raw?.settings?.type)?'redraft':'unknown'}));
    const typeByLeague=new Map(careerLeagues.map(l=>[l.id,l.cohort]));
    const careerGames=data.games.map(g=>({...g,cohort:typeByLeague.get(g.league_id)||'unknown'}));
    const result=rate(careerGames,data.managers,careerLeagues);
    result.career=careerRankings(result,careerGames,data.managers,careerLeagues,data.memberships,data.known,data.brackets,data.weeklyScores,data.managerId||null);

parentPort.postMessage(data.managerId?{generatedAt:result.generatedAt,career:result.career}:result);
