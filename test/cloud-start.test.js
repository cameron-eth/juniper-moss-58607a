import test from 'node:test';
import assert from 'node:assert/strict';
import {startProblem} from '../scripts/cloud-start.js';

const env = {DATABASE_URL: 'postgres://worker', SYNC_DATABASE_URL: 'postgres://serving'};
const copied = {schema: 'sleeper_worker', exported: true, pendingTables: 0};

test('the cloud worker needs both databases', () => {
  assert.match(startProblem({SYNC_DATABASE_URL: 'x'}), /DATABASE_URL/);
  assert.match(startProblem({DATABASE_URL: 'x'}), /SYNC_DATABASE_URL/);
  assert.equal(startProblem(env), null);
});

test('the cloud worker starts only on the finished copy, in its own schema', () => {
  assert.equal(startProblem(env, copied), null);
  assert.match(startProblem(env, {...copied, schema: 'public'}), /not sleeper_worker/);
  assert.match(startProblem(env, {...copied, schema: 'sleeper_rank'}), /not sleeper_worker/);
  assert.match(startProblem(env, {...copied, exported: false}), /no copied history/);
  assert.match(startProblem(env, {...copied, pendingTables: 3}), /3 tables left/);
  assert.equal(startProblem({...env, SLEEPER_ALLOW_EMPTY: '1'}, {...copied, exported: false}), null);
  assert.match(startProblem({...env, SLEEPER_ALLOW_EMPTY: '1'}, {...copied, schema: 'public'}), /not sleeper_worker/);
});
