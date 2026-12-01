// The cloud worker's entry point (Fly.io, see CLOUD.md): runs what the laptop ran, the web process
// (crawler, ranking, cloud sync) and the lookup dispatcher, and restarts either 30 s after it exits.
//
// It refuses to start on an empty data volume. PGlite would otherwise create a fresh, empty
// database there and the worker would start crawling from nothing. Until the copied database is in
// place it waits, so the machine stays up for the one-time upload. SLEEPER_ALLOW_EMPTY=1 starts
// from nothing on purpose.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

const RESTART_DELAY_MS = 30_000;
const WAIT_FOR_DATA_MS = 60_000;

export function hasDatabase(dir) {
  return existsSync(join(dir, 'PG_VERSION'));
}

/** Why the worker may not start, or null when it may. */
export function startProblem(env, exists = hasDatabase) {
  const dir = env.DATA_DIR;
  if (!dir) return 'DATA_DIR is not set';
  if (env.DATABASE_URL) return 'DATABASE_URL is set: the crawler must use its own database on the volume';
  if (!env.SYNC_DATABASE_URL) return 'SYNC_DATABASE_URL is not set (fly secrets import < .env.sync)';
  if (!exists(dir) && env.SLEEPER_ALLOW_EMPTY !== '1') return `no database in ${dir} yet: upload it (CLOUD.md)`;
  return null;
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
  // The web process closes PGlite cleanly on SIGTERM (src/server.js).
  for (const child of children.values()) child.kill('SIGTERM');
}

async function main() {
  for (let problem = startProblem(process.env); problem; problem = startProblem(process.env)) {
    if (stopping) return;
    console.log(`Not starting: ${problem}. Checking again in ${WAIT_FOR_DATA_MS / 1000}s.`);
    await new Promise((resolve) => setTimeout(resolve, WAIT_FOR_DATA_MS));
  }
  const heap = process.env.WORKER_HEAP_MB || '6144';
  run('worker', [`--max-old-space-size=${heap}`, 'src/server.js']);
  run('dispatcher', ['scripts/dispatch-rank-requests.js']);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  main();
}
