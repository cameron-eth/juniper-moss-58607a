import {rate} from './rating.js';
import {careerRankings} from './career.js';
import {careerRankings as careerV7} from './legacy/career-v7.js';
import {allPlayRecords} from './all-play.js';
import {completeScoringWeeks} from './evidence.js';

const key=(id,cohort)=>`${cohort}:${id}`;
const outcome=g=>g.points_a>g.points_b?1:g.points_a<g.points_b?0:.5;
const credit=(a,b,y)=>y===.5||a===b?.5:((a>b?1:0)===y?1:0);
const ratio=(sum,n)=>n?sum/n:null;
export function backtest(data){
 const mapped=data.leagues.map(l=>({...l,cohort:l.raw?.settings?.type===2?'dynasty':[0,1].includes(l.raw?.settings?.type)?'redraft':'unknown'}));
 const byLeague=new Map(mapped.map(l=>[l.id,l]));
 const games=data.games.filter(g=>g.phase==='regular').map(g=>({...g,cohort:byLeague.get(g.league_id)?.cohort||'unknown'}));
 const seasons=[...new Set(games.map(g=>g.season))].sort(),windows=[];
 for(const holdout of seasons.slice(1)){
  const prior=games.filter(g=>g.season<holdout),held=games.filter(g=>g.season===holdout),leagues=mapped.filter(l=>l.season<holdout),ids=new Set(leagues.map(l=>l.id));
  const members=data.memberships.filter(m=>ids.has(m.league_id)),scores=data.weeklyScores.filter(s=>ids.has(s.league_id)),brackets=data.brackets.filter(b=>ids.has(b.league_id));
  const ratings=rate(prior,data.managers,leagues);
  const candidate=new Map(careerRankings(ratings,prior,data.managers,leagues,members,[],brackets,scores).map(r=>[key(r.id,r.cohort),r]));
  const previous=new Map(careerV7(ratings,prior,data.managers,leagues,members,[],brackets,scores).map(r=>[key(r.id,r.cohort),r]));
  const allPlay=allPlayRecords(completeScoringWeeks(scores,leagues));
  let n=0,candidateCorrect=0,previousCorrect=0,winCorrect=0,allPlayCorrect=0,qualifiedPairs=0;
  const people=new Set(),leagueIds=new Set();
  for(const g of held){
   const a=candidate.get(key(g.a,g.cohort)),b=candidate.get(key(g.b,g.cohort)),oldA=previous.get(key(g.a,g.cohort)),oldB=previous.get(key(g.b,g.cohort));
   if(!a?.coreReady||!b?.coreReady||a.uncappedScore==null||b.uncappedScore==null||oldA?.uncappedScore==null||oldB?.uncappedScore==null)continue;
   const apA=allPlay.get(g.a)?.allPlayWinPct,apB=allPlay.get(g.b)?.allPlayWinPct;
   if(apA==null||apB==null)continue;
   n++;const y=outcome(g);
   candidateCorrect+=credit(a.uncappedScore,b.uncappedScore,y);
   previousCorrect+=credit(oldA.uncappedScore,oldB.uncappedScore,y);
   winCorrect+=credit(a.winPct,b.winPct,y);
   allPlayCorrect+=credit(apA,apB,y);
   qualifiedPairs+=a.rankEligible&&b.rankEligible?1:0;people.add(key(g.a,g.cohort));people.add(key(g.b,g.cohort));leagueIds.add(g.league_id);
  }
  windows.push({holdoutSeason:holdout,totalHoldoutGames:held.length,pairedGames:n,coveragePct:held.length?Math.round(1000*n/held.length)/10:0,
   managers:people.size,leagues:leagueIds.size,bothRankEligibleGames:qualifiedPairs,
   candidateAccuracy:ratio(candidateCorrect,n),previousAccuracy:ratio(previousCorrect,n),winPercentageAccuracy:ratio(winCorrect,n),allPlayAccuracy:ratio(allPlayCorrect,n),chanceAccuracy:.5});
 }
 const pairedGames=windows.reduce((n,w)=>n+w.pairedGames,0),totalHoldoutGames=windows.reduce((n,w)=>n+w.totalHoldoutGames,0);
 const combined=field=>ratio(windows.reduce((n,w)=>n+(w[field]??0)*w.pairedGames,0),pairedGames);
 const summary={pairedGames,totalHoldoutGames,coveragePct:totalHoldoutGames?Math.round(1000*pairedGames/totalHoldoutGames)/10:0,
  candidateAccuracy:combined('candidateAccuracy'),previousAccuracy:combined('previousAccuracy'),winPercentageAccuracy:combined('winPercentageAccuracy'),allPlayAccuracy:combined('allPlayAccuracy'),chanceAccuracy:.5};
 return {generatedAt:new Date().toISOString(),candidate:'career-v8',baseline:'career-v7',
  protocol:'Freeze all inputs before each held-out season. Score the same pairs with complete MaxPF evidence in candidate and baselines. Predict the higher next-season matchup score; ties receive half credit. No fitting or calibration.',
  windows,summary,
  limitations:['Imported history is incomplete and not a random sample of Sleeper users.','Repeated managers and leagues make games dependent; matchup accuracy is a noisy proxy for managerial skill.','Coverage is conditional on complete lineup and scoring metadata; low coverage cannot establish broad superiority.','Score anchors are product conventions, not calibrated win probabilities.'],
  decision:pairedGames<100?'Insufficient paired holdout coverage to claim predictive improvement.':summary.candidateAccuracy<=Math.max(summary.previousAccuracy,summary.winPercentageAccuracy,summary.allPlayAccuracy,.5)?'Candidate has not beaten the strongest baseline on held-out games. Keep experimental.':'Candidate exceeds these descriptive baselines; validate on more independent leagues and seasons before claiming skill prediction.'};
}
