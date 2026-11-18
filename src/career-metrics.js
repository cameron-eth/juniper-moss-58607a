const clamp=v=>Math.max(0,Math.min(100,v));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
const rosterId=v=>Number.isInteger(v)&&v>0;
// Championship bracket only: placement match p=1 identifies the title game.
// Empty/incomplete brackets do not establish a missed playoff appearance.
export function careerMetrics(id,games,leagues,memberships,brackets){
 const leagueMap=new Map(leagues.map(l=>[l.id,l]));
 const bracketMap=new Map(brackets.map(b=>[b.league_id,b.raw]));
 let championships=0,playoffAppearances=0,postseasonSeasons=0,expectedTitles=0,expectedPlayoffs=0;
 const seen=new Set();
 for(const m of memberships){
  if(m.manager_id!==id||seen.has(m.league_id)||!rosterId(m.roster_id))continue;
  seen.add(m.league_id);
  const l=leagueMap.get(m.league_id),bracket=bracketMap.get(m.league_id),size=Number(l?.raw?.total_rosters),spots=Number(l?.raw?.settings?.playoff_teams);
  if(!Array.isArray(bracket)||!(size>=spots&&spots>=2))continue;
  const final=bracket.find(g=>g.p===1&&rosterId(g.w));
  const participants=new Set(bracket.flatMap(g=>[g.t1,g.t2]).filter(rosterId));
  if(!final||!participants.has(final.w)||participants.size!==spots)continue;
  postseasonSeasons++;expectedTitles+=1/size;expectedPlayoffs+=spots/size;
  championships+=final.w===m.roster_id?1:0;
  playoffAppearances+=participants.has(m.roster_id)?1:0;
 }
 const observed=games.filter(g=>g.phase==='regular'&&(g.a===id||g.b===id));
 const margins=[],winMargins=[],normalized=[];
 let pointsFor=0,pointsAgainst=0;
 for(const g of observed){
  const pf=g.a===id?g.points_a:g.points_b,pa=g.a===id?g.points_b:g.points_a;
  pointsFor+=pf;pointsAgainst+=pa;margins.push(pf-pa);
  if(pf>pa)winMargins.push(pf-pa);
  const scale=Math.abs(pf)+Math.abs(pa);
  if(scale>0)normalized.push((pf-pa)/scale);
 }
 const totalScale=Math.abs(pointsFor)+Math.abs(pointsAgainst);
 return {
  championships:postseasonSeasons?championships:null,
  playoffAppearances:postseasonSeasons?playoffAppearances:null,
  postseasonSeasons,
  championshipRate:postseasonSeasons?100*championships/postseasonSeasons:null,
  playoffRate:postseasonSeasons?100*playoffAppearances/postseasonSeasons:null,
  pointsFor:observed.length?pointsFor:null,pointsAgainst:observed.length?pointsAgainst:null,
  pfPaRatio:observed.length&&pointsAgainst>0?pointsFor/pointsAgainst:null,
  averageMargin:mean(margins),averageVictoryMargin:mean(winMargins),marginGames:observed.length,
  metrics:{
   championships:postseasonSeasons?clamp(50*championships/expectedTitles):null,
   playoffs:postseasonSeasons?clamp(50*playoffAppearances/expectedPlayoffs):null,
   margin:normalized.length?clamp(50+100*mean(normalized)):null,
   pfpa:totalScale>0?clamp(50+100*(pointsFor-pointsAgainst)/totalScale):null
  }
 };
}
