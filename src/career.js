import {evidenceSummary,completeScoringWeeks} from './evidence.js';
import {allPlayRecord,allPlayRecords} from './all-play.js';
import {careerMetrics} from './career-metrics.js';
import {expected} from './rating.js';
import {CAREER_WEIGHTS,scaleScore,ALGORITHM_VERSION,CORE_COVERAGE_MINIMUM,MIN_CORE_GAMES,historyAdjustedWinning} from './score-scale.js';
import {normalizedScoring,scheduleAdjustedRecords,lineupEfficiency} from './skill-metrics.js';
export const MIN_CAREER_GAMES=26;
const mean=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:0;
// Cross-format career aggregation is a transparent product index, not calibrated skill.
function aggregateCareer(formatResult,games,managers,leagues,memberships=[],known=[],dynasty=false,brackets=[],weeklyScores=[],managerId=null) {
 const identities=new Map(managers.map(m=>[m.id,m])),formats=new Map(),records=new Map(),leagueMap=new Map(leagues.map(l=>[l.id,l]));
 for(const r of formatResult.managers){if(!formats.has(r.id))formats.set(r.id,[]);formats.get(r.id).push(r);}
 const fallback=new Map();
 for(const g of games.filter(g=>g.phase==='regular'))for(const [id,p,q] of [[g.a,g.points_a,g.points_b],[g.b,g.points_b,g.points_a]]){
  const key=`${g.league_id}:${id}`,r=fallback.get(key)||{manager_id:id,league_id:g.league_id,wins:0,losses:0,ties:0};
  r.wins+=p>q?1:0;r.losses+=p<q?1:0;r.ties+=p===q?1:0;fallback.set(key,r);
 }
 for(const m of memberships){if(!m.manager_id)continue;const stats=m.raw?.settings;
  if(stats&&Number.isFinite(stats.wins)&&Number.isFinite(stats.losses))records.set(`${m.league_id}:${m.manager_id}`,{...m,wins:stats.wins,losses:stats.losses,ties:stats.ties||0,source:'standings'});
 }
 for(const [key,r]of fallback)if(!records.has(key))records.set(key,{...r,source:'matchups'});
 const completeScores=completeScoringWeeks(weeklyScores,leagues);
 const group=(items,key)=>{const map=new Map();for(const item of items){const k=key(item);if(!map.has(k))map.set(k,[]);map.get(k).push(item);}return map;};
 const recordsBy=group([...records.values()],r=>r.manager_id),knownBy=group(known,r=>r.manager_id),membersBy=group(memberships,r=>r.manager_id);
 const gamesBy=new Map();for(const g of games)for(const id of [g.a,g.b]){if(!gamesBy.has(id))gamesBy.set(id,[]);gamesBy.get(id).push(g);}
 const strengths=new Map(formatResult.leagues.map(l=>[l.id,l])),bracketsBy=new Map(brackets.map(b=>[b.league_id,b]));
 const allPlays=allPlayRecords(weeklyScores),completePlays=allPlayRecords(completeScores),emptyPlay=allPlayRecord(null,[]);
 const normalized=normalizedScoring(completeScores),adjusted=scheduleAdjustedRecords(games,completeScores),efficiency=lineupEfficiency(completeScores);
 const result=[];
 for(const id of new Set([...formats.keys(),...[...records.values()].map(r=>r.manager_id)])) {
  if(managerId&&id!==managerId)continue;
  const fs=formats.get(id)||[],rs=recordsBy.get(id)||[],ratedGames=fs.reduce((sum,r)=>sum+r.games,0);
  const weighted=fn=>ratedGames?fs.reduce((sum,r)=>sum+fn(r)*r.games,0)/ratedGames:0;
  const observed=[...new Set([...(knownBy.get(id)||[]).map(m=>m.league_id),...rs.map(r=>r.league_id),...fs.flatMap(r=>r.leagues)])];
  const record={wins:0,losses:0,ties:0};rs.forEach(r=>{record.wins+=r.wins;record.losses+=r.losses;record.ties+=r.ties;});
  const count=record.wins+record.losses+record.ties;
  const seasonResults={};for(const r of rs){const season=leagueMap.get(r.league_id)?.season;if(!season)continue;const s=seasonResults[season]||{games:0,results:0};s.games+=r.wins+r.losses+r.ties;s.results+=r.wins+r.ties*.5;seasonResults[season]=s;}
  const seasonRates=Object.values(seasonResults).filter(s=>s.games).map(s=>100*s.results/s.games),avg=mean(seasonRates);
  const strength=observed.map(id=>strengths.get(id)).filter(Boolean).map(l=>({id:l.id,name:l.name,season:l.season,strength:l.score}));
  const averageLeagueStrength=strength.length?mean(strength.map(l=>l.strength)):null;
  const {metrics:additional,...achievements}=careerMetrics(id,gamesBy.get(id)||[],observed.map(id=>leagueMap.get(id)).filter(Boolean),membersBy.get(id)||[],observed.map(id=>bracketsBy.get(id)).filter(Boolean));
  const allPlay=allPlays.get(id)||emptyPlay,completeAllPlay=completePlays.get(id)||emptyPlay;
  const history=historyAdjustedWinning(record.wins,record.losses,record.ties);
  const normalizedRecord=normalized.get(id),adjustedRecord=adjusted.get(id),lineupRecord=efficiency.get(id);
  const metrics={winning:history.winningScorePct,scoring:normalizedRecord?.value??null,schedule:adjustedRecord?.value??null,lineup:lineupRecord?.value??null};
  // Only verified titles earn credit. Missing brackets remain unknown in the UI.
  // Include known completed seasons in the denominator to avoid rewarding missing losses.
  const completedTitleSeasons=new Set(rs.filter(r=>{const l=leagueMap.get(r.league_id);return l?.raw?.status==='complete'||l?.season<new Date().getFullYear();}).map(r=>r.league_id));
  const championshipSeasons=Math.max(completedTitleSeasons.size,achievements.postseasonSeasons);
  metrics.championships=championshipSeasons?100*(achievements.championships??0)/championshipSeasons:0;
  const weights=CAREER_WEIGHTS[dynasty?'dynasty':'redraft'];
  const base={breakdown:Object.entries(weights).map(([key,weight])=>{
   const value=metrics[key]==null?null:Math.max(0,Math.min(100,metrics[key]));
   return {key,weight,effectiveWeight:weight,value,contribution:value==null?null:value*weight/100};
  })};
  // Never renormalize missing metrics. Without all core signals no score is published.
  const rawIndex=base.breakdown.every(b=>b.value!==null)?base.breakdown.reduce((sum,b)=>sum+b.contribution,0):null;
  const achievementIndex=additional.championships==null||additional.playoffs==null?null:Math.round((additional.championships*.65+additional.playoffs*.35)*10)/10;
  // An API import cannot certify every league ever played, so 100 stays reserved.
  const uncappedScore=scaleScore(rawIndex,{dynasty,historyComplete:false,...record,leagueStrengths:strength.map(l=>l.strength)});
  const series=new Set();for(const lid of observed){let l=leagueMap.get(lid),root=lid,seen=new Set();while(l?.previous_id&&!seen.has(root)){seen.add(root);root=l.previous_id;l=leagueMap.get(root);}series.add(root);}
  const seasons=[...new Set(observed.map(l=>leagueMap.get(l)?.season).filter(Boolean))].sort();
  const completedSeasons=rs.filter(r=>{
   const l=leagueMap.get(r.league_id),weeks=Number(l?.raw?.settings?.playoff_week_start)-1;
   const ended=l?.raw?.status==='complete'||l?.season<new Date().getFullYear();
   const required=weeks*(l?.raw?.settings?.league_average_match?2:1);
   return ended&&weeks>=1&&weeks<=18&&r.wins+r.losses+r.ties>=required;
  }).map(r=>r.league_id);
  const qualified=dynasty?completedSeasons.length>0:count>=MIN_CAREER_GAMES;
  const eligibleRecords=rs.filter(r=>leagueMap.get(r.league_id)?.eligible!==false);
  const expectedGames=eligibleRecords.reduce((n,r)=>n+r.wins+r.losses+r.ties,0);
  const independentWeeks=new Set((gamesBy.get(id)||[]).map(g=>`${g.season}:${g.week}`)).size;
  const eligibleKnown=observed.filter(lid=>leagueMap.get(lid)?.eligible!==false).length;
  const evidence=evidenceSummary({ratedGames,expectedGames,completeWeeks:completeAllPlay.allPlayWeeks,independentWeeks,seasons:seasons.length,series:series.size,knownLeagues:observed.length,recordLeagues:rs.length,eligibleKnown,eligibleRecords:eligibleRecords.length,connected:fs.some(r=>r.componentSize>2&&!r.provisional)});
  evidence.maxPfCoverage=completeAllPlay.allPlayWeeks?Math.round(100*(lineupRecord?.weeks||0)/completeAllPlay.allPlayWeeks):0;
  const coreReady=ratedGames>=MIN_CORE_GAMES&&completeAllPlay.allPlayWeeks>=MIN_CORE_GAMES&&expectedGames>0&&ratedGames/expectedGames>=CORE_COVERAGE_MINIMUM&&completeAllPlay.allPlayWeeks/ratedGames>=CORE_COVERAGE_MINIMUM&&
    normalizedRecord?.weeks>=MIN_CORE_GAMES&&adjustedRecord?.games>=MIN_CORE_GAMES&&lineupRecord?.weeks>=MIN_CORE_GAMES&&lineupRecord.weeks/completeAllPlay.allPlayWeeks>=CORE_COVERAGE_MINIMUM&&rawIndex!==null;
  const knownCoverageReady=eligibleKnown>0&&eligibleRecords.length/eligibleKnown>=CORE_COVERAGE_MINIMUM;
  const rankEligible=qualified&&coreReady&&knownCoverageReady;
  const score=uncappedScore===null?null:rankEligible?uncappedScore:Math.min(30,uncappedScore);
  const scoreCapped=uncappedScore!==null&&score<uncappedScore;
  const provisional=evidence.confidence<75||fs.every(r=>r.provisional);
  result.push({...identities.get(id),id,cohort:'career',...record,...history,games:count,ratedGames,score,rawIndex,scoreVersion:ALGORITHM_VERSION,championshipSeasons,championshipScoreRate:metrics.championships,achievementIndex,evidence,coreReady:coreReady&&knownCoverageReady,rankEligible,performanceAllPlayPct:completeAllPlay.allPlayWinPct,normalizedScoring:normalizedRecord?.value??null,scheduleAdjustedPerformance:adjustedRecord?.value??null,maxPfEfficiency:lineupRecord?.value??null,maxPfWeeks:lineupRecord?.weeks??0,completeScoringWeeks:completeAllPlay.allPlayWeeks,...achievements,...allPlay,uncappedScore,scoreCapped,qualified,qualificationRule:dynasty?'full-season':'26-games',completedSeasonCount:completedSeasons.length,minimumGames:dynasty?null:MIN_CAREER_GAMES,gamesRemaining:dynasty?null:Math.max(0,MIN_CAREER_GAMES-count),rank:null,percentile:null,breakdown:base.breakdown,
   winPct:count?100*(record.wins+.5*record.ties)/count:0,qualityWins:fs.reduce((sum,r)=>sum+r.qualityWins,0),
   opponentRating:weighted(r=>r.opponentRating),averageLeagueStrength,leagueStrengths:strength,
   leagueCount:observed.length,recordLeagueCount:rs.length,ratedLeagueCount:new Set(fs.flatMap(r=>r.leagues)).size,seriesCount:series.size,
   seasons,seasonCount:seasons.length,leagues:observed,formats:fs.length,provisional,confidence:evidence.confidence,
   reason:dynasty&&!qualified?'Unranked · One full completed dynasty season required':!dynasty&&!qualified?`Unranked · ${count}/${MIN_CAREER_GAMES} games played · ${MIN_CAREER_GAMES-count} more to qualify`:lineupRecord?.weeks<MIN_CORE_GAMES||!lineupRecord?'Unranked · MaxPF lineup evidence incomplete':(!coreReady||!knownCoverageReady)?'Unranked · Core matchup coverage incomplete':provisional?'Limited evidence; the winning component is discounted for short history':null,historyIncomplete:true,
   totalPoints:fs.reduce((sum,r)=>sum+r.totalPoints,0),averagePoints:weighted(r=>r.averagePoints),
   recordSources:[...new Set(rs.map(r=>r.source))],seasonResults,careerConsistency:Math.max(0,avg-Math.sqrt(mean(seasonRates.map(v=>(v-avg)**2))))});
 }
 const sorted=result.filter(r=>r.rankEligible&&r.score!==null).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
 let rank=0;for(let i=0;i<sorted.length;i++){if(!i||sorted[i].score!==sorted[i-1].score)rank=i+1;sorted[i].rank=rank;sorted[i].percentile=sorted.length>1?Math.round(100*(sorted.length-rank)/(sorted.length-1)):null;}
 return result.sort((a,b)=>(b.score??-1)-(a.score??-1));
}

export function careerRankings(formatResult,games,managers,leagues,memberships=[],known=[],brackets=[],weeklyScores=[],managerId=null) {
 return [{types:[0,1],key:'redraft',name:'Redraft / Keeper'},{types:[2],key:'dynasty',name:'Dynasty'}].flatMap(({types,key,name})=>{
  const ls=leagues.filter(l=>types.includes(l.raw?.settings?.type)),ids=new Set(ls.map(l=>l.id)),cohorts=new Set(ls.map(l=>l.cohort));
  const ratings={...formatResult,managers:formatResult.managers.filter(m=>cohorts.has(m.cohort)),leagues:formatResult.leagues.filter(l=>ids.has(l.id))};
  return aggregateCareer(ratings,games.filter(g=>ids.has(g.league_id)),managers,ls,memberships.filter(m=>ids.has(m.league_id)),known.filter(m=>ids.has(m.league_id)),key==='dynasty',brackets.filter(b=>ids.has(b.league_id)),weeklyScores.filter(s=>ids.has(s.league_id)),managerId).map(m=>({...m,cohort:key,leagueType:name}));
 });
}
