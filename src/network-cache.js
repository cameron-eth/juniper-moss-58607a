// The imported game network (every game, and every league's settings) kept in memory between
// profile calculations. A profile's opponent ratings need the whole network, which reading from
// Supabase per lookup made costly: about 0.67 GB and 26 s each (owner, December 1, 2026).
//
// - The first read loads it all; the daily ranking run seeds it with what it already read.
// - Later reads ask league_changes which leagues changed since the last read (15 minutes of
//   overlap, so a slow import committed after a read is never missed), plus the caller's own
//   leagues, and re-read only those whose change stamp moved (or that are new to the cache).
// - The importer stamps league_changes in the same transaction as each week's games and with each
//   coverage change (markLeagueChanged), so a league part-way through an import is caught too.
// - A full reload every 6 hours bounds any drift. NETWORK_CACHE=0 reads everything every time.

// Byte order for ids (COLLATE "C"), as gameOrder sorts: a profile's figures depend on the order of
// games within a week in their last digits and in ties (summation order, equal league strengths),
// and Supabase's en_US collation would otherwise order ids differently from the cache's merge.
export const GAMES_SQL = 'SELECT * FROM games ORDER BY season,week,id COLLATE "C"';
export const LEAGUE_COLUMNS = `id,name,season,previous_id,cohort,eligible,exclusion,coverage,synced_at,jsonb_build_object('settings',raw->'settings','status',raw->'status','total_rosters',raw->'total_rosters') raw`;
export const LEAGUES_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues`;
export const MARK_SQL = "SELECT now() - interval '15 minutes' AS mark";
export const CHANGES_SQL = 'SELECT league_id, changed_at FROM league_changes WHERE changed_at > $1';
export const LEAGUES_BY_ID_SQL = `SELECT ${LEAGUE_COLUMNS} FROM leagues WHERE id = ANY($1::text[])`;
export const LEAGUE_GAMES_SQL = 'SELECT * FROM games WHERE league_id = ANY($1::text[]) ORDER BY season,week,id COLLATE "C"';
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

/** A cache over a query function `(sql, args) => {rows}`; see createNetworkCache().read. */
export function createNetworkCache({maxAgeMs = SIX_HOURS, now = () => Date.now(), enabled = () => process.env.NETWORK_CACHE !== '0'} = {}) {
  let network = null;
  let queue = Promise.resolve();

  const fromRows = (games, leagues, mark) =>
    ({games, leagues: new Map(leagues.map((l) => [l.id, l])), stamps: new Map(), mark, loadedAt: now()});

  async function load(query) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    return fromRows((await query(GAMES_SQL)).rows, (await query(LEAGUES_SQL)).rows, mark);
  }

  async function refresh(query, ownIds) {
    const mark = (await query(MARK_SQL)).rows[0].mark;
    const changes = (await query(CHANGES_SQL, [network.mark])).rows;
    // Only leagues whose stamp moved are re-read: a lookup's own leagues come every time, and
    // rebuilding all 1.6M games when nothing changed would waste seconds (Devin, #15).
    const ids = leaguesToRead(network, changes, ownIds);
    const leagues = ids.length ? (await query(LEAGUES_BY_ID_SQL, [ids])).rows : [];
    const games = ids.length ? (await query(LEAGUE_GAMES_SQL, [ids])).rows : [];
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

  /** Start from rows already read in one transaction with `mark` (the daily ranking run). */
  function seed(games, leagues, mark) {
    if (enabled()) network = fromRows(games, leagues, mark);
  }

  return {read, seed, reset: () => { network = null; }, loaded: () => network !== null};
}

export const networkCache = createNetworkCache();
