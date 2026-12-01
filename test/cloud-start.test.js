import test from 'node:test';
import assert from 'node:assert/strict';
import {startProblem} from '../scripts/cloud-start.js';

const env = {DATA_DIR: '/data/live', SYNC_DATABASE_URL: 'postgres://example'};
const present = () => true;
const missing = () => false;

test('the cloud worker starts only on a copied database', () => {
  assert.equal(startProblem(env, present), null);
  assert.match(startProblem(env, missing), /no database in \/data\/live/);
  assert.equal(startProblem({...env, SLEEPER_ALLOW_EMPTY: '1'}, missing), null);
});

test('the cloud worker needs its settings and never the shared database as its own', () => {
  assert.match(startProblem({SYNC_DATABASE_URL: 'x'}, present), /DATA_DIR/);
  assert.match(startProblem({DATA_DIR: '/data/live'}, present), /SYNC_DATABASE_URL/);
  assert.match(startProblem({...env, DATABASE_URL: 'postgres://x'}, present), /DATABASE_URL/);
});
