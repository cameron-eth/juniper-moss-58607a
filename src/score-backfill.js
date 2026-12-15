// Fills score gaps from matchup responses that are already cached (no Sleeper calls), before each
// full ranking:
// - league-weeks that were imported (week_sync) but have no weekly_scores rows get their scores;
// - weekly_scores rows without a lineup ceiling (max_points) get one where it can be worked out.
//
// It starts from the cached responses (about 20,000 rows), not from the history: the old queries
// probed all 680,000 imported weeks and read each response once per roster (about 98 MB for 21,000
// rows, on every start). Each league-week's response is now read once, a few hundred weeks at a
// time.
//
// A week whose ceilings cannot be worked out (custom scoring, missing player points) is recorded
// in ceiling_backfill_skips and not tried again. The importer computes ceilings itself whenever it
// stores a week (src/ingest.js), so a later re-import still fills them if the data allows.
import {storeWeeklyScores} from './all-play.js';
import {maximumLineupPoints} from './maxpf.js';

const MATCHUPS=/^league\/([^/]+)\/matchups\/(\d{1,3})$/;
// Only each player's positions are read from the player list (src/maxpf.js).
const PLAYERS_SQL=`SELECT (SELECT jsonb_object_agg(p.key,jsonb_build_object('position',p.value->'position','fantasy_positions',p.value->'fantasy_positions'))
  FROM jsonb_each(c.payload) p WHERE jsonb_typeof(p.value)='object') AS players
 FROM api_cache c WHERE c.path='players/nfl' AND jsonb_typeof(c.payload)='object'`;

export async function backfillScores(db,{batch=200}={}){
 const done={weeks:0,scored:0,ceilings:0,unfillable:0};
 const cached=(await db.query("SELECT path FROM api_cache WHERE path LIKE 'league/%/matchups/%'")).rows
  .map(r=>MATCHUPS.exec(r.path)).filter(Boolean).map(m=>({league_id:m[1],week:Number(m[2])}));
 if(!cached.length)return done;
 const todo=(await db.query(`SELECT x.league_id,x.week,
   EXISTS(SELECT 1 FROM week_sync w WHERE w.league_id=x.league_id AND w.week=x.week)
    AND NOT EXISTS(SELECT 1 FROM weekly_scores s WHERE s.league_id=x.league_id AND s.week=x.week) AS unscored,
   EXISTS(SELECT 1 FROM weekly_scores s WHERE s.league_id=x.league_id AND s.week=x.week AND s.max_points IS NULL)
    AND NOT EXISTS(SELECT 1 FROM ceiling_backfill_skips k WHERE k.league_id=x.league_id AND k.week=x.week) AS needs_ceiling
  FROM jsonb_to_recordset($1::jsonb) AS x(league_id text,week int)`,[JSON.stringify(cached)])).rows.filter(w=>w.unscored||w.needs_ceiling);
 if(!todo.length)return done;
 const players=todo.some(w=>w.needs_ceiling)?(await db.query(PLAYERS_SQL)).rows[0]?.players||null:null;
 for(let i=0;i<todo.length;i+=batch){
  const part=todo.slice(i,i+batch).filter(w=>w.unscored||players);
  if(!part.length)continue;
  const weeks=(await db.query(`SELECT x.league_id,x.week,c.payload,l.raw->'roster_positions' AS slots,
    (SELECT coalesce(jsonb_agg(s.roster_id),'[]'::jsonb) FROM weekly_scores s WHERE s.league_id=x.league_id AND s.week=x.week AND s.max_points IS NULL) AS rosters
   FROM jsonb_to_recordset($1::jsonb) AS x(league_id text,week int)
   JOIN api_cache c ON c.path='league/'||x.league_id||'/matchups/'||x.week
   JOIN leagues l ON l.id=x.league_id`,[JSON.stringify(part)])).rows;
  const wanted=new Map(part.map(w=>[w.league_id+':'+w.week,w]));
  const ceilings=[],unfillable=[];
  for(const week of weeks){
   done.weeks++;
   const slots=week.slots||[];
   if(wanted.get(week.league_id+':'+week.week).unscored){
    if(!Array.isArray(week.payload))continue;
    const owners=new Map((await db.query('SELECT roster_id,manager_id FROM memberships WHERE league_id=$1',[week.league_id])).rows.map(m=>[m.roster_id,m.manager_id]));
    await storeWeeklyScores(db,week.league_id,week.week,week.payload,owners,players?{slots,players}:{});
    done.scored++;
    continue;
   }
   let missing=false;
   for(const roster of week.rosters){
    const entry=week.payload?.find?.(item=>item.roster_id===roster);
    const maximum=maximumLineupPoints(entry,slots,players);
    if(maximum===null)missing=true;
    else ceilings.push({league_id:week.league_id,week:week.week,roster_id:roster,max_points:maximum});
   }
   if(missing)unfillable.push({league_id:week.league_id,week:week.week});
  }
  if(ceilings.length)await db.query(`UPDATE weekly_scores w SET max_points=x.max_points
   FROM jsonb_to_recordset($1::jsonb) AS x(league_id text,week int,roster_id int,max_points double precision)
   WHERE w.league_id=x.league_id AND w.week=x.week AND w.roster_id=x.roster_id AND w.max_points IS NULL`,[JSON.stringify(ceilings)]);
  if(unfillable.length)await db.query(`INSERT INTO ceiling_backfill_skips(league_id,week)
   SELECT league_id,week FROM jsonb_to_recordset($1::jsonb) AS x(league_id text,week int) ON CONFLICT DO NOTHING`,[JSON.stringify(unfillable)]);
  done.ceilings+=ceilings.length;done.unfillable+=unfillable.length;
 }
 return done;
}

// Sleeper responses are cached for a day (src/sleeper.js) and were never deleted, so the cache grew
// by about 190 MB a day. Once a day after the backfill, responses more than a day past expiry are
// deleted, a few thousand at a time. Kept: the player list (the backfill's positions) and any
// matchup response for a week the backfill still needs (imported but unscored, or missing a lineup
// ceiling that has not been recorded as unfillable).
export async function purgeExpiredCache(db,{batch=5000,grace='1 day'}={}){
 let deleted=0;
 for(;;){
  const {rows:[{n}]}=await db.query(`WITH gone AS (DELETE FROM api_cache WHERE path IN (
    SELECT c.path FROM api_cache c WHERE c.expires_at<now()-$2::interval AND c.path<>'players/nfl'
     AND NOT (c.path LIKE 'league/%/matchups/%' AND EXISTS(
      SELECT 1 FROM (SELECT split_part(c.path,'/',2) league_id,
        CASE WHEN split_part(c.path,'/',4)~'^[0-9]{1,3}$' THEN split_part(c.path,'/',4)::int END week) x
      WHERE (EXISTS(SELECT 1 FROM week_sync w WHERE w.league_id=x.league_id AND w.week=x.week)
         AND NOT EXISTS(SELECT 1 FROM weekly_scores s WHERE s.league_id=x.league_id AND s.week=x.week))
       OR (EXISTS(SELECT 1 FROM weekly_scores s WHERE s.league_id=x.league_id AND s.week=x.week AND s.max_points IS NULL)
         AND NOT EXISTS(SELECT 1 FROM ceiling_backfill_skips k WHERE k.league_id=x.league_id AND k.week=x.week))))
    LIMIT $1) RETURNING 1) SELECT count(*)::int n FROM gone`,[batch,grace]);
  deleted+=n;
  if(n<batch)return deleted;
 }
}
