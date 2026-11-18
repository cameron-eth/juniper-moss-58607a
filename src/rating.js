export const expected=(a,b)=>1/(1+10**((b-a)/400));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:0;
export const WEIGHTS = {winning:35,quality:20,schedule:15,scoring:20,consistency:10};
export function composite(metrics) {
  const breakdown=Object.entries(WEIGHTS).map(([key,weight])=>({key,weight,value:Math.max(0,Math.min(100,metrics[key])),contribution:Math.max(0,Math.min(100,metrics[key]))*weight/100}));
  return {score:Math.round(breakdown.reduce((sum,x)=>sum+x.contribution,0)*10)/10,breakdown};
}
export function metricsFor(s) {
  if(!s.games)return {winning:50,quality:0,schedule:50,scoring:50,consistency:50};
  const seasonRates=Object.values(s.seasonResults).map(x=>100*x.results/x.games);
  const average=mean(seasonRates),variation=Math.sqrt(mean(seasonRates.map(x=>(x-average)**2)));
  return {winning:100*(s.wins+.5*s.ties)/s.games,quality:100*s.qualityWins/s.games,schedule:100*expected(mean(s.opponents),1500),scoring:mean(s.allPlay),consistency:Math.max(0,average-variation)};
}
export function rate(games,managers,leagues) {
  const names=new Map(managers.map(m=>[m.id,m]));
  const series=new Map(leagues.map(l=>[l.id,l.previous_id||l.id]));
  // Follow observed predecessor links so renewals do not count as independent leagues.
  for(const l of leagues) { let id=l.id,seen=new Set(); while(series.has(id)&&series.get(id)!==id&&!seen.has(id)) {seen.add(id);id=series.get(id);} series.set(l.id,id); }
  const cohorts=[...new Set(games.map(g=>g.cohort))], output=[],leagueOutput=[], predictions=[];
  for(const cohort of cohorts) {
    const input=games.filter(g=>g.cohort===cohort&&g.phase==='regular').sort((a,b)=>a.season-b.season||a.week-b.week||a.id.localeCompare(b.id));
    const states=new Map(),parent=new Map(),leagueEvidence=new Map();
    const find=id=>{ if(parent.get(id)!==id) parent.set(id,find(parent.get(id))); return parent.get(id); };
    for(const g of input) for(const id of [g.a,g.b]) if(!states.has(id)) {
      states.set(id,{id,cohort,rating:1500,games:0,wins:0,losses:0,ties:0,qualityWins:0,opponents:[],history:[],leagues:new Set(),series:new Set(),seasons:new Set(),points:[],allPlay:[],seasonResults:{}}); parent.set(id,id);
    }
    for(const g of input) parent.set(find(g.a),find(g.b));
    const sizes=new Map(); for(const id of states.keys()) sizes.set(find(id),(sizes.get(find(id))||0)+1);
    const reference=[...sizes].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0]?.[0];

    for(let i=0;i<input.length;) {
      const first=input[i],batch=[];
      while(i<input.length&&input[i].season===first.season&&input[i].week===first.week) batch.push(input[i++]);
      const weeklyPoints=new Map();
      for(const g of batch) {if(!weeklyPoints.has(g.league_id))weeklyPoints.set(g.league_id,new Map());weeklyPoints.get(g.league_id).set(g.a,g.points_a);weeklyPoints.get(g.league_id).set(g.b,g.points_b);}
      const counts=new Map(),deltas=new Map();
      for(const g of batch) for(const id of [g.a,g.b]) counts.set(id,(counts.get(id)||0)+1);
      const pre=new Map([...states].map(([id,s])=>[id,{rating:s.rating,games:s.games,wins:s.wins,ties:s.ties,score:composite(metricsFor(s)).score}]));
      for(const [leagueId,points] of weeklyPoints){
        const e=leagueEvidence.get(leagueId)||{ratings:[],members:new Set(),weeks:new Set()};
        e.weeks.add(first.week);
        for(const id of points.keys()){e.ratings.push(pre.get(id).rating);e.members.add(id);}
        leagueEvidence.set(leagueId,e);
      }
      for(const g of batch) {
        const a=states.get(g.a),b=states.get(g.b),pa=pre.get(g.a),pb=pre.get(g.b);
        const outcome=g.points_a===g.points_b?.5:g.points_a>g.points_b?1:0;
        const p=expected(pa.rating,pb.rating),weight=1/Math.max(counts.get(a.id),counts.get(b.id));
        const delta=24*weight*(outcome-p);
        deltas.set(a.id,(deltas.get(a.id)||0)+delta);deltas.set(b.id,(deltas.get(b.id)||0)-delta);
        const baseA=(pa.wins+pa.ties*.5+5)/(pa.games+10),baseB=(pb.wins+pb.ties*.5+5)/(pb.games+10);
        predictions.push({season:g.season,week:g.week,cohort,p,outcome,rankPrediction:pa.score===pb.score?.5:pa.score>pb.score?1:0,winPct:baseA/(baseA+baseB),id:g.id});
        for(const [s,opponent,result,points] of [[a,pb,outcome,g.points_a],[b,pa,1-outcome,g.points_b]]) {
          const peers=[...weeklyPoints.get(g.league_id)].filter(([id])=>id!==s.id).map(([,v])=>v);
          if(peers.length)s.allPlay.push(100*peers.reduce((sum,v)=>sum+(points>v?1:points===v?.5:0),0)/peers.length);
          const seasonStats=s.seasonResults[g.season]||{games:0,results:0};seasonStats.games++;seasonStats.results+=result;s.seasonResults[g.season]=seasonStats;
          s.games++;s.wins+=result===1?1:0;s.losses+=result===0?1:0;s.ties+=result===.5?1:0;
          s.qualityWins+=result===1&&opponent.rating>=1550&&opponent.games>=20?1:0;
          s.opponents.push(opponent.rating);s.leagues.add(g.league_id);s.series.add(series.get(g.league_id)||g.league_id);s.seasons.add(g.season);s.points.push(points);
        }
      }
      for(const [id,delta] of deltas) {const s=states.get(id);s.rating+=delta;s.history.push({season:first.season,week:first.week,rating:Math.round(s.rating*10)/10});}
    }
    const list=[...states.values()];
    for(const s of list) {
      s.component=find(s.id);s.componentSize=sizes.get(s.component);
      s.provisional=s.games<20||s.series.size<2||s.component!==reference;
      s.reason=s.games<20?'Fewer than 20 observed games':s.series.size<2?'Evidence from one league series':s.component!==reference?'Disconnected from reference population':null;
      s.confidence=Math.round(100*(1-Math.exp(-s.games/40))*Math.min(1,s.series.size/3));
      Object.assign(s,composite(metricsFor(s)));
    }
    const eligible=list.filter(s=>!s.provisional).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
    const places=new Map(eligible.map((s,i)=>[s.id,i])),scorePositions=new Map();
    eligible.forEach((s,i)=>{const p=scorePositions.get(s.score)||{higher:i,lower:0};p.lower=eligible.length-i-1;scorePositions.set(s.score,p);});
    for(const s of list) {
      const place=places.get(s.id)??-1;
      output.push({...names.get(s.id),...s,rank:place<0?null:1+scorePositions.get(s.score).higher,
        percentile:place<0?null:Math.round(100*scorePositions.get(s.score).lower/Math.max(1,eligible.length-1)),
        totalPoints:s.points.reduce((sum,n)=>sum+n,0),averagePoints:mean(s.points),winPct:100*(s.wins+.5*s.ties)/s.games,opponentRating:mean(s.opponents),leagueCount:s.leagues.size,seriesCount:s.series.size,
        seasonCount:s.seasons.size,leagues:[...s.leagues],seasons:[...s.seasons],series:undefined,opponents:undefined,points:undefined,allPlay:undefined});
    }
    const leagueMembers=new Map();
    for(const member of list)for(const id of member.leagues){if(!leagueMembers.has(id))leagueMembers.set(id,[]);leagueMembers.get(id).push(member);}
    for(const l of leagues.filter(l=>l.cohort===cohort)) {
      const members=leagueMembers.get(l.id)||[]; if(!members.length) continue;
      const evidence=leagueEvidence.get(l.id),avg=mean(evidence.ratings),score=100*expected(avg,1500);
      const expectedTeams=Number(l.raw?.total_rosters)||null,observedTeams=evidence.members.size;
      const teamCoverage=expectedTeams?Math.min(100,100*observedTeams/expectedTeams):0;
      const observedWeeks=evidence.weeks.size;
      const coverageReady=teamCoverage>=80&&observedWeeks>=6;
      const ordered=members.map(s=>s.rating).sort((a,b)=>a-b),n=ordered.length;
      leagueOutput.push({id:l.id,name:l.name,season:l.season,cohort,score:Math.round(score*10)/10,
        grade:score>=75?'S':score>=65?'A':score>=55?'B':score>=45?'C':score>=35?'D':'F',
        averageRating:avg,medianRating:(ordered[Math.floor((n-1)/2)]+ordered[Math.floor(n/2)])/2,
        confidence:Math.round(Math.min(1,observedWeeks/26)*teamCoverage),teamCoverage,observedWeeks,observedTeams,expectedTeams,coverageReady,scoreVersion:'league-v2',crossLeagueShare:members.filter(s=>s.series.size>1).length/n,
        eliteShare:members.filter(s=>s.rating>=1550&&!s.provisional).length/n,
        spread:Math.round(Math.sqrt(mean(members.map(s=>(s.rating-avg)**2)))),
        highest:members.reduce((a,b)=>a.rating>b.rating?a:b).id,lowest:members.reduce((a,b)=>a.rating<b.rating?a:b).id,
        provisional:!coverageReady||members.some(s=>s.provisional),members:members.map(s=>s.id),coverage:l.coverage});
    }
  }
  for(const l of leagueOutput) {
    const population=leagueOutput.filter(x=>x.cohort===l.cohort&&!x.provisional);
    l.percentile=l.provisional?null:Math.round(100*population.filter(x=>x.score<l.score).length/Math.max(1,population.length-1));
  }
  return {version:'performance-v5',weights:WEIGHTS,generatedAt:new Date().toISOString(),managers:output,leagues:leagueOutput,predictions};
}
