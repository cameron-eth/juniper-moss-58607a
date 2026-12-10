// The cloud worker's entry point, run by GitHub Actions (.github/workflows/worker.yml, CLOUD.md):
// the web process (crawler, ranking, cloud sync) and the lookup dispatcher, against the worker's own
// Supabase schema. Either child is restarted 30 s after it exits; SIGTERM (the run's time limit)
// stops both cleanly, and the next run carries on from the database.
//
// It will not start on an empty or half-copied worker schema: until scripts/export-to-cloud.js has
// finished, it would otherwise start crawling from nothing. SLEEPER_ALLOW_EMPTY=1 starts from
// nothing on purpose.
import {spawn} from 'node:child_process';
import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';

const RESTART_DELAY_MS = 30_000;
const WORKER_SCHEMA = 'sleeper_worker';

/** Why the worker may not start, from its settings and the worker schema's state; null when it may. */
export function startProblem(env, state = null) {
  if (!env.DATABASE_URL) return 'DATABASE_URL (the worker schema) is not set';
  if (!env.SYNC_DATABASE_URL) return 'SYNC_DATABASE_URL (the serving schema) is not set';
  if (!state) return null;
  if (state.schema !== WORKER_SCHEMA) return `DATABASE_URL logs in to schema ${state.schema}, not ${WORKER_SCHEMA}`;
  if (env.SLEEPER_ALLOW_EMPTY === '1') return null;
  // Only the exporter's completion marker counts: per-table progress cannot show tables a stopped
  // copy never reached, nor its unfinished finalization (Devin, #12).
  if (!state.complete) return 'the worker schema has no finished copy yet (scripts/export-to-cloud.js, run again to resume)';
  return null;
}

async function schemaState(url) {
  const db = new pg.Client(postgresOptions(url));
  await db.connect();
  try {
    const {rows: [where]} = await db.query("SELECT current_schema() AS schema, to_regclass('export_complete') IS NOT NULL AS marked");
    if (!where.marked) return {schema: where.schema, complete: false};
    const {rows: [done]} = await db.query('SELECT count(*) > 0 AS complete FROM export_complete');
    return {schema: where.schema, complete: done.complete};
  } finally {
    await db.end();
  }
}

const children = new Map();
let stopping = false;

function run(name, args) {
  if (stopping) return;
  const child = spawn(process.execPath, args, {stdio: 'inherit', env: process.env});
  children.set(name, child);
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (stopping) {
      if (!children.size) process.exit(0);
      return;
    }
    console.log(`${name} exited (${signal ?? code}); restarting in ${RESTART_DELAY_MS / 1000}s`);
    setTimeout(() => run(name, args), RESTART_DELAY_MS);
  });
}

function stop() {
  stopping = true;
  if (!children.size) process.exit(0);
  // The web process closes its database pool on SIGTERM (src/server.js); leased tasks expire and
  // are picked up by the next run.
  for (const child of children.values()) child.kill('SIGTERM');
}

async function main() {
  let problem = startProblem(process.env);
  if (!problem) problem = startProblem(process.env, await schemaState(process.env.DATABASE_URL));
  if (problem) {
    // A notice, not a failure: scheduled runs before the copy is in place simply do nothing.
    console.log(`::warning::Sleeper Rank worker not started: ${problem}.`);
    return;
  }
  // No --max-old-space-size by default: V8 applies that flag to every thread of the process, so it
  // would also cap the ranking thread below its own limit (RANKING_HEAP_MB, src/ranking-thread.js).
  // WORKER_HEAP_MB, when set, is that process-wide cap.
  const heap = process.env.WORKER_HEAP_MB;
  run('worker', [...(heap ? [`--max-old-space-size=${heap}`] : []), 'src/server.js']);
  run('dispatcher', ['scripts/dispatch-rank-requests.js']);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
