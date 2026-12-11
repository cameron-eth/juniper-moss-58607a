import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANGES_SQL, GAMES_SQL, LEAGUES_BY_ID_SQL, LEAGUES_SQL, LEAGUE_GAMES_SQL, MARK_CHANGED_SQL, MARK_SQL,
  createNetworkCache, gameOrder, markLeagueChanged, mergeLeagues,
} from '../src/network-cache.js';

// A stand-in database: leagues, games, league_changes, and a clock. Returns fresh row objects, as a
// real database does, and counts each query.
function fakeDb() {
  const db = {
    time: 1000,
    leagues: new Map([['L1', {id: 'L1', season: 2025}], ['L2', {id: 'L2', season: 2025}]]),
    games: [
      {id: 'L1:1:1', league_id: 'L1', season: 2025, week: 1},
      {id: 'L2:1:1', league_id: 'L2', season: 2025, week: 1},
      {id: 'L1:2:1', league_id: 'L1', season: 2025, week: 2},
    ],
    changes: new Map(),
    calls: [],
  };
  const copy = (rows) => rows.map((r) => ({...r}));
  db.query = async (sql, args = []) => {
    db.calls.push(sql);
    if (sql === MARK_SQL) return {rows: [{mark: db.time - 15}]};
    if (sql === GAMES_SQL) return {rows: copy(db.games).sort(gameOrder)};
    if (sql === LEAGUES_SQL) return {rows: copy([...db.leagues.values()])};
    if (sql === CHANGES_SQL) return {rows: [...db.changes].filter(([, at]) => at > args[0]).map(([league_id, changed_at]) => ({league_id, changed_at}))};
    if (sql === LEAGUES_BY_ID_SQL) return {rows: copy([...db.leagues.values()].filter((l) => args[0].includes(l.id)))};
    if (sql === LEAGUE_GAMES_SQL) return {rows: copy(db.games.filter((g) => args[0].includes(g.league_id))).sort(gameOrder)};
    if (sql === MARK_CHANGED_SQL) { db.changes.set(args[0], db.time); return {rows: []}; }
    throw Error('unexpected ' + sql);
  };
  // What the importer does: replace a league's games and stamp it, in one step.
  db.reimport = (leagueId, games) => {
    db.games = db.games.filter((g) => g.league_id !== leagueId).concat(games);
    return markLeagueChanged(db, leagueId);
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
  db.calls = [];
  const second = await cache.read(db.query);
  assert.ok(!db.calls.includes(GAMES_SQL) && !db.calls.includes(LEAGUES_SQL), 'no full read');
  assert.ok(!db.calls.includes(LEAGUE_GAMES_SQL), 'nothing changed, no games read');
  assert.equal(second.games, first.games, 'the same array, not rebuilt');
});

test('a re-imported league has its games replaced, matching a full read', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  db.time = 2000;
  await db.reimport('L2', [
    {id: 'L2:1:1', league_id: 'L2', season: 2025, week: 1, corrected: true},
    {id: 'L2:2:1', league_id: 'L2', season: 2025, week: 2},
  ]);
  const cached = await cache.read(db.query);
  assert.deepEqual(cached.games, (await full(db)).games);
});

test('a league part-way through an import is refreshed, though not the caller\'s', async () => {
  // Devin, #15: each committed week stamps league_changes, before the import's synced_at moves.
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  db.time = 2000;
  await db.reimport('L2', db.games.filter((g) => g.league_id === 'L2').map((g) => ({...g, corrected: true})));
  const cached = await cache.read(db.query, ['L1']);
  assert.deepEqual(cached.games, (await full(db)).games);
});

test('the overlap catches an import committed just after the last read began', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query); // mark = 985
  db.time = 990; // a transaction stamped before the read finished, committed after it
  await db.reimport('L1', [...db.games.filter((g) => g.league_id === 'L1'), {id: 'L1:3:1', league_id: 'L1', season: 2025, week: 3}]);
  db.time = 1100;
  assert.ok(ids((await cache.read(db.query)).games).includes('L1:3:1'));
});

test("the caller's leagues are read only when new to the cache or stamped", async () => {
  // Devin, #15: own leagues come every lookup; merging them unchanged would rebuild every game.
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  db.time = 2000;
  db.calls = [];
  await cache.read(db.query, ['L1', 'L2']);
  assert.ok(!db.calls.includes(LEAGUE_GAMES_SQL), 'unchanged own leagues are not read');
  db.leagues.set('L3', {id: 'L3', season: 2025});
  db.games.push({id: 'L3:1:1', league_id: 'L3', season: 2025, week: 1});
  assert.ok(ids((await cache.read(db.query, ['L3'])).games).includes('L3:1:1'), 'a new own league is read');
});

test('a stamp already merged is not merged again within the overlap', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  await cache.read(db.query);
  db.time = 2000;
  await db.reimport('L2', db.games.filter((g) => g.league_id === 'L2'));
  await cache.read(db.query);
  db.time = 2005; // still inside 15 minutes of the stamp
  db.calls = [];
  await cache.read(db.query);
  assert.ok(!db.calls.includes(LEAGUE_GAMES_SQL));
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

test('seeding from the ranking run avoids a load', async () => {
  const db = fakeDb();
  const cache = createNetworkCache({enabled: () => true});
  const {games, leagues} = await full(db);
  cache.seed(games, leagues, 985);
  db.calls = [];
  await cache.read(db.query);
  assert.ok(!db.calls.includes(GAMES_SQL) && !db.calls.includes(LEAGUES_SQL));
});

test('reads never overlap', async () => {
  // Devin, #15: measured. Every query takes a tick; count queries in flight at once.
  const db = fakeDb();
  let inFlight = 0, most = 0;
  const slow = async (sql, args) => {
    inFlight++; most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    try { return await db.query(sql, args); } finally { inFlight--; }
  };
  const cache = createNetworkCache({enabled: () => true});
  await Promise.all([cache.read(slow), cache.read(slow, ['L1']), cache.read(slow), cache.read(slow, ['L2'])]);
  assert.equal(most, 1);
  assert.equal(db.calls.filter((c) => c === GAMES_SQL).length, 1, 'one load, then refreshes');
});

test('merging leaves the previous network untouched', () => {
  const network = {games: [{id: 'a:1:1', league_id: 'a', season: 1, week: 1}], leagues: new Map([['a', {id: 'a'}]]), stamps: new Map(), mark: 1};
  const next = mergeLeagues(network, [{id: 'a', v: 2}], [], 2, [{league_id: 'a', changed_at: 5}]);
  assert.equal(network.games.length, 1);
  assert.equal(next.games.length, 0);
  assert.equal(network.leagues.get('a').v, undefined);
  assert.equal(network.stamps.size, 0);
});

test('game order matches the database byte order, not a locale one', () => {
  // Byte order: '1' (0x31) before ':' (0x3a). en_US would ignore the separators and differ.
  const games = ['123:1:5', '1231:1:1', '123:10:2'].map((id) => ({id, season: 2025, week: 1}));
  assert.deepEqual(games.sort(gameOrder).map((g) => g.id), ['1231:1:1', '123:10:2', '123:1:5']);
  assert.match(GAMES_SQL, /COLLATE "C"/);
  assert.match(LEAGUE_GAMES_SQL, /COLLATE "C"/);
});

test('reload reads everything again through paged reads, preparing each row', async () => {
  const db = fakeDb();
  const paged = [];
  const query = (sql, args) => db.query(sql, args);
  query.each = async (sql, onRow) => { paged.push(sql); for (const row of (await db.query(sql)).rows) onRow(row); };
  const cache = createNetworkCache({enabled: () => true, game: (g) => { g.seen = true; }, league: (l) => { l.seen = true; }});
  const first = await cache.reload(query);
  assert.deepEqual(paged, [GAMES_SQL, LEAGUES_SQL]);
  assert.ok(first.games.every((g) => g.seen) && first.leagues.every((l) => l.seen));
  db.games.push({id: 'L2:3:1', league_id: 'L2', season: 2025, week: 3});
  db.calls = [];
  const second = await cache.reload(query); // no league_changes stamp: only a full read sees the new game
  assert.ok(db.calls.includes(GAMES_SQL) && !db.calls.includes(CHANGES_SQL));
  assert.ok(ids(second.games).includes('L2:3:1'));
  assert.equal((await cache.read(query)).games, second.games, 'later reads start from the reloaded network');
  db.time = 2000;
  await db.reimport('L1', db.games.filter((g) => g.league_id === 'L1'));
  assert.ok((await cache.read(query)).games.every((g) => g.seen), 'rows merged later are prepared too');
});
