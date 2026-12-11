// The imported game network (every game, and every league's settings) kept in memory between
// profile calculations. A profile's opponent ratings need the whole network, which reading from
// Supabase per lookup made costly: about 0.67 GB and 26 s each (owner, December 1, 2026).
//
// - The first read loads it all; the daily ranking run reloads it in full (reload) and keeps it.
// - It lives in the ranking thread (src/ranking-worker.js), which reads it from the database a page
//   at a time: it is never held by the web process or copied between threads.
// - Later reads ask league_changes which leagues changed since the last read (15 minutes of
//   overlap, so a slow import committed after a read is never missed), plus the caller's own
//   leagues, and re-read only those whose change stamp moved (or that are new to the cache).
// - The importer stamps league_changes in the same transaction as each week's games and with each
//   coverage change (markLeagueChanged), so a league part-way through an import is caught too.
// - A full reload every 6 hours bounds any drift. NETWORK_CACHE=0 reads everything every time.

// Byte order for ids (COLLATE "C"), as gameOrder sorts: a profile's figures depend on the order of
// games within a week in their last digits and in ties (summation order, equal league strengths),
// and Supabase's en_US collation would otherwise order ids differently from the cache's merge.
// games.cohort is not read: the ranking derives each game's group from its league's type and writes
// it to `cohort` on these rows (src/ranking-calc.js); the empty column reserves the field.
export const GAME_COLUMNS = 'id,league_id,season,week,a,b,points_a,points_b,phase,NULL::text AS cohort';
export const GAMES_SQL = `SELECT ${GAME_COLUMNS} FROM games ORDER BY season,week,id COLLATE "C"`;
// Of a league's settings the ranking reads four (src/career.js, src/career-metrics.js).
export const LEAGUE_COLUMNS = `id,name,season,previous_id,cohort,eligible,exclusion,coverage,synced_at,jsonb_build_object('settings',jsonb_strip_nulls(jsonb_build_object('type',raw->'settings'->'type','playoff_week_start',raw->'settings'->'playoff_week_start','playoff_teams',raw->'settings'->'playoff_teams','league_average_match',raw->'settings'->'league_average_match')),'status',raw->'status','total_rosters',raw->'total_rosters') raw`;
export const LEAGUES_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues`;
export const MARK_SQL = "SELECT now() - interval '15 minutes' AS mark";
export const CHANGES_SQL = 'SELECT league_id, changed_at FROM league_changes WHERE changed_at > $1';
export const LEAGUES_BY_ID_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues WHERE id = ANY($1::text[])`;
export const LEAGUE_GAMES_SQL = `SELECT ${GAME_COLUMNS} FROM games WHERE league_id = ANY($1::text[]) ORDER BY season,week,id COLLATE "C"`;
export const MARK_CHANGED_SQL = 'INSERT INTO league_changes VALUES($1, now()) ON CONFLICT(league_id) DO UPDATE SET changed_at = excluded.changed_at';
const SIX_HOURS = 6 * 60 * 60 * 1000;

/** Record that a league's games or coverage changed, in the caller's transaction (`db` or `tx`). */
export function markLeagueChanged(db, leagueId) {
  return db.query(MARK_CHANGED_SQL, [String(leagueId)]);
}

/** The order GAMES_SQL returns: season, week, then id in byte order (COLLATE "C"). */
export function gameOrder(a, b) {
  return a.season - b.season || a.week - b.week || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const stampOf = (value) => (value?.valueOf ? value.valueOf() : value);

/**
 * Which leagues to re-read: those whose league_changes stamp differs from the one last merged,
 * and the caller's own leagues that the cache doesn't hold yet.
 */
export function leaguesToRead(network, changes, ownIds) {
  const ids = new Set();
  for (const {league_id: id, changed_at: at} of changes) if (network.stamps.get(id) !== stampOf(at)) ids.add(id);
  for (const id of ownIds) if (!network.leagues.has(id)) ids.add(id);
  return [...ids];
}

/** The network with `leagues` replaced and their games swapped for `games`; the input is untouched. */
export function mergeLeagues(network, leagues, games, mark, changes = []) {
  const stamps = new Map(network.stamps);
  for (const {league_id: id, changed_at: at} of changes) stamps.set(id, stampOf(at));
  if (!leagues.length) return {...network, stamps, mark};
  const ids = new Set(leagues.map((l) => l.id));
  const byId = new Map(network.leagues);
  for (const league of leagues) byId.set(league.id, league);
  const merged = network.games.filter((g) => !ids.has(g.league_id)).concat(games).sort(gameOrder);
  return {...network, games: merged, leagues: byId, stamps, mark};
}

/**
 * A cache over a query function `(sql, args) => {rows}`; see createNetworkCache().read. When the
 * query function has `each(sql, onRow)` (a paged read, src/ranking-data.js), full loads use it, so
 * a whole table is never held as one result. `game` and `league` prepare each row as it is read
 * (in place), for example to share one string per id.
 */
export function createNetworkCache({maxAgeMs = SIX_HOURS, now = () => Date.now(), enabled = () => process.env.NETWORK_CACHE !== '0', game = null, league = null} = {}) {
  let network = null;
  let queue = Promise.resolve();

  async function all(query, sql, prepare) {
    if (!query.each) {
      const {rows} = await query(sql);
      if (prepare) for (const row of rows) prepare(row);
      return rows;
    }
    const rows = [];
    await query.each(sql, (row) => { if (prepare) prepare(row); rows.push(row); });
    return rows;
  }
  const prepared = (rows, prepare) => { if (prepare) for (const row of rows) prepare(row); return rows; };

  const fromRows = (games, leagues, mark) =>
    ({games, leagues: new Map(leagues.map((l) => [l.id, l])), stamps: new Map(), mark, loadedAt: now()});

  async function load(query) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    return fromRows(await all(query, GAMES_SQL, game), await all(query, LEAGUES_SQL, league), mark);
  }

  async function refresh(query, ownIds) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    const changes = (await query(CHANGES_SQL, [network.mark])).rows;
    // Only leagues whose stamp moved are re-read: a lookup's own leagues come every time, and
    // rebuilding all 1.6M games when nothing changed would waste seconds (Devin, #15).
    const ids = leaguesToRead(network, changes, ownIds);
    const leagues = ids.length ? prepared((await query(LEAGUES_BY_ID_SQL, [ids])).rows, league) : [];
    const games = ids.length ? prepared((await query(LEAGUE_GAMES_SQL, [ids])).rows, game) : [];
    network = mergeLeagues(network, leagues, games, mark, changes);
  }

  /**
   * The current network as {games, leagues} arrays. `ownIds` (the profile's leagues) are read if
   * the cache lacks them. Reads run one at a time, so two lookups never load or merge at once.
   */
  function read(query, ownIds = []) {
    const result = queue.then(async () => {
      if (!enabled()) {
        const fresh = await load(query);
        return {games: fresh.games, leagues: [...fresh.leagues.values()]};
      }
      if (!network || now() - network.loadedAt > maxAgeMs) network = await load(query);
      else await refresh(query, ownIds.map(String));
      return {games: network.games, leagues: [...network.leagues.values()]};
    });
    queue = result.catch(() => {});
    return result;
  }

  /**
   * Read the whole network again and keep it (the daily ranking run, which must not depend on what
   * an earlier read merged). The previous copy is dropped first, so two are never held at once.
   */
  function reload(query) {
    const result = queue.then(async () => {
      network = null;
      const fresh = await load(query);
      if (enabled()) network = fresh;
      return {games: fresh.games, leagues: [...fresh.leagues.values()]};
    });
    queue = result.catch(() => {});
    return result;
  }

  /** Start from rows already read in one transaction with `mark`. */
  function seed(games, leagues, mark) {
    if (enabled()) network = fromRows(games, leagues, mark);
  }

  return {read, reload, seed, reset: () => { network = null; }, loaded: () => network !== null};
}
