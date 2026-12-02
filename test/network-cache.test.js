import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANGED_LEAGUES_SQL, GAMES_SQL, LEAGUES_SQL, LEAGUE_GAMES_SQL, MARK_SQL,
  createNetworkCache, gameOrder, mergeLeagues,
} from '../src/network-cache.js';

// A stand-in database: leagues with synced_at, games, and a clock for marks. Counts each query.
function fakeDb() {
  const db = {
    time: 1000,
    leagues: new Map([
      ['L1', {id: 'L1', season: 2025, synced_at: 900}],
      ['L2', {id: 'L2', season: 2025, synced_at: 900}],
    ]),
    games: [
      {id: 'L1:1:1', league_id: 'L1', season: 2025, week: 1},
      {id: 'L2:1:1', league_id: 'L2', season: 2025, week: 1},
      {id: 'L1:2:1', league_id: 'L1', season: 2025, week: 2},
    ],
    calls: [],
  };
  db.query = async (sql, args = []) => {
    db.calls.push(sql);
    if (sql === MARK_SQL) return {rows: [{mark: db.time - 15}]};
    if (sql === GAMES_SQL) return {rows: [...db.games].sort(gameOrder)};
    if (sql === LEAGUES_SQL) return {rows: [...db.leagues.values()]};
    if (sql === CHANGED_LEAGUES_SQL)
      return {rows: [...db.leagues.values()].filter((l) => l.synced_at > args[0] || args[1].includes(l.id))};
    if (sql === LEAGUE_GAMES_SQL) return {rows: db.games.filter((g) => args[0].includes(g.league_id)).sort(gameOrder)};
    throw Error('unexpected ' + sql);
  };
  return db;
}
const full = async (db) => ({games: (await db.query(GAMES_SQL)).rows, leagues: (await db.query(LEAGUES_SQL)).rows});
const ids = (rows) => rows.map((r) => r.id);

test('the network loads once, then later reads fetch only what changed', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  const first = await cache.read(db.query);
  assert.deepEqual(ids(first.games), ['L1:1:1', 'L2:1:1', 'L1:2:1']);
  assert.ok(db.calls.includes(GAMES_SQL));

  db.calls = [];
  const second = await cache.read(db.query);
  assert.ok(!db.calls.includes(GAMES_SQL) && !db.calls.includes(LEAGUES_SQL), 'no full read');
  assert.ok(!db.calls.includes(LEAGUE_GAMES_SQL), 'nothing changed, no games read');
  assert.deepEqual(ids(second.games), ids(first.games));
});

test('a league synced since the last read has its games replaced, matching a full read', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  // L2 re-imported: week 1 corrected, week 2 added; L1 untouched.
  db.time = 2000;
  db.games = db.games.filter((g) => g.league_id !== 'L2').concat(
    {id: 'L2:1:1', league_id: 'L2', season: 2025, week: 1, corrected: true},
    {id: 'L2:2:1', league_id: 'L2', season: 2025, week: 2},
  );
  db.leagues.get('L2').synced_at = 1990;
  db.calls = [];
  const cached = await cache.read(db.query);
  assert.deepEqual(db.calls.filter((c) => c === LEAGUE_GAMES_SQL).length, 1);
  const fresh = await full(db);
  assert.deepEqual(cached.games, fresh.games);
  assert.deepEqual(cached.games.find((g) => g.id === 'L2:1:1').corrected, true);
});

test('the overlap catches an import committed just after the last read began', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query); // mark = 985
  // A transaction that started at 990 (before the read finished) commits a new week afterwards.
  db.games.push({id: 'L1:3:1', league_id: 'L1', season: 2025, week: 3});
  db.leagues.get('L1').synced_at = 990;
  db.time = 1100;
  const cached = await cache.read(db.query);
  assert.ok(ids(cached.games).includes('L1:3:1'));
});

test("the caller's own leagues are always read fresh", async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  // Changed without its synced_at moving (an import that failed partway).
  db.games.push({id: 'L1:3:1', league_id: 'L1', season: 2025, week: 3});
  assert.ok(!ids((await cache.read(db.query)).games).includes('L1:3:1'));
  assert.ok(ids((await cache.read(db.query, ['L1'])).games).includes('L1:3:1'));
});

test('a stale cache reloads in full, and the switch turns caching off', async () => {
  let clock = 0;
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true, maxAgeMs: 100, now: () => clock});
  await cache.read(db.query);
  clock = 101;
  db.calls = [];
  await cache.read(db.query);
  assert.ok(db.calls.includes(GAMES_SQL), 'reloaded after maxAge');

  const off = createNetworkCache({enabled: () => false});
  db.calls = [];
  await off.read(db.query);
  await off.read(db.query);
  assert.equal(db.calls.filter((c) => c === GAMES_SQL).length, 2, 'every read is full when off');
  assert.equal(off.loaded(), false);
});

test('seeding from the ranking run avoids a load; reads never overlap', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  const {games, leagues} = await full(db);
  cache.seed(games, leagues, 985);
  db.calls = [];
  await Promise.all([cache.read(db.query), cache.read(db.query), cache.read(db.query)]);
  assert.ok(!db.calls.includes(GAMES_SQL));
  assert.equal(db.calls.filter((c) => c === MARK_SQL).length, 3);
});

test('merging leaves the previous network untouched', () => {
  const network = {games: [{id: 'a:1:1', league_id: 'a', season: 1, week: 1}], leagues: new Map([['a', {id: 'a'}]]), mark: 1};
  const next = mergeLeagues(network, [{id: 'a', v: 2}], [], 2);
  assert.equal(network.games.length, 1);
  assert.equal(next.games.length, 0);
  assert.equal(network.leagues.get('a').v, undefined);
});

test('game order matches the database byte order, not a locale one', () => {
  // Byte order: '1' (0x31) before ':' (0x3a). en_US would ignore the separators and differ.
  const games = ['123:1:5', '1231:1:1', '123:10:2'].map((id) => ({id, season: 2025, week: 1}));
  assert.deepEqual(games.sort(gameOrder).map((g) => g.id), ['1231:1:1', '123:10:2', '123:1:5']);
  assert.match(GAMES_SQL, /COLLATE "C"/);
  assert.match(LEAGUE_GAMES_SQL, /COLLATE "C"/);
});
