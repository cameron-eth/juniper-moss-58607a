import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {columnType, keysetSql, loadOrder, parseArgs} from '../scripts/export-to-cloud.js';

test('tables load parents first', () => {
  const order = loadOrder(['memberships', 'managers', 'leagues', 'games'], [
    {child: 'memberships', parent: 'leagues'}, {child: 'memberships', parent: 'managers'},
    {child: 'games', parent: 'leagues'}, {child: 'games', parent: 'managers'},
  ]);
  assert.ok(order.indexOf('leagues') < order.indexOf('memberships'));
  assert.ok(order.indexOf('managers') < order.indexOf('games'));
  assert.throws(() => loadOrder(['a', 'b'], [{child: 'a', parent: 'b'}, {child: 'b', parent: 'a'}]), /cycle/);
});

test('a copy needs a source, and a size ceiling before it writes', () => {
  assert.throws(() => parseArgs([]), /--source/);
  assert.throws(() => parseArgs(['--source', 'x', '--apply']), /--max-db-gb/);
  const args = parseArgs(['--source', 'x', '--apply', '--max-db-gb', '7', '--skip', 'rating_runs']);
  assert.equal(args.maxDbGb, 7);
  assert.ok(args.skip.includes('api_cache') && args.skip.includes('rating_runs'));
});

test('auto-numbered columns keep their counters', () => {
  assert.equal(columnType({type: 'bigint', def: "nextval('t_id_seq'::regclass)"}), 'bigserial');
  assert.equal(columnType({type: 'integer', def: "nextval('t_id_seq'::regclass)"}), 'serial');
  assert.equal(columnType({type: 'text', def: "'x'::text"}), 'text');
});

test('keyset pages cover every row once, with numeric keys in numeric order', async () => {
  const db = new PGlite();
  await db.exec('CREATE TABLE m(league_id text, roster_id int, PRIMARY KEY(league_id, roster_id))');
  await db.exec("INSERT INTO m SELECT 'L' || (g / 12), g % 12 + 1 FROM generate_series(0, 59) g");
  const keys = [{name: 'league_id', type: 'text'}, {name: 'roster_id', type: 'integer'}];
  process.env.EXPORT_CHUNK_ROWS = '7';
  const seen = [];
  let cursor = null;
  for (;;) {
    const {rows} = await db.query(keysetSql('m', keys, cursor).replace(/LIMIT \d+/, 'LIMIT 7'), cursor ?? []);
    if (!rows.length) break;
    seen.push(...rows.map((r) => JSON.parse(r.j)));
    cursor = keys.map((k) => rows.at(-1)[k.name]);
  }
  assert.equal(seen.length, 60);
  assert.equal(new Set(seen.map((r) => `${r.league_id}:${r.roster_id}`)).size, 60);
  await db.close();
});

test('only the published ranking run is copied when asked', async () => {
  const {rowFilter, RUN_TABLES} = await import('../scripts/export-to-cloud.js');
  assert.deepEqual(RUN_TABLES, ['ranking_rows', 'league_ranking_rows']);
  assert.equal(rowFilter('ranking_rows', {currentRankingOnly: false}, 'r1'), null);
  assert.equal(rowFilter('games', {currentRankingOnly: true}, 'r1'), null);
  assert.equal(rowFilter('ranking_rows', {currentRankingOnly: true}, '2026-11-19T18:56:13.804Z'), "t.run_id = '2026-11-19T18:56:13.804Z'");
  assert.throws(() => rowFilter('ranking_rows', {currentRankingOnly: true}, null), /no published ranking run/);
  assert.throws(() => rowFilter('ranking_rows', {currentRankingOnly: true}, "x' OR '1'='1"), /Unexpected/);
  const sql = keysetSql('ranking_rows', [{name: 'run_id', type: 'text'}], ['a'], "t.run_id = 'r1'");
  assert.match(sql, /WHERE \(t\."run_id"\) > \(\$1::text\) AND t\.run_id = 'r1'/);
});
