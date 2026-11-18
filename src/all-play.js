export async function storeWeeklyScores(db,leagueId,week,entries,owners,{slots,players}={}){
 const {maximumLineupPoints}=await import('./maxpf.js');
 const scores=entries.filter(e=>Number.isInteger(e.roster_id)&&Number.isFinite(e.custom_points??e.points))
  .map(e=>({roster_id:e.roster_id,manager_id:owners.get(e.roster_id)||null,points:e.custom_points??e.points,
    max_points:slots&&players?maximumLineupPoints(e,slots,players):null}));
 await db.query(`INSERT INTO weekly_scores(league_id,week,roster_id,manager_id,points,max_points)
 SELECT $1,$2,roster_id,manager_id,points,max_points FROM jsonb_to_recordset($3::jsonb) AS x(roster_id int,manager_id text,points double precision,max_points double precision)
 ON CONFLICT(league_id,week,roster_id) DO UPDATE SET manager_id=excluded.manager_id,points=excluded.points,max_points=excluded.max_points`,[leagueId,week,JSON.stringify(scores)]);
}
export function allPlayRecord(id,scores){
 const weeks=new Map();
 for(const s of scores){const key=s.league_id+':'+s.week;if(!weeks.has(key))weeks.set(key,new Map());weeks.get(key).set(s.roster_id,s);}
 let wins=0,losses=0,ties=0,observedWeeks=0;
 for(const rosters of weeks.values()){
  const own=[...rosters.values()].filter(s=>s.manager_id===id);
  if(own.length!==1||rosters.size<2)continue;
  observedWeeks++;
  for(const peer of rosters.values()){
   if(peer.roster_id===own[0].roster_id)continue;
   wins+=own[0].points>peer.points?1:0;
   losses+=own[0].points<peer.points?1:0;
   ties+=own[0].points===peer.points?1:0;
  }
 }
 const comparisons=wins+losses+ties;
 return {allPlayWins:comparisons?wins:null,allPlayLosses:comparisons?losses:null,allPlayTies:comparisons?ties:null,allPlayComparisons:comparisons,allPlayWeeks:observedWeeks,allPlayWinPct:comparisons?100*(wins+ties*.5)/comparisons:null};
}

// Calculate each manager once per league-week, sharing the roster comparison work.
export function allPlayRecords(scores){
 const weeks=new Map(),totals=new Map();
 for(const s of scores){const key=s.league_id+':'+s.week;if(!weeks.has(key))weeks.set(key,new Map());weeks.get(key).set(s.roster_id,s);}
 for(const rosters of weeks.values()){
  if(rosters.size<2)continue;
  const owners=new Map();for(const s of rosters.values())owners.set(s.manager_id,(owners.get(s.manager_id)||0)+1);
  for(const own of rosters.values()){
   if(owners.get(own.manager_id)!==1)continue;
   let t=totals.get(own.manager_id);if(!t){t={allPlayWins:0,allPlayLosses:0,allPlayTies:0,allPlayWeeks:0};totals.set(own.manager_id,t);}t.allPlayWeeks++;
   for(const peer of rosters.values()){if(peer.roster_id===own.roster_id)continue;t.allPlayWins+=own.points>peer.points?1:0;t.allPlayLosses+=own.points<peer.points?1:0;t.allPlayTies+=own.points===peer.points?1:0;}
  }
 }
 for(const t of totals.values()){t.allPlayComparisons=t.allPlayWins+t.allPlayLosses+t.allPlayTies;t.allPlayWinPct=100*(t.allPlayWins+t.allPlayTies*.5)/t.allPlayComparisons;}
 return totals;
}
