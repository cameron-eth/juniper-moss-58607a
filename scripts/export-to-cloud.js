// One-time copy of the worker's PGlite database into its own Supabase schema (CLOUD.md), so the
// cloud worker carries on from the laptop's raw history instead of re-downloading it.
//
//   node scripts/export-to-cloud.js --source <pglite-dir> [--exact]        sizes only, writes nothing
//     --exact also counts every row and measures live data (PGlite has no autovacuum, so deleted
//     rows still take disk space; the physical size overstates what a copy holds)
//   WORKER_DATABASE_URL=… node scripts/export-to-cloud.js --source <dir> --apply --max-db-gb <n>
//
// Safety:
// - The source is only read, but opening PGlite can replay its log: point --source at a copy. On a
//   Mac an APFS clone is instant and takes no space: cp -cR rebuilt rebuilt-export. Never open a
//   directory a worker process has open.
// - The target must be the worker's own schema: a role whose search_path is not public or
//   sleeper_rank (First Ballot's serving copy) is required, or nothing is written.
// - Before every chunk the whole Supabase database's size is checked against --max-db-gb; past it,
//   the copy stops cleanly. Re-running resumes where it stopped (export_progress in the target).
// - Tables load parents first, with the worker's own triggers off; task_totals is recomputed and
//   sequences moved past the copied ids at the end. api_cache (24-hour Sleeper responses) is skipped.
// - --current-ranking-only copies only the published ranking run of ranking_rows and
//   league_ranking_rows (the worker deletes older runs when it publishes; see src/ranking-store.js).
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';

export const DEFAULT_SKIP = ['api_cache', 'task_totals', 'export_progress', 'export_complete'];
const FORBIDDEN_SCHEMAS = ['public', 'sleeper_rank'];
const CHUNK_ROWS = Number(process.env.EXPORT_CHUNK_ROWS || 2000);
export const RUN_TABLES = ['ranking_rows', 'league_ranking_rows'];
const quote = (name) => '"' + String(name).replaceAll('"', '""') + '"';

export function parseArgs(argv) {
  const args = {apply: false, exact: false, currentRankingOnly: false, skip: [...DEFAULT_SKIP], source: null, maxDbGb: null, pauseMs: 50};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--apply') args.apply = true;
    else if (flag === '--source') args.source = argv[++i];
    else if (flag === '--exact') args.exact = true;
    else if (flag === '--current-ranking-only') args.currentRankingOnly = true;
    else if (flag === '--max-db-gb') args.maxDbGb = Number(argv[++i]);
    else if (flag === '--pause-ms') args.pauseMs = Number(argv[++i]);
    else if (flag === '--skip') args.skip.push(...argv[++i].split(','));
    else throw Error(`Unknown option ${flag}`);
  }
  if (!args.source) throw Error('--source <pglite directory> is required');
  if (args.apply && !(args.maxDbGb > 0)) throw Error('--apply needs --max-db-gb <size the whole Supabase database may reach>');
  return args;
}

/** Parents before children, from foreign keys; ties alphabetical. */
export function loadOrder(tables, foreignKeys) {
  const names = [...tables].sort();
  const parents = new Map(names.map((t) => [t, new Set()]));
  for (const {child, parent} of foreignKeys) if (parents.has(child) && parents.has(parent) && child !== parent) parents.get(child).add(parent);
  const order = [];
  const done = new Set();
  while (order.length < names.length) {
    const next = names.find((t) => !done.has(t) && [...parents.get(t)].every((p) => done.has(p)));
    if (!next) throw Error('Foreign keys form a cycle among: ' + names.filter((t) => !done.has(t)).join(', '));
    order.push(next);
    done.add(next);
  }
  return order;
}

/** The rows of `table` to copy: with --current-ranking-only, ranking tables keep the published run. */
export function rowFilter(table, args, runId) {
  if (!args.currentRankingOnly || !RUN_TABLES.includes(table)) return null;
  if (!runId) throw Error('--current-ranking-only: no published ranking run in app_state');
  if (!/^[A-Za-z0-9:._-]+$/.test(runId)) throw Error(`Unexpected ranking run id: ${runId}`);
  return `t.run_id = '${runId}'`;
}

/** The keyset filter for the chunk after `cursor` (text values cast to the key columns' types). */
export function keysetSql(table, keys, cursor, filter = null) {
  // Qualified: the select list also names the keys (as text), and an unqualified ORDER BY would sort
  // by that text, so roster 12 would come before roster 9 and the next page would repeat rows.
  const cols = keys.map((k) => 't.' + quote(k.name)).join(',');
  const conditions = [
    ...(cursor ? [`(${cols}) > (${keys.map((k, i) => `$${i + 1}::${k.type}`).join(',')})`] : []),
    ...(filter ? [filter] : []),
  ];
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const keyText = keys.map((k) => `t.${quote(k.name)}::text AS ${quote(k.name)}`).join(',');
  return `SELECT ${keyText}, row_to_json(t)::text AS j FROM ${quote(table)} t ${where} ORDER BY ${cols} LIMIT ${CHUNK_ROWS}`;
}

async function sourceTables(source) {
  const {rows: tables} = await source.query(`SELECT c.relname AS name, pg_total_relation_size(c.oid) AS bytes,
      c.reltuples::bigint AS approx_rows
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY c.relname`);
  const {rows: foreignKeys} = await source.query(`SELECT cc.relname AS child, pc.relname AS parent
    FROM pg_constraint con JOIN pg_class cc ON cc.oid = con.conrelid JOIN pg_class pc ON pc.oid = con.confrelid
    JOIN pg_namespace n ON n.oid = cc.relnamespace WHERE con.contype = 'f' AND n.nspname = 'public'`);
  return {tables, foreignKeys};
}

async function tableShape(source, table) {
  const {rows: columns} = await source.query(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
      a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS def
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [table]);
  const {rows: keys} = await source.query(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
    FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary ORDER BY k.ord`, [table]);
  return {columns, keys};
}

/** An auto-numbered column keeps its counter: serial or bigserial, as the worker's code declares it. */
export function columnType(column) {
  if (!column.def?.startsWith('nextval(')) return column.type;
  return column.type === 'bigint' ? 'bigserial' : column.type === 'smallint' ? 'smallserial' : 'serial';
}

const gb = (bytes) => (Number(bytes) >= 1024 ** 3 ? (Number(bytes) / 1024 ** 3).toFixed(2) + ' GB' : (Number(bytes) / 1024 ** 2).toFixed(1) + ' MB');

async function publishedRun(source) {
  const {rows} = await source.query("SELECT value->>'runId' AS run FROM app_state WHERE key = 'rankings'");
  return rows[0]?.run ?? null;
}

async function measure(source, table, filter) {
  // Live rows only: dead rows left by updates and deletes are not counted.
  const {rows: [m]} = await source.query(`SELECT count(*)::bigint AS n, coalesce(sum(pg_column_size(t.*)), 0)::bigint AS b
    FROM ${quote(table)} t ${filter ? 'WHERE ' + filter : ''}`);
  return {rows: Number(m.n), bytes: Number(m.b)};
}

async function inspect(source, args) {
  const {tables} = await sourceTables(source);
  const runId = await publishedRun(source);
  let copied = 0;
  let live = 0;
  console.log(`Published ranking run: ${runId ?? 'none'}\n`);
  console.log('table'.padEnd(24), (args.exact ? 'rows' : 'rows (est.)').padStart(14), 'on disk'.padStart(10), args.exact ? 'live data'.padStart(10) : '', ' copy?');
  for (const t of tables) {
    const take = !args.skip.includes(t.name);
    let rows = Number(t.approx_rows) < 0 ? '?' : String(t.approx_rows);
    let liveBytes = '';
    if (args.exact && take) {
      const m = await measure(source, t.name, rowFilter(t.name, args, runId));
      rows = String(m.rows);
      live += m.bytes;
      liveBytes = gb(m.bytes);
    }
    if (take) copied += Number(t.bytes);
    console.log(t.name.padEnd(24), rows.padStart(14), gb(t.bytes).padStart(10), args.exact ? liveBytes.padStart(10) : '', take ? ' yes' : ' no');
  }
  if (args.exact) {
    for (const table of RUN_TABLES.filter((name) => tables.some((t) => t.name === name))) {
      const {rows: runs} = await source.query(`SELECT run_id, count(*)::bigint AS n FROM ${quote(table)} GROUP BY run_id ORDER BY run_id`);
      console.log(`${table} runs: ${runs.map((r) => `${r.run_id}${r.run_id === runId ? ' (published)' : ''}: ${r.n}`).join(', ') || 'none'}`);
    }
  }
  const total = tables.reduce((sum, t) => sum + Number(t.bytes), 0);
  console.log(`\nWhole database on disk: ${gb(total)}. Selected tables on disk: ${gb(copied)}.`);
  if (args.exact)
    console.log(`Live data to copy: ${gb(live)}. With indexes, expect roughly ${gb(live * 1.6)} to ${gb(live * 2)} in Supabase (an estimate; the copy reports the real size as it goes).`);
}

async function guardTarget(target) {
  const {rows: [where]} = await target.query('SELECT current_schema() AS schema, current_user AS role');
  if (!where.schema || FORBIDDEN_SCHEMAS.includes(where.schema))
    throw Error(`Target schema is ${where.schema ?? 'none'}: connect as the worker role (search_path=sleeper_worker), never public or sleeper_rank`);
  return where;
}

async function databaseBytes(target) {
  const {rows: [r]} = await target.query('SELECT pg_database_size(current_database()) AS bytes');
  return Number(r.bytes);
}

async function ensureTable(target, schema, table, shape) {
  const {rows: existing} = await target.query(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2', [schema, table]);
  if (!existing.length) {
    const cols = shape.columns.map((c) => `${quote(c.name)} ${columnType(c)}${c.not_null ? ' NOT NULL' : ''}${c.def && !c.def.startsWith('nextval(') ? ' DEFAULT ' + c.def : ''}`);
    const key = shape.keys.length ? [`PRIMARY KEY(${shape.keys.map((k) => quote(k.name)).join(',')})`] : [];
    await target.query(`CREATE TABLE ${quote(table)} (${[...cols, ...key].join(', ')})`);
    console.log(`  created ${table} (not in the worker's schema code)`);
    return;
  }
  const have = new Set(existing.map((r) => r.column_name));
  for (const c of shape.columns.filter((c) => !have.has(c.name))) {
    await target.query(`ALTER TABLE ${quote(table)} ADD COLUMN ${quote(c.name)} ${c.type}`);
    console.log(`  added ${table}.${c.name}`);
  }
}

async function copyTable(source, target, table, shape, args) {
  const {rows: [progress]} = await target.query('SELECT cursor, done FROM export_progress WHERE table_name = $1', [table]);
  if (progress?.done) return 'done';
  if (!shape.keys.length) throw Error(`${table} has no primary key; cannot copy it resumably`);
  let cursor = progress?.cursor ?? null;
  if (!progress) {
    // Ceiling first, so a stop never leaves a table cleared but unrecorded (Devin, #12).
    if ((await databaseBytes(target)) > args.maxDbGb * 1024 ** 3) return 'ceiling';
    // Clear rows the schema code seeds (telemetry_meta, request_budget, app_migrations) and record
    // the table in one step: a resume then never meets a cleared table it does not know about.
    await target.query('BEGIN');
    try {
      await target.query(`DELETE FROM ${quote(table)}`);
      await target.query('INSERT INTO export_progress(table_name) VALUES ($1)', [table]);
      await target.query('COMMIT');
    } catch (error) {
      await target.query('ROLLBACK');
      throw error;
    }
  }
  let copied = 0;
  for (let chunk = 0; ; chunk++) {
    if (chunk % 10 === 0 && (await databaseBytes(target)) > args.maxDbGb * 1024 ** 3) return 'ceiling';
    const {rows} = await source.query(keysetSql(table, shape.keys, cursor, args.filter(table)), cursor ?? []);
    if (!rows.length) break;
    const json = '[' + rows.map((r) => r.j).join(',') + ']';
    const last = rows.at(-1);
    cursor = shape.keys.map((k) => last[k.name]);
    await target.query('BEGIN');
    try {
      await target.query(`INSERT INTO ${quote(table)} SELECT * FROM jsonb_populate_recordset(null::${quote(table)}, $1::jsonb)`, [json]);
      await target.query('UPDATE export_progress SET cursor = $2, copied = copied + $3 WHERE table_name = $1', [table, JSON.stringify(cursor), rows.length]);
      await target.query('COMMIT');
    } catch (error) {
      await target.query('ROLLBACK');
      throw error;
    }
    copied += rows.length;
    if (copied % (CHUNK_ROWS * 25) === 0) console.log(`  ${table}: ${copied} rows this run`);
    if (args.pauseMs) await new Promise((r) => setTimeout(r, args.pauseMs));
  }
  const sourceCount = (await measure(source, table, args.filter(table))).rows;
  const targetCount = Number((await target.query(`SELECT count(*)::bigint AS n FROM ${quote(table)}`)).rows[0].n);
  if (sourceCount !== targetCount) throw Error(`${table}: ${targetCount} rows copied of ${sourceCount}`);
  await target.query('UPDATE export_progress SET done = true WHERE table_name = $1', [table]);
  console.log(`  ${table}: complete, ${targetCount} rows`);
  return 'done';
}

async function finish(target) {
  // Sequences past the copied ids, task totals recounted, leases from the laptop released.
  const {rows: serials} = await target.query(`SELECT table_name, column_name, pg_get_serial_sequence(quote_ident(table_name), column_name) AS seq
    FROM information_schema.columns WHERE table_schema = current_schema() AND column_default LIKE 'nextval(%'`);
  for (const s of serials.filter((s) => s.seq))
    await target.query(`SELECT setval($1, greatest(1, (SELECT coalesce(max(${quote(s.column_name)}), 0) FROM ${quote(s.table_name)})))`, [s.seq]);
  await target.query("UPDATE tasks SET status = 'pending', lease_until = NULL, available_at = now() WHERE status = 'processing'");
  await target.query('TRUNCATE task_totals');
  await target.query('INSERT INTO task_totals SELECT job_id, kind, status, count(*) FROM tasks GROUP BY job_id, kind, status');
}

async function apply(source, args) {
  const url = process.env.WORKER_DATABASE_URL;
  if (!url) throw Error('WORKER_DATABASE_URL is not set (the sleeper_worker role, through the session pooler)');
  const target = new pg.Client({...postgresOptions(url), statement_timeout: 0});
  await target.connect();
  try {
    const where = await guardTarget(target);
    console.log(`Target: schema ${where.schema} as ${where.role}. Ceiling: ${args.maxDbGb} GB for the whole database (now ${gb(await databaseBytes(target))}).`);
    // The worker's own schema code creates its tables, indexes and triggers in the target, on the
    // first attempt only. On a resume the copy has replaced rows that code seeds and checks
    // (app_migrations, request_budget), so running it again would re-seed or re-create (Devin, #12).
    const {rows: [started]} = await target.query("SELECT to_regclass('export_progress') IS NOT NULL AS yes");
    if (!started.yes) {
      process.env.DATABASE_URL = url;
      const {database} = await import('../src/db.js');
      await (await database()).close();
    }
    await target.query('CREATE TABLE IF NOT EXISTS export_progress(table_name TEXT PRIMARY KEY, cursor JSONB, copied BIGINT NOT NULL DEFAULT 0, done BOOLEAN NOT NULL DEFAULT false)');
    // The worker starts only on this marker (scripts/cloud-start.js). It is withdrawn while a copy
    // runs and written once every table is counted and the copy is finalized.
    await target.query('CREATE TABLE IF NOT EXISTS export_complete(finished_at TIMESTAMPTZ NOT NULL, tables INT NOT NULL)');
    await target.query('DELETE FROM export_complete');
    const {tables, foreignKeys} = await sourceTables(source);
    const runId = await publishedRun(source);
    args.filter = (table) => rowFilter(table, args, runId);
    if (args.currentRankingOnly) console.log(`Ranking tables: published run ${runId} only.`);
    const order = loadOrder(tables.map((t) => t.name).filter((t) => !args.skip.includes(t)), foreignKeys);
    const shapes = new Map();
    for (const table of order) {
      shapes.set(table, await tableShape(source, table));
      await ensureTable(target, where.schema, table, shapes.get(table));
    }
    for (const table of order) await target.query(`ALTER TABLE ${quote(table)} DISABLE TRIGGER USER`);
    try {
      for (const table of order) {
        const outcome = await copyTable(source, target, table, shapes.get(table), args);
        if (outcome === 'ceiling') {
          console.log(`\nStopped: the database reached ${args.maxDbGb} GB. Grow the Supabase disk, then run this again to resume.`);
          return false;
        }
      }
    } finally {
      for (const table of order) await target.query(`ALTER TABLE ${quote(table)} ENABLE TRIGGER USER`);
    }
    await finish(target);
    await target.query('INSERT INTO export_complete(finished_at, tables) VALUES (now(), $1)', [order.length]);
    console.log(`\nAll ${order.length} tables copied and counted. Database now ${gb(await databaseBytes(target))}.`);
    return true;
  } finally {
    await target.end();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = new PGlite(args.source);
  await source.waitReady;
  await source.exec('SET default_transaction_read_only = on');
  try {
    if (!args.apply) return await inspect(source, args);
    const ok = await apply(source, args);
    if (!ok) process.exitCode = 2;
  } finally {
    await source.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exit(1); });
