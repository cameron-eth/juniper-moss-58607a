import {database,rows} from './db.js';
export async function initializeNetwork(db) {
  const schema=`CREATE TABLE IF NOT EXISTS app_migrations(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS task_totals(job_id TEXT REFERENCES jobs(id),kind TEXT,status TEXT,total BIGINT NOT NULL DEFAULT 0,PRIMARY KEY(job_id,kind,status));
    CREATE TABLE IF NOT EXISTS league_users(league_id TEXT REFERENCES leagues(id),manager_id TEXT REFERENCES managers(id),PRIMARY KEY(league_id,manager_id));
    CREATE INDEX IF NOT EXISTS league_users_manager ON league_users(manager_id,league_id);
    CREATE INDEX IF NOT EXISTS managers_directory ON managers(lower(username),id);
    CREATE INDEX IF NOT EXISTS tasks_job_status ON tasks(job_id,status);
    CREATE INDEX IF NOT EXISTS tasks_lane_queue ON tasks(job_id,kind,depth,id) WHERE status IN ('pending','processing');
    CREATE INDEX IF NOT EXISTS tasks_active_entity ON tasks(kind,entity,lease_until) WHERE status='processing';
    CREATE INDEX IF NOT EXISTS tasks_claim_pending ON tasks(depth,id) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS tasks_claim_expired ON tasks(lease_until) WHERE status='processing';
    CREATE TABLE IF NOT EXISTS telemetry_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO telemetry_meta VALUES('started_at',clock_timestamp()::text) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS api_usage(bucket TIMESTAMPTZ,category TEXT,outcome TEXT,calls BIGINT NOT NULL,PRIMARY KEY(bucket,category,outcome));
    CREATE TABLE IF NOT EXISTS api_cache(path TEXT PRIMARY KEY,payload JSONB NOT NULL,expires_at TIMESTAMPTZ NOT NULL);
    CREATE TABLE IF NOT EXISTS request_budget(id INT PRIMARY KEY,next_at TIMESTAMPTZ NOT NULL);
    INSERT INTO request_budget VALUES(1,now()) ON CONFLICT DO NOTHING`;
  for(const sql of schema.split(';').filter(s=>s.trim()))await db.query(sql);
  await db.transaction(async tx=>{
    const inserted=await tx.query("INSERT INTO app_migrations VALUES('network-v1') ON CONFLICT DO NOTHING RETURNING id");
    if(!inserted.rows.length)return;
    await tx.query(`INSERT INTO task_totals SELECT job_id,kind,status,count(*) FROM tasks GROUP BY job_id,kind,status`);
    await tx.query(`CREATE OR REPLACE FUNCTION track_task_totals() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF TG_OP='UPDATE' AND OLD.status=NEW.status THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' THEN UPDATE task_totals SET total=total-1 WHERE job_id=OLD.job_id AND kind=OLD.kind AND status=OLD.status; END IF;
      INSERT INTO task_totals VALUES(NEW.job_id,NEW.kind,NEW.status,1) ON CONFLICT(job_id,kind,status) DO UPDATE SET total=task_totals.total+1;
      RETURN NEW; END $$`);
    await tx.query(`CREATE TRIGGER task_totals_changed AFTER INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION track_task_totals()`);
  });
}
export async function reserveRequest(lane='enrichment') {
  const rate=Number(process.env.SLEEPER_REQUESTS_PER_MINUTE||60);
  if(!Number.isFinite(rate)||rate<1||rate>950)throw new Error('SLEEPER_REQUESTS_PER_MINUTE must be 1–950');
  const db=await database();
  if(process.env.SLEEPER_SPLIT_BUDGET==='1'){
    const discovery=Math.min(rate,Number(process.env.SLEEPER_DISCOVERY_RPM||200));
    const laneRate=lane==='discovery'?discovery:rate-discovery;
    if(!Number.isFinite(laneRate)||laneRate<=0)throw new Error('Invalid split request budget');
    const id=lane==='discovery'?2:3;
    const reserved=await db.query(`INSERT INTO request_budget(id,next_at) VALUES($1,clock_timestamp()+($2*interval '1 millisecond'))
      ON CONFLICT(id) DO UPDATE SET next_at=greatest(request_budget.next_at,clock_timestamp())+($2*interval '1 millisecond')
      RETURNING greatest(0,extract(epoch FROM(next_at-clock_timestamp()))*1000-$2) wait_ms`,[id,60000/laneRate]);
    await new Promise(resolve=>setTimeout(resolve,Number(reserved.rows[0].wait_ms)));
  }
  const result=await db.query(`UPDATE request_budget SET next_at=greatest(next_at,clock_timestamp())+($1 * interval '1 millisecond') WHERE id=1
    RETURNING greatest(0,extract(epoch FROM (next_at-clock_timestamp()))*1000-$1) AS wait_ms`,[60000/rate]);
  await new Promise(resolve=>setTimeout(resolve,Number(result.rows[0].wait_ms)));
}
export async function networkPage({after='',limit=50,q=''}={}) {
  const pageSize=Math.max(1,Math.min(100,Number(limit)||50));
  let cursor;
  if(after){try{cursor=JSON.parse(Buffer.from(after,'base64url').toString());}catch{throw new Error('Invalid directory cursor');}
    if(!Array.isArray(cursor)||cursor.length!==2||cursor.some(x=>typeof x!=='string'))throw new Error('Invalid directory cursor');}
  const values=[],where=[];
  if(cursor){values.push(...cursor);where.push('(lower(username),id)>($1,$2)');}
  if(q){values.push(String(q).toLowerCase().replace(/[\\%_]/g,'\\$&')+'%');where.push(`lower(username) LIKE $${values.length}`);}
  values.push(pageSize+1);
  const list=await rows(`SELECT id,username,display_name FROM managers ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY lower(username),id LIMIT $${values.length}`,values);
  const more=list.length>pageSize,managers=list.slice(0,pageSize),last=managers.at(-1);
  return {managers,nextCursor:more?Buffer.from(JSON.stringify([last.username.toLowerCase(),last.id])).toString('base64url'):null};
}
