// One-off script from the Oct 25 2026 database recovery; kept for reference.
import {database} from '../../src/db.js';
const db=await database();
await db.query('ALTER TABLE sync_progress ADD COLUMN IF NOT EXISTS row_cursor JSONB');await db.query('ALTER TABLE sync_progress ADD COLUMN IF NOT EXISTS source_version TEXT');
await db.query('UPDATE sync_progress SET complete=false,row_offset=0,row_cursor=NULL,source_version=NULL');
await db.transaction(async tx=>{
 await tx.query("UPDATE tasks SET status='pending',lease_until=NULL,available_at=now(),error=NULL WHERE status='processing' OR (status='failed' AND (error ILIKE '%xlog%' OR error ILIKE '%read only 0%' OR error ILIKE '%Aborted%'))");
 await tx.query('TRUNCATE task_totals');await tx.query('INSERT INTO task_totals SELECT job_id,kind,status,count(*) FROM tasks GROUP BY job_id,kind,status');
 await tx.query("UPDATE jobs SET status='running' WHERE status<>'paused' AND EXISTS(SELECT 1 FROM tasks WHERE job_id=jobs.id AND status='pending')");
});
console.log(JSON.stringify((await db.query("SELECT key,value FROM app_state WHERE key='rankings'")).rows));
console.log(JSON.stringify((await db.query('SELECT cohort,count(*)::int n FROM ranking_rows GROUP BY cohort')).rows));
await db.close();console.log('WORKER_READY');
