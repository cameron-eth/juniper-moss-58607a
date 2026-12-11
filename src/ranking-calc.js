// The ranking calculation, from rows already read: format ratings (src/rating.js), then the career
// rows that are published. With data.managerId only that manager's career rows are returned.
//
// `lean` is for the ranking thread, which owns its rows and publishes only career and league rows:
// - each game's group is written onto the row it was given, instead of onto a copy of every game;
// - the per-game predictions and per-week rating histories that rate() also returns (for
//   backtests) are released before the career step, which does not read them. The result then has
//   predictionCount and an empty predictions list.
// `stage(name)` is called between steps so the caller can log memory.
import {careerRankings} from './career.js';
import {careerRankings as careerV7} from './legacy/career-v7.js';
import {rate} from './rating.js';
export function calculate(data,{stage=()=>{},lean=false}={}){
 const careerLeagues=data.leagues.map(l=>({...l,cohort:l.raw?.settings?.type===2?'dynasty':[0,1].includes(l.raw?.settings?.type)?'redraft':'unknown'}));
 const typeByLeague=new Map(careerLeagues.map(l=>[l.id,l.cohort]));
 let careerGames;
 if(lean){careerGames=data.games;for(const g of careerGames)g.cohort=typeByLeague.get(g.league_id)||'unknown';}
 else careerGames=data.games.map(g=>({...g,cohort:typeByLeague.get(g.league_id)||'unknown'}));
 const result=rate(careerGames,data.managers,careerLeagues);
 if(lean){
  result.predictionCount=result.predictions.length;result.predictions=[];
  for(const manager of result.managers)manager.history=undefined;
 }
 stage('rated');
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
 stage('career');
 return data.managerId?{generatedAt:result.generatedAt,career:result.career}:result;
}
