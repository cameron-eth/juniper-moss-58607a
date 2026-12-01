// Gives the cloud worker's Supabase role (sql/worker-schema.sql) a fresh password and records its
// connection string, without the password ever being printed, typed or sent in the clear (CLOUD.md).
//
//   node scripts/worker-credentials.js --admin-env <supabase.env> [--sync-env .env.sync] [--github owner/repo]
//
// - Reads SUPABASE_SESSION_URL (the session pooler: GitHub's runners have no IPv6) from --admin-env.
// - Sets the password as a SCRAM-SHA-256 verifier, so not even Supabase's logs see it.
// - Writes WORKER_DATABASE_URL to worker.env beside --admin-env, readable only by you.
// - With --github, stores WORKER_DATABASE_URL, and SYNC_DATABASE_URL from --sync-env, as Actions
//   secrets through the gh CLI (values go over stdin).
import {createHash, createHmac, pbkdf2Sync, randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, chmodSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';

export const ROLE = 'sleeper_worker';

/** A pre-hashed SCRAM-SHA-256 password, the form Postgres stores (RFC 5803). */
export function scramVerifier(password, salt = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** The admin connection string with the worker's user and password; pooler users carry the project ref. */
export function workerUrl(adminUrl, password) {
  const url = new URL(adminUrl);
  const [, projectRef] = decodeURIComponent(url.username).split('.');
  url.username = projectRef ? `${ROLE}.${projectRef}` : ROLE;
  url.password = password;
  return url.toString();
}

export function readEnv(path) {
  const env = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

function setSecret(repo, name, value) {
  const result = spawnSync('gh', ['secret', 'set', name, '--repo', repo], {input: value, stdio: ['pipe', 'inherit', 'inherit']});
  if (result.status !== 0) throw Error(`gh secret set ${name} failed`);
}

async function main() {
  const argv = process.argv.slice(2);
  const option = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
  const adminEnvPath = option('--admin-env');
  if (!adminEnvPath) throw Error('--admin-env <path to supabase.env> is required');
  const adminUrl = readEnv(adminEnvPath).SUPABASE_SESSION_URL;
  if (!adminUrl) throw Error(`No SUPABASE_SESSION_URL in ${adminEnvPath}`);
  const password = randomBytes(24).toString('hex');
  const admin = new pg.Client(postgresOptions(adminUrl));
  await admin.connect();
  try {
    const {rows} = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE]);
    if (!rows.length) throw Error(`Role ${ROLE} does not exist: apply sql/worker-schema.sql first`);
    // A verifier, not the password: ALTER ROLE cannot take parameters, and statement logs see this.
    await admin.query(`ALTER ROLE ${ROLE} PASSWORD '${scramVerifier(password)}'`);
  } finally {
    await admin.end();
  }
  const url = workerUrl(adminUrl, password);
  const check = new pg.Client(postgresOptions(url));
  await check.connect();
  const {rows: [where]} = await check.query('SELECT current_user AS role, current_schema() AS schema');
  await check.end();
  if (where.schema !== ROLE) throw Error(`Logged in, but the schema is ${where.schema}, not ${ROLE}`);
  const out = join(dirname(adminEnvPath), 'worker.env');
  writeFileSync(out, `WORKER_DATABASE_URL=${url}\n`, {mode: 0o600});
  chmodSync(out, 0o600);
  console.log(`Password set; logged in as ${where.role} (schema ${where.schema}). Connection string written to ${out}.`);
  const repo = option('--github');
  if (repo) {
    setSecret(repo, 'WORKER_DATABASE_URL', url);
    const syncEnvPath = option('--sync-env');
    if (syncEnvPath) {
      const syncUrl = readEnv(syncEnvPath).SYNC_DATABASE_URL;
      if (!syncUrl) throw Error(`No SYNC_DATABASE_URL in ${syncEnvPath}`);
      setSecret(repo, 'SYNC_DATABASE_URL', syncUrl);
    }
    console.log(`Stored as GitHub Actions secrets on ${repo}.`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exit(1); });
