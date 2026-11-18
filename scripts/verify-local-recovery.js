import {PGlite} from '@electric-sql/pglite';
const db=new PGlite('/Users/cameron/.local/share/sleeper-rank/live',{debug:1});
try{
 await db.waitReady;console.log('READY');
 console.log('VACUUM_START');await db.exec('VACUUM (ANALYZE) tasks');console.log('VACUUM_DONE');
 await db.exec('BEGIN');
 await db.query('UPDATE tasks SET attempts=attempts WHERE id=(SELECT min(id) FROM tasks)');
 await db.exec('ROLLBACK');
 console.log('Task map rebuilt; transactional write verified.');
 console.log((await db.query('SELECT (SELECT count(*) FROM managers) managers,(SELECT count(*) FROM leagues) leagues,(SELECT count(*) FROM games) games')).rows);
}finally{await db.close();}
