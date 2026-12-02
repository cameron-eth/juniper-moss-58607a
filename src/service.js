import {Worker} from 'node:worker_threads';
import {storeWeeklyScores} from './all-play.js';
import {publishRankings} from './ranking-store.js';
import {database,rows} from './db.js';
import {careerRankings} from './career.js';
import {rate} from './rating.js';
import {maximumLineupPoints} from './maxpf.js';
import {GAMES_SQL,LEAGUES_SQL,MARK_SQL,networkCache} from './network-cache.js';
let computing=false;
export const rankingComputationActive=()=>computing;
export async function compute() {
  if(computing) throw new Error('Rating calculation already running');
  computing=true;
  try {
    const db=await database();
    // Recover full league-week scores from already cached responses without API calls.
    const cached=await rows(`SELECT w.league_id,w.week,c.payload FROM week_sync w
      JOIN api_cache c ON c.path='league/'||w.league_id||'/matchups/'||w.week
      WHERE NOT EXISTS(SELECT 1 FROM weekly_scores s WHERE s.league_id=w.league_id AND s.week=w.week)`);
    for(const week of cached){
      if(!Array.isArray(week.payload))continue;
      const owners=new Map((await rows('SELECT roster_id,manager_id FROM memberships WHERE league_id=$1',[week.league_id])).map(m=>[m.roster_id,m.manager_id]));
      await storeWeeklyScores(db,week.league_id,week.week,week.payload,owners);
    }
    // Backfill lineup ceilings from cached player metadata without making upstream calls.
    const playerMetadata=(await rows("SELECT payload FROM api_cache WHERE path='players/nfl'"))[0]?.payload;
    if(playerMetadata){
      const missing=await rows(`SELECT w.league_id,w.week,w.roster_id,c.payload,l.raw->'roster_positions' slots
        FROM weekly_scores w JOIN leagues l ON l.id=w.league_id
        JOIN api_cache c ON c.path='league/'||w.league_id||'/matchups/'||w.week
        WHERE w.max_points IS NULL`);
      for(const row of missing){
        const entry=row.payload?.find?.(item=>item.roster_id===row.roster_id);
        const maximum=maximumLineupPoints(entry,row.slots||[],playerMetadata);
        if(maximum!==null)await db.query('UPDATE weekly_scores SET max_points=$4 WHERE league_id=$1 AND week=$2 AND roster_id=$3 AND max_points IS NULL',[row.league_id,row.week,row.roster_id,maximum]);
      }
    }
    const data=await db.transaction(async tx=>({
      mark:(await tx.query(MARK_SQL)).rows[0].mark,
      games:(await tx.query(GAMES_SQL)).rows,
      managers:(await tx.query('SELECT * FROM managers WHERE id IN (SELECT a FROM games UNION SELECT b FROM games UNION SELECT manager_id FROM memberships WHERE manager_id IS NOT NULL)')).rows,
      leagues:(await tx.query(LEAGUES_SQL)).rows,
      memberships:(await tx.query(`SELECT league_id,roster_id,manager_id,jsonb_build_object('settings',raw->'settings') raw FROM memberships`)).rows,
      weeklyScores:(await tx.query('SELECT * FROM weekly_scores')).rows,
      brackets:(await tx.query('SELECT * FROM brackets')).rows,
      known:(await tx.query('SELECT * FROM league_users')).rows
    }));
    const result=await new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./ranking-worker.js',import.meta.url),{workerData:data});
      worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',code=>{if(code!==0)reject(new Error(`Ranking worker exited with code ${code}`));});
    });
    await db.transaction(async tx=>{
      await publishRankings(tx,result);
    });
    // The profile calculations that follow reuse this read of the network (src/network-cache.js).
    networkCache.seed(data.games,data.leagues,data.mark);
    return result;
  } finally {computing=false;}
}
export async function snapshot(){const meta=(await rows("SELECT value FROM app_state WHERE key='rankings'"))[0]?.value;if(!meta)return {managers:[],career:[],leagues:[],generatedAt:null};const career=(await rows('SELECT payload FROM ranking_rows WHERE run_id=$1',[meta.runId])).map(r=>r.payload);const leagues=(await rows('SELECT payload FROM league_ranking_rows WHERE run_id=$1',[meta.runId])).map(r=>r.payload);return {managers:career,career,leagues,generatedAt:meta.generatedAt};}

// A requested profile can be calculated without aggregating every other career.
// Opponent ratings still use the complete imported game network.
const managerCalculations=new Map();
export function computeManager(managerId){
 if(managerCalculations.has(managerId))return managerCalculations.get(managerId);
 const task=(async()=>{
  const db=await database();
  const data=await db.transaction(async tx=>{
   // The profile's own leagues are always read fresh; the rest of the network comes from memory.
   const own=(await tx.query('SELECT league_id FROM memberships WHERE manager_id=$1 UNION SELECT league_id FROM league_users WHERE manager_id=$1',[managerId])).rows.map(r=>r.league_id);
   const network=await networkCache.read((sql,args)=>tx.query(sql,args),own);
   return {
   managerId,
   games:network.games,
   managers:(await tx.query('SELECT * FROM managers WHERE id=$1',[managerId])).rows,
   leagues:network.leagues,
   memberships:(await tx.query(`SELECT league_id,roster_id,manager_id,jsonb_build_object('settings',raw->'settings') raw FROM memberships WHERE manager_id=$1`,[managerId])).rows,
   weeklyScores:(await tx.query('SELECT * FROM weekly_scores WHERE league_id IN (SELECT league_id FROM memberships WHERE manager_id=$1)',[managerId])).rows,
   brackets:(await tx.query('SELECT * FROM brackets WHERE league_id IN (SELECT league_id FROM memberships WHERE manager_id=$1)',[managerId])).rows,
   known:(await tx.query('SELECT * FROM league_users WHERE manager_id=$1',[managerId])).rows
  };
  });
  return await new Promise((resolve,reject)=>{
   const worker=new Worker(new URL('./ranking-worker.js',import.meta.url),{workerData:data});
   worker.once('message',resolve);worker.once('error',reject);
   worker.once('exit',code=>{if(code!==0)reject(Error('Profile calculation failed: '+code));});
  });
 })();
 managerCalculations.set(managerId,task);
 task.finally(()=>managerCalculations.delete(managerId)).catch(()=>{});
 return task;
}
