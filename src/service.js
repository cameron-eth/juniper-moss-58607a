import {database,rows} from './db.js';
import {backfillScores,purgeExpiredCache} from './score-backfill.js';
import {rankingRequest} from './ranking-thread.js';
import {backfillBrackets} from './bracket-backfill.js';
let computing=false;
export const rankingComputationActive=()=>computing;
// The full ranking. The web process only fills score gaps from cached responses; the ranking thread
// reads the history, calculates and publishes (src/ranking-worker.js), and returns a summary:
// {generatedAt, algorithmVersion, career, leagues, managers, predictions, rows, stages, memory}.
export async function compute() {
  if(computing) throw new Error('Rating calculation already running');
  computing=true;
  try {
    const db=await database();
    try{
      const filled=await backfillScores(db);
      if(filled.weeks)console.log(`Score backfill: ${filled.weeks} cached league-weeks read, ${filled.scored} scored, ${filled.ceilings} lineup ceilings filled, ${filled.unfillable} weeks marked unfillable`);
    }catch(error){console.error('Score backfill skipped:',error.message);}
    try{
      const purged=await purgeExpiredCache(db);
      if(purged)console.log(`API cache: ${purged} expired responses deleted`);
    }catch(error){console.error('API cache purge skipped:',error.message);}
    const summary=await rankingRequest({op:'compute'});
    console.log(`Ranking published: run ${summary.generatedAt} (${summary.algorithmVersion}), ${summary.career} career rows, ${summary.leagues} leagues; peak process memory ${summary.memory.peakRssMb} MB`);
    // After the publish, so it never delays it: the brackets count from the next ranking.
    try{
      const brackets=await backfillBrackets(db);
      if(brackets.leagues)console.log(`Bracket backfill: ${brackets.leagues} excluded leagues asked, ${brackets.stored} brackets stored`);
    }catch(error){console.error('Bracket backfill skipped:',error.message);}
    return summary;
  } finally {computing=false;}
}
export async function snapshot(){const meta=(await rows("SELECT value FROM app_state WHERE key='rankings'"))[0]?.value;if(!meta)return {managers:[],career:[],leagues:[],generatedAt:null};const career=(await rows('SELECT payload FROM ranking_rows WHERE run_id=$1',[meta.runId])).map(r=>r.payload);const leagues=(await rows('SELECT payload FROM league_ranking_rows WHERE run_id=$1',[meta.runId])).map(r=>r.payload);return {managers:career,career,leagues,generatedAt:meta.generatedAt};}

// A requested profile can be calculated without aggregating every other career.
// Opponent ratings still use the complete imported game network, which the ranking thread keeps.
const managerCalculations=new Map();
export function computeManager(managerId){
 if(managerCalculations.has(managerId))return managerCalculations.get(managerId);
 const task=rankingRequest({op:'profile',managerId});
 managerCalculations.set(managerId,task);
 task.finally(()=>managerCalculations.delete(managerId)).catch(()=>{});
 return task;
}
