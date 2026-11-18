import {historyAdjustedWinning,scaleScore,ALGORITHM_VERSION} from './score-scale.js';
export function reweightHistory(row){
 if(!['career-v7',ALGORITHM_VERSION].includes(row.scoreVersion))throw Error('Full recompute required for this score version');
 const history=historyAdjustedWinning(row.wins,row.losses,row.ties||0);
 const breakdown=row.breakdown.map(b=>b.key==='winning'?{...b,value:history.winningScorePct,contribution:history.winningScorePct===null?null:history.winningScorePct*(b.effectiveWeight??b.weight)/100}:b);
 const rawIndex=breakdown.every(b=>b.value!==null)?breakdown.reduce((sum,b)=>sum+b.contribution,0):null;
 const uncappedScore=scaleScore(rawIndex,{historyComplete:false});
 const score=uncappedScore===null?null:row.rankEligible?uncappedScore:Math.min(30,uncappedScore);
 return {...row,...history,breakdown,rawIndex,uncappedScore,score,scoreCapped:score!==null&&score<uncappedScore,scoreVersion:row.scoreVersion,
 reason:row.provisional&&row.rankEligible?'Limited evidence; the winning component is discounted for short history':row.reason};
}
export async function reweightSnapshot(db){
 return db.transaction(async tx=>{
  const meta=(await tx.query("SELECT value FROM app_state WHERE key='rankings' FOR UPDATE")).rows[0]?.value;
  if(!meta?.runId)throw Error('No ranking snapshot');
  const rows=(await tx.query('SELECT payload FROM ranking_rows WHERE run_id=$1',[meta.runId])).rows.map(r=>reweightHistory(r.payload));
  for(const cohort of ['redraft','dynasty']){
   const eligible=rows.filter(r=>r.cohort===cohort&&r.rankEligible&&r.score!==null).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
   let rank=0;eligible.forEach((r,i)=>{if(!i||r.score!==eligible[i-1].score)rank=i+1;r.rank=rank;r.percentile=eligible.length>1?Math.round(100*(eligible.length-rank)/(eligible.length-1)):null;});
  }
  for(const row of rows)if(!row.rankEligible||row.score===null){row.rank=null;row.percentile=null;}
  for(let i=0;i<rows.length;i+=500){
   await tx.query(`UPDATE ranking_rows r SET score=x.score,rank=x.rank,ranked=x.rank IS NOT NULL,payload=x.payload
    FROM (SELECT j->>'id' id,j->>'cohort' cohort,(j->>'score')::double precision score,(j->>'rank')::int rank,j payload FROM jsonb_array_elements($2::jsonb) j) x
    WHERE r.run_id=$1 AND r.manager_id=x.id AND r.cohort=x.cohort`,[meta.runId,JSON.stringify(rows.slice(i,i+500))]);
  }
  // Keep import freshness intact: only the scoring rule changed.
  await tx.query("UPDATE app_state SET value=value||$1::jsonb WHERE key='rankings'",[JSON.stringify({algorithmVersion:rows[0]?.scoreVersion||meta.algorithmVersion,scoreUpdatedAt:new Date().toISOString()})]);
  return {updated:rows.length};
 });
}
