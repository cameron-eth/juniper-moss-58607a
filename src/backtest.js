import {rate} from './rating.js';
import {careerRankings} from './legacy/career-v5.js';
import {rate as rateV4} from './legacy/rating-v4.js';
import {careerRankings as careerV4} from './legacy/career-v4.js';
const key=(id,cohort)=>`${cohort}:${id}`;
const outcome=g=>g.points_a>g.points_b?1:g.points_a<g.points_b?0:.5;
const credit=(a,b,y)=>y===.5||a===b?.5:(a>b?1:0)===y?1:0;
export function backtest(data){
 const mapped=data.leagues.map(l=>({...l,cohort:l.raw?.settings?.type===2?'dynasty':[0,1].includes(l.raw?.settings?.type)?'redraft':'unknown'}));
 const map=new Map(mapped.map(l=>[l.id,l]));
 const games=data.games.filter(g=>g.phase==='regular').map(g=>({...g,cohort:map.get(g.league_id)?.cohort||'unknown'}));
 const seasons=[...new Set(games.map(g=>g.season))].sort(),windows=[];
 for(const holdout of seasons.slice(1)){
  const prior=games.filter(g=>g.season<holdout),held=games.filter(g=>g.season===holdout),leagues=mapped.filter(l=>l.season<holdout),ids=new Set(leagues.map(l=>l.id));
  const members=data.memberships.filter(m=>ids.has(m.league_id)),scores=data.weeklyScores.filter(s=>ids.has(s.league_id)),brackets=data.brackets.filter(b=>ids.has(b.league_id));
  const calculate=(rating,career)=>career(rating(prior,data.managers,leagues),prior,data.managers,leagues,members,[],brackets,scores);
  const v5=new Map(calculate(rate,careerRankings).map(r=>[key(r.id,r.cohort),r]));
  const v4=new Map(calculate(rateV4,careerV4).map(r=>[key(r.id,r.cohort),r]));
  let n=0,v5Correct=0,v4Correct=0,baselineCorrect=0,qualifiedPairs=0;const people=new Set(),leagueIds=new Set();
  for(const g of held){
   const a=v5.get(key(g.a,g.cohort)),b=v5.get(key(g.b,g.cohort)),oldA=v4.get(key(g.a,g.cohort)),oldB=v4.get(key(g.b,g.cohort));
   // Paired comparison on the same supported observations; no current-season updates.
   if(!a?.coreReady||!b?.coreReady||a.uncappedScore==null||b.uncappedScore==null||oldA?.uncappedScore==null||oldB?.uncappedScore==null)continue;
   n++;const y=outcome(g);v5Correct+=credit(a.uncappedScore,b.uncappedScore,y);v4Correct+=credit(oldA.uncappedScore,oldB.uncappedScore,y);baselineCorrect+=credit(a.winPct,b.winPct,y);
   qualifiedPairs+=a.rankEligible&&b.rankEligible?1:0;people.add(key(g.a,g.cohort));people.add(key(g.b,g.cohort));leagueIds.add(g.league_id);
  }
  windows.push({holdoutSeason:holdout,totalHoldoutGames:held.length,pairedGames:n,managers:people.size,leagues:leagueIds.size,bothRankEligibleGames:qualifiedPairs,v5Accuracy:n?v5Correct/n:null,v4Accuracy:n?v4Correct/n:null,winPercentageAccuracy:n?baselineCorrect/n:null});
 }
 const pairedGames=windows.reduce((n,w)=>n+w.pairedGames,0);
 const combined=field=>pairedGames?windows.reduce((n,w)=>n+(w[field]??0)*w.pairedGames,0)/pairedGames:null;
 return {generatedAt:new Date().toISOString(),candidate:'career-v5',baseline:'career-v4',protocol:'Freeze all inputs before each held-out season. Compare the higher uncapped score with observed matchup results on the same supported pairs. Tied scores/outcomes receive half credit. No fitting, regression, or scale tuning. Scores are not probabilities.',windows,summary:{pairedGames,v5Accuracy:combined('v5Accuracy'),v4Accuracy:combined('v4Accuracy'),winPercentageAccuracy:combined('winPercentageAccuracy')},limitations:['Imported history is incomplete and not a random sample of Sleeper users.','Repeated managers and leagues make games dependent; percentages are descriptive, not statistical significance tests.','Coverage checks are relative to known imported records, not verified lifetime history.','The fixed score conversion is preserved for compatibility; predictive calibration is not established.'],decision:'Experimental release for evidence handling and interpretability; this report does not establish predictive superiority.'};
}
