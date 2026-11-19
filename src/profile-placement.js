// Place one manager's freshly computed career rows in an already published run, without moving
// anyone else: rank = 1 + ranked rows in the cohort with a higher score; percentile against the
// ranked population including this manager. The next full publish re-ranks everyone.
// query(sql,args) runs against the database that holds the published run.
export async function placeProfile(query,runId,managerId,result){
 const records=[];
 for(const row of result.career||[]){
  let rank=null,percentile=null;
  if(row.rankEligible){
   const {rows:[place]}=await query(`SELECT count(*) FILTER (WHERE coalesce(score,-1)>$4)::int AS higher,count(*)::int AS population
    FROM ranking_rows WHERE run_id=$1 AND cohort=$2 AND ranked AND manager_id<>$3`,[runId,row.cohort,managerId,row.score??-1]);
   rank=place.higher+1;const population=place.population+1;
   percentile=population>1?Math.round(100*(population-rank)/(population-1)):null;
  }
  records.push({run_id:runId,cohort:row.cohort,manager_id:managerId,ranked:Boolean(row.rankEligible),rank,score:row.score??null,games:row.games??null,provisional:row.provisional??null,
   payload:{...row,rank,percentile,calculatedAt:result.generatedAt,placedAgainst:runId}});
 }
 return records;
}
