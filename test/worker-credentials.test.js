import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readEnv, scramVerifier, workerUrl} from '../scripts/worker-credentials.js';

test('the password goes to Postgres only as a SCRAM verifier', () => {
  // RFC 7677's test vector: password "pencil", salt W22ZaJ0SNY7soEsUEjb6gQ==, 4096 iterations.
  const v = scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'), 4096);
  assert.equal(v, 'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=');
  assert.ok(!v.includes('pencil'));
});

test('the worker logs in through the pooler as its own user', () => {
  const pooled = workerUrl('postgres://postgres.abcref:admin@aws-0-us-west-1.pooler.supabase.com:5432/postgres', 'p4ss');
  assert.equal(pooled, 'postgres://sleeper_worker.abcref:p4ss@aws-0-us-west-1.pooler.supabase.com:5432/postgres');
  assert.equal(new URL(workerUrl('postgres://postgres:x@db.abcref.supabase.co:5432/postgres', 'p')).username, 'sleeper_worker');
});

test('env files are read with or without quotes and export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-'));
  writeFileSync(join(dir, 'a.env'), 'export SUPABASE_SESSION_URL="postgres://a"\nSYNC_DATABASE_URL=postgres://b\n# comment\n');
  assert.deepEqual(readEnv(join(dir, 'a.env')), {SUPABASE_SESSION_URL: 'postgres://a', SYNC_DATABASE_URL: 'postgres://b'});
});
