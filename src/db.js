import {activitySchema} from './ranking-activity.js';
import {apiIndexes,leagueRankingSchema} from './api-indexes.js';
import {rateSchema} from './public-api-schema.js';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import {postgresOptions} from './postgres.js';
import { mkdir,realpath } from 'node:fs/promises';
import {initializeNetwork} from './network.js';
let db,ready;
export function database(){
  if(!ready)ready=initializeDatabase().catch(error=>{ready=null;db=undefined;throw error;});
  return ready;
}
async function initializeDatabase() {
  if(process.env.VERCEL&&!process.env.DATABASE_URL)throw new Error('Hosted PostgreSQL is required on Vercel');
  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({ ...postgresOptions(process.env.DATABASE_URL),max:3,idleTimeoutMillis:20000,connectionTimeoutMillis:10000 });
    db = { query: (sql, args=[]) => pool.query(sql,args), transaction: async fn => {
      const c=await pool.connect(); try { await c.query('BEGIN'); const result=await fn(c); await c.query('COMMIT'); return result; }
      catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    }, withClient: async fn => { const c=await pool.connect(); try { return await fn(c); } finally { c.release(); } },
    close:()=>pool.end() };
  } else {
    await mkdir('data',{recursive:true});
    const dataDir=process.env.DATA_DIR || 'data/postgres';
    if(dataDir!=='memory://')await mkdir(dataDir,{recursive:true});
    const p = new PGlite(dataDir==='memory://' ? dataDir : await realpath(dataDir));
    db = { query:(sql,args=[])=>args.length?p.query(sql,args):p.exec(sql).then(results=>results.at(-1)||{rows:[]}), transaction:fn=>p.transaction(fn), close:()=>p.close() };
  }
  if(process.env.DATABASE_INITIALIZED==='1')return db;
  const schema = rateSchema+leagueRankingSchema+`CREATE TABLE IF NOT EXISTS lookup_requests(id TEXT PRIMARY KEY,username TEXT NOT NULL,manager_id TEXT,status TEXT NOT NULL DEFAULT 'queued',local_job_id TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS lookup_recent ON lookup_requests(username,created_at DESC);
  CREATE INDEX IF NOT EXISTS lookup_status ON lookup_requests(status,created_at);
CREATE TABLE IF NOT EXISTS app_state(key TEXT PRIMARY KEY,value JSONB NOT NULL);
  CREATE TABLE IF NOT EXISTS ranking_rows(run_id TEXT NOT NULL,cohort TEXT NOT NULL,manager_id TEXT NOT NULL,ranked BOOLEAN NOT NULL,rank INT,score DOUBLE PRECISION,games INT,provisional BOOLEAN,payload JSONB NOT NULL,PRIMARY KEY(run_id,cohort,manager_id));
  CREATE INDEX IF NOT EXISTS rankings_page ON ranking_rows(run_id,cohort,ranked DESC,coalesce(score,-1) DESC,manager_id COLLATE "C" DESC);
  CREATE INDEX IF NOT EXISTS rankings_profile ON ranking_rows(run_id,manager_id);
CREATE TABLE IF NOT EXISTS managers (
    id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT, avatar TEXT, updated_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS leagues (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, season INT NOT NULL, previous_id TEXT,
    cohort TEXT NOT NULL, eligible BOOLEAN NOT NULL, exclusion TEXT, raw JSONB NOT NULL,
    coverage TEXT DEFAULT 'pending', synced_at TIMESTAMPTZ);
  CREATE INDEX IF NOT EXISTS leagues_season ON leagues(season);
  CREATE INDEX IF NOT EXISTS leagues_backlog ON leagues(coverage,season DESC,id) WHERE eligible;
  CREATE TABLE IF NOT EXISTS memberships (
    league_id TEXT REFERENCES leagues(id), roster_id INT, manager_id TEXT REFERENCES managers(id),
    raw JSONB NOT NULL, PRIMARY KEY(league_id,roster_id));
  CREATE INDEX IF NOT EXISTS memberships_manager ON memberships(manager_id);
  CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY, league_id TEXT REFERENCES leagues(id), season INT NOT NULL, week INT NOT NULL,
    a TEXT REFERENCES managers(id), b TEXT REFERENCES managers(id), points_a DOUBLE PRECISION, points_b DOUBLE PRECISION,
    phase TEXT NOT NULL, cohort TEXT NOT NULL, CHECK(a <> b));
  CREATE INDEX IF NOT EXISTS games_time ON games(season,week);
  CREATE INDEX IF NOT EXISTS games_league_week ON games(league_id,week);
  CREATE TABLE IF NOT EXISTS weekly_scores (
    league_id TEXT REFERENCES leagues(id), week INT NOT NULL, roster_id INT NOT NULL,
    manager_id TEXT, points DOUBLE PRECISION NOT NULL, max_points DOUBLE PRECISION, PRIMARY KEY(league_id,week,roster_id));
  CREATE TABLE IF NOT EXISTS week_sync (league_id TEXT REFERENCES leagues(id), week INT, PRIMARY KEY(league_id,week));
  CREATE TABLE IF NOT EXISTS brackets (league_id TEXT PRIMARY KEY REFERENCES leagues(id), raw JSONB NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, seed TEXT NOT NULL, config JSONB NOT NULL, status TEXT DEFAULT 'running',
    created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS tasks (
    id BIGSERIAL PRIMARY KEY, job_id TEXT REFERENCES jobs(id), kind TEXT NOT NULL, entity TEXT NOT NULL,
    depth INT NOT NULL, source TEXT, status TEXT DEFAULT 'pending', attempts INT DEFAULT 0,
    available_at TIMESTAMPTZ DEFAULT now(), lease_until TIMESTAMPTZ, error TEXT, updated_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(job_id,kind,entity));
  CREATE INDEX IF NOT EXISTS tasks_queue ON tasks(status,available_at,depth);
  CREATE TABLE IF NOT EXISTS rating_runs (
    id TEXT PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now(), payload JSONB NOT NULL);
  `;
  for (const statement of schema.split(';').filter(s=>s.trim())) await db.query(statement);
  await db.query('ALTER TABLE weekly_scores ADD COLUMN IF NOT EXISTS max_points DOUBLE PRECISION');
  // When each league's games or coverage last changed, written in the same transaction as the
  // change; the in-memory network (src/network-cache.js) refreshes leagues by it. A table of its
  // own, not a leagues column: leagues rows queue a cloud sync on every update (src/cloud-sync.js).
  await db.query('CREATE TABLE IF NOT EXISTS league_changes(league_id TEXT PRIMARY KEY, changed_at TIMESTAMPTZ NOT NULL)');
  await db.query('CREATE INDEX IF NOT EXISTS league_changes_at ON league_changes(changed_at)');
  // League-weeks whose lineup ceilings cannot be worked out from the cached response (src/score-backfill.js).
  await db.query('CREATE TABLE IF NOT EXISTS ceiling_backfill_skips(league_id TEXT NOT NULL,week INT NOT NULL,PRIMARY KEY(league_id,week))');
  await db.query(activitySchema);
  for(const sql of apiIndexes)await db.query(sql);
  await initializeNetwork(db);
  await db.query('CREATE INDEX IF NOT EXISTS jobs_seed_recent ON jobs(seed,created_at DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS directory_prefix ON managers(lower(username) text_pattern_ops,id)');
  // The backend uses PostgreSQL directly. Supabase's public API gets no table policies.
  if(process.env.DATABASE_URL)for(const table of ['ceiling_backfill_skips','league_changes','league_ranking_rows','public_api_limits','managers','leagues','memberships','games','week_sync','weekly_scores','brackets','jobs','tasks','rating_runs','ranking_rows','app_state','league_users','task_totals','api_cache','api_usage','telemetry_meta','request_budget','app_migrations','lookup_requests'])
    // Only where it is off: ALTER TABLE takes an exclusive lock, which would queue behind (and hold up)
    // the site's reads of the ranking tables when it reads them live (src/ranking-store.js).
    if(!(await db.query('SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass($1)',[table])).rows[0]?.relrowsecurity)
      await db.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');
  return db;
}
export const rows = async (sql,args=[]) => (await (await database()).query(sql,args)).rows;
export async function putManager(m) {
  if(!m?.user_id) return;
  await (await database()).query(`INSERT INTO managers(id,username,display_name,avatar) VALUES($1,$2,$3,$4)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name,avatar=excluded.avatar,updated_at=now()
    WHERE (managers.username,managers.display_name,managers.avatar) IS DISTINCT FROM (excluded.username,excluded.display_name,excluded.avatar)`,
    [String(m.user_id),m.username||m.display_name||String(m.user_id),m.display_name||null,m.avatar||null]);
}

// updated_at is when the name or avatar last changed; re-seeing an unchanged manager writes nothing
// (and so queues nothing for the cloud sync).
export async function putManagers(managers) {
  const valid=managers.filter(m=>m?.user_id).map(m=>({id:String(m.user_id),username:m.username||m.display_name||String(m.user_id),display_name:m.display_name||null,avatar:m.avatar||null}));
  const unique=[...new Map(valid.map(m=>[m.id,m])).values()];
  if(!unique.length)return;
  await (await database()).query(`INSERT INTO managers(id,username,display_name,avatar)
    SELECT id,username,display_name,avatar FROM jsonb_to_recordset($1::jsonb) AS x(id TEXT,username TEXT,display_name TEXT,avatar TEXT)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name,avatar=excluded.avatar,updated_at=now()
    WHERE (managers.username,managers.display_name,managers.avatar) IS DISTINCT FROM (excluded.username,excluded.display_name,excluded.avatar)`,[JSON.stringify(unique)]);
}
