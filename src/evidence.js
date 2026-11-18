// Evidence is descriptive, never a multiplier or a bonus on performance.
export function evidenceSummary({ratedGames,expectedGames,completeWeeks,independentWeeks,seasons,series,knownLeagues,recordLeagues,connected,eligibleKnown=knownLeagues,eligibleRecords=recordLeagues}){
 const matchupCoverage=expectedGames>0?Math.min(1,ratedGames/expectedGames):0;
 const scoringCoverage=ratedGames>0?Math.min(1,completeWeeks/ratedGames):0;
 const recordCoverage=knownLeagues?Math.min(1,recordLeagues/knownLeagues):0;
 const eligibleRecordCoverage=eligibleKnown?Math.min(1,eligibleRecords/eligibleKnown):0;
 const volume=Math.min(1,independentWeeks/52),breadth=Math.min(1,series/3),duration=Math.min(1,seasons/3);
 const confidence=Math.round(100*Math.min(matchupCoverage,scoringCoverage,recordCoverage,eligibleRecordCoverage)*(0.5*volume+0.25*breadth+0.25*duration)*(connected?1:0.75));
 return {confidence,confidenceLabel:confidence>=75?'high':confidence>=40?'moderate':'limited',matchupCoverage:Math.round(100*matchupCoverage),scoringCoverage:Math.round(100*scoringCoverage),recordCoverage:Math.round(100*recordCoverage),eligibleLeagueRecordCoverage:Math.round(100*eligibleRecordCoverage),independentWeeks,historyComplete:false};
}
// Only complete roster-week observations enter the performance score.
export function completeScoringWeeks(scores,leagues){
 const sizes=new Map(leagues.map(l=>[l.id,Number(l.raw?.total_rosters)]));
 const groups=new Map();for(const row of scores){const k=`${row.league_id}:${row.week}`;if(!groups.has(k))groups.set(k,new Map());groups.get(k).set(row.roster_id,row);}
 return [...groups.values()].filter(g=>{const expected=sizes.get(g.values().next().value.league_id);return Number.isInteger(expected)&&expected>=2&&g.size===expected&&[...g.values()].every(r=>Number.isFinite(r.points));}).flatMap(g=>[...g.values()]);
}
