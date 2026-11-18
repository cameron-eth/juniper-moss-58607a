import {PGlite} from '@electric-sql/pglite';
import {readFile,writeFile} from 'node:fs/promises';
const root='/Users/cameron/.local/share/sleeper-rank';
const expected=JSON.parse(await readFile(root+'/logical-recovery/progress.json','utf8'));
const db=new PGlite(root+'/rebuilt');await db.waitReady;
const counts={};
for(const [table,n] of Object.entries(expected)){
 const actual=(await db.query(`SELECT count(*)::int n FROM "${table}"`)).rows[0].n;
 if(actual!==n)throw Error(`${table}: expected ${n}, got ${actual}`);
 counts[table]=actual;console.log('VERIFIED',table,actual);
}
await db.exec('VACUUM (ANALYZE) tasks');
await db.exec('BEGIN');
await db.query("UPDATE tasks SET attempts=attempts WHERE id=(SELECT min(id) FROM tasks)");
await db.exec('ROLLBACK');
await db.exec('CHECKPOINT');
await db.close();
const reopened=new PGlite(root+'/rebuilt');await reopened.waitReady;
await reopened.query('SELECT 1 FROM tasks LIMIT 1');await reopened.close();
await writeFile(root+'/logical-recovery/validated.json',JSON.stringify({at:new Date().toISOString(),counts},null,2));
console.log('VALIDATED_COUNTS_WRITES_CHECKPOINT_REOPEN');
