// The imported game network (every game, and every league's settings) kept in memory between
// profile calculations. A profile's opponent ratings need the whole network, which reading from
// Supabase per lookup made costly: about 0.67 GB and 26 s each (owner, December 1, 2026).
//
// - The first read loads it all; the daily ranking run seeds it with what it already read.
// - Later reads fetch only leagues synced since the last read (15 minutes of overlap, so a slow
//   import transaction committed after a read is never missed) and the leagues the caller names
//   (the profile's own, always fresh), and replace those leagues' games.
// - A full reload every 6 hours bounds any drift. NETWORK_CACHE=0 reads everything every time.
// Byte order for ids (COLLATE "C"), as gameOrder sorts: a profile's figures depend on the order of
// games within a week in their last digits and in ties (summation order, equal league strengths),
// and Supabase's en_US collation would otherwise order ids differently from the cache's merge.
export const GAMES_SQL = 'SELECT * FROM games ORDER BY season,week,id COLLATE "C"';
export const LEAGUE_COLUMNS = `id,name,season,previous_id,cohort,eligible,exclusion,coverage,synced_at,jsonb_build_object('settings',raw->'settings','status',raw->'status','total_rosters',raw->'total_rosters') raw`;
export const LEAGUES_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues`;
export const MARK_SQL = "SELECT now() - interval '15 minutes' AS mark";
export const CHANGED_LEAGUES_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues WHERE synced_at > $1 OR id = ANY($2::text[])`;
export const LEAGUE_GAMES_SQL = 'SELECT * FROM games WHERE league_id = ANY($1::text[]) ORDER BY season,week,id COLLATE "C"';
const SIX_HOURS = 6 * 60 * 60 * 1000;

/** The order GAMES_SQL returns: season, week, then id in byte order (COLLATE "C"). */
export function gameOrder(a, b) {
  return a.season - b.season || a.week - b.week || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The network with `leagues` replaced and their games swapped for `games`; the input is untouched. */
export function mergeLeagues(network, leagues, games, mark) {
  if (!leagues.length) return {...network, mark};
  const ids = new Set(leagues.map((l) => l.id));
  const byId = new Map(network.leagues);
  for (const league of leagues) byId.set(league.id, league);
  const merged = network.games.filter((g) => !ids.has(g.league_id)).concat(games).sort(gameOrder);
  return {...network, games: merged, leagues: byId, mark};
}

/** A cache over a query function `(sql, args) => {rows}`; see createNetworkCache().read. */
export function createNetworkCache({maxAgeMs = SIX_HOURS, now = () => Date.now(), enabled = () => process.env.NETWORK_CACHE !== '0'} = {}) {
  let network = null;
  let queue = Promise.resolve();

  async function load(query) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    const games = (await query(GAMES_SQL)).rows;
    const leagues = (await query(LEAGUES_SQL)).rows;
    return {games, leagues: new Map(leagues.map((l) => [l.id, l])), mark, loadedAt: now()};
  }

  async function refresh(query, leagueIds) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    const leagues = (await query(CHANGED_LEAGUES_SQL, [network.mark, leagueIds])).rows;
    const games = leagues.length ? (await query(LEAGUE_GAMES_SQL, [leagues.map((l) => l.id)])).rows : [];
    network = mergeLeagues(network, leagues, games, mark);
  }

  /**
   * The current network as {games, leagues} arrays. `leagueIds` are always refetched. Reads run
   * one at a time, so two lookups never load or merge at once.
   */
  function read(query, leagueIds = []) {
    const result = queue.then(async () => {
      if (!enabled()) {
        const fresh = await load(query);
        return {games: fresh.games, leagues: [...fresh.leagues.values()]};
      }
      if (!network || now() - network.loadedAt > maxAgeMs) network = await load(query);
      else await refresh(query, leagueIds.map(String));
      return {games: network.games, leagues: [...network.leagues.values()]};
    });
    queue = result.catch(() => {});
    return result;
  }

  /** Start from rows already read in one transaction with `mark` (the daily ranking run). */
  function seed(games, leagues, mark) {
    if (!enabled()) return;
    network = {games, leagues: new Map(leagues.map((l) => [l.id, l])), mark, loadedAt: now()};
  }

  return {read, seed, reset: () => { network = null; }, loaded: () => network !== null};
}

export const networkCache = createNetworkCache();
