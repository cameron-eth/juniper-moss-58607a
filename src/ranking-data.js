// What the ranking reads, and how (used inside the ranking thread, src/ranking-worker.js).
//
// - Only the columns the calculation uses. Roster and bracket JSON is cut down in SQL to the keys
//   that are read (src/career.js, src/career-metrics.js).
// - Whole tables come a page at a time through a cursor (pagedQuery), so no table is ever held as
//   one driver result, and the web process only ever holds one page.
// - Ids repeat millions of times across rows; each distinct id is kept as one string (intern).

export const PAGE_ROWS=20000;

// managers.* is spread into every published row (id, username, display_name, avatar, updated_at).
export const MANAGERS_SQL='SELECT * FROM managers WHERE id IN (SELECT a FROM games UNION SELECT b FROM games UNION SELECT manager_id FROM memberships WHERE manager_id IS NOT NULL)';
// The standings record is all that is read from a roster.
export const MEMBERSHIP_COLUMNS=`league_id,roster_id,manager_id,jsonb_build_object('settings',jsonb_build_object('wins',raw->'settings'->'wins','losses',raw->'settings'->'losses','ties',raw->'settings'->'ties')) raw`;
export const SCORE_COLUMNS='league_id,week,roster_id,manager_id,points,max_points';
// A bracket game's placement, winner and the two rosters; an empty or non-array bracket reads as null.
export const BRACKET_COLUMNS=`league_id,CASE WHEN jsonb_typeof(raw)='array' THEN (SELECT jsonb_agg(jsonb_build_object('p',e.g->'p','w',e.g->'w','t1',e.g->'t1','t2',e.g->'t2') ORDER BY e.o) FROM jsonb_array_elements(raw) WITH ORDINALITY AS e(g,o)) END raw`;
export const KNOWN_COLUMNS='league_id,manager_id';

const pool=new Map();
/** One shared string per distinct id. */
export function intern(value){
 if(typeof value!=='string')return value;
 const kept=pool.get(value);
 if(kept!==undefined)return kept;
 pool.set(value,value);
 return value;
}
export const internGame=g=>{g.league_id=intern(g.league_id);g.a=intern(g.a);g.b=intern(g.b);};
export const internLeague=l=>{l.id=intern(l.id);l.previous_id=intern(l.previous_id);};
const internManager=m=>{m.id=intern(m.id);};
const internLeagueRow=r=>{r.league_id=intern(r.league_id);};
const internMemberRow=r=>{r.league_id=intern(r.league_id);r.manager_id=intern(r.manager_id);};

/**
 * `query(sql,args)` with `each(sql,onRow)` added: reads a statement's rows PAGE_ROWS at a time
 * through a cursor. `query` must run inside one open transaction.
 */
export function pagedQuery(query,size=PAGE_ROWS){
 const run=(sql,args)=>query(sql,args);
 let tuned=false;
 run.each=async(sql,onRow)=>{
  // Plan for reading every row, as the plain statement did, not for the first few.
  if(!tuned){await query('SET LOCAL cursor_tuple_fraction=1');tuned=true;}
  await query(`DECLARE ranking_read NO SCROLL CURSOR FOR ${sql}`);
  for(;;){
   const {rows}=await query(`FETCH FORWARD ${size} FROM ranking_read`);
   for(const row of rows)onRow(row);
   if(rows.length<size)break;
  }
  await query('CLOSE ranking_read');
 };
 return run;
}

async function collect(query,sql,prepare){
 const rows=[];
 await query.each(sql,row=>{prepare(row);rows.push(row);});
 return rows;
}

/** Everything the full ranking reads. The game network is reloaded and kept in `cache`. */
export async function readNetwork(query,cache){
 const {games,leagues}=await cache.reload(query);
 return {games,leagues,
  managers:await collect(query,MANAGERS_SQL,internManager),
  memberships:await collect(query,`SELECT ${MEMBERSHIP_COLUMNS} FROM memberships`,internMemberRow),
  weeklyScores:await collect(query,`SELECT ${SCORE_COLUMNS} FROM weekly_scores`,internMemberRow),
  brackets:await collect(query,`SELECT ${BRACKET_COLUMNS} FROM brackets`,internLeagueRow),
  known:await collect(query,`SELECT ${KNOWN_COLUMNS} FROM league_users`,internMemberRow)};
}

/**
 * What one profile reads: the manager's own leagues fresh, the rest of the network from `cache`
 * (opponent ratings need every game).
 */
export async function readManager(query,cache,managerId){
 const own=(await query('SELECT league_id FROM memberships WHERE manager_id=$1 UNION SELECT league_id FROM league_users WHERE manager_id=$1',[managerId])).rows.map(r=>r.league_id);
 const network=await cache.read(query,own);
 const mine='(SELECT league_id FROM memberships WHERE manager_id=$1)';
 return {managerId,games:network.games,leagues:network.leagues,
  managers:(await query('SELECT * FROM managers WHERE id=$1',[managerId])).rows,
  memberships:(await query(`SELECT ${MEMBERSHIP_COLUMNS} FROM memberships WHERE manager_id=$1`,[managerId])).rows,
  weeklyScores:(await query(`SELECT ${SCORE_COLUMNS} FROM weekly_scores WHERE league_id IN ${mine}`,[managerId])).rows,
  brackets:(await query(`SELECT ${BRACKET_COLUMNS} FROM brackets WHERE league_id IN ${mine}`,[managerId])).rows,
  known:(await query(`SELECT ${KNOWN_COLUMNS} FROM league_users WHERE manager_id=$1`,[managerId])).rows};
}
