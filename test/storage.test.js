import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {budgetBytes, importsPaused, pruneApiCache, storageGuard} from '../src/storage.js';

const MB = 1024 * 1024;

test('the guard applies only to a hosted database with an explicit sync budget', () => {
  assert.equal(budgetBytes({}), null);
  assert.equal(budgetBytes({CLOUD_SYNC_MAX_MB: '9216'}), null, 'a laptop PGlite is never limited');
  assert.equal(budgetBytes({DATABASE_URL: 'postgres://x'}), null);
  assert.equal(budgetBytes({DATABASE_URL: 'postgres://x', CLOUD_SYNC_MAX_MB: '9216'}), 9216 * MB);
  assert.equal(budgetBytes({DATABASE_URL: 'postgres://x', CLOUD_SYNC_MAX_MB: 'lots'}), null);
});

test('imports pause above 90% of the budget', () => {
  assert.equal(importsPaused(8000 * MB, 9216 * MB), false);
  assert.equal(importsPaused(8400 * MB, 9216 * MB), true);
  assert.equal(importsPaused(99999 * MB, null), false);
});

test('the guard measures the database at most every interval', async () => {
  let size = 1000 * MB, queries = 0, clock = 0;
  const db = {query: async () => { queries++; return {rows: [{bytes: String(size)}]}; }};
  const guard = storageGuard(db, {env: {DATABASE_URL: 'x', CLOUD_SYNC_MAX_MB: '1000'}, everyMs: 100, now: () => clock});
  const log = console.log; console.log = () => {};
  try {
    assert.equal(await guard.paused(), true);
    size = 100 * MB;
    clock = 50;
    assert.equal(await guard.paused(), true, 'still the earlier measurement');
    clock = 150;
    assert.equal(await guard.paused(), false, 're-measured after the interval');
    assert.equal(queries, 2);
  } finally { console.log = log; }
  const off = storageGuard(db, {env: {}});
  assert.equal(await off.paused(), false);
});

test('pruning deletes only long-expired responses, in batches, and keeps players/nfl', async () => {
  const db = new PGlite();
  await db.exec(`CREATE TABLE api_cache(path TEXT PRIMARY KEY, payload JSONB NOT NULL, expires_at TIMESTAMPTZ NOT NULL);
    INSERT INTO api_cache SELECT 'league/' || g || '/matchups/1', '[]', now() - interval '10 days' FROM generate_series(1, 7) g;
    INSERT INTO api_cache VALUES ('league/9/users', '[]', now() - interval '2 days'),
      ('league/8/rosters', '[]', now() + interval '1 day'),
      ('players/nfl', '{}', now() - interval '30 days');`);
  assert.equal(await pruneApiCache(db, 5), 5, 'one batch of 5');
  assert.equal(await pruneApiCache(db, 5), 2, 'the remaining 2');
  assert.equal(await pruneApiCache(db, 5), 0);
  const {rows} = await db.query('SELECT path FROM api_cache ORDER BY path');
  assert.deepEqual(rows.map((r) => r.path), ['league/8/rosters', 'league/9/users', 'players/nfl']);
  await db.close();
});
