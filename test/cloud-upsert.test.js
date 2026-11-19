import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database,putManagers,rows}=await import('../src/db.js');
const {upsertSql}=await import('../src/cloud-upsert.js');
const run=async(db,sql,records)=>(await db.query(sql,[JSON.stringify(records)])).rows[0]?.changed;
test('identifiers are validated',()=>{
 assert.throws(()=>upsertSql('t;drop',['id'],['id']),/identifier/);
 assert.match(upsertSql('week_sync',['league_id','week'],['league_id','week']),/DO NOTHING/);
});
test('unchanged rows are neither rewritten nor locked; changes and new rows are written',async()=>{
 const db=await database();
 await db.query('CREATE TABLE sync_t(id text PRIMARY KEY,name text,n int)');
 const sql=upsertSql('sync_t',['id'],['id','name','n']);
 assert.equal(await run(db,sql,[{id:'a',name:'A',n:1},{id:'b',name:'B',n:2}]),2);
 await db.query('BEGIN');
 assert.equal(await run(db,sql,[{id:'a',name:'A',n:1},{id:'b',name:'B',n:2}]),0);
 assert.deepEqual((await db.query("SELECT xmax::text x FROM sync_t ORDER BY id")).rows.map(r=>r.x),['0','0']);
 await db.query('ROLLBACK');
 // The statement this replaces locks unchanged rows (xmax set) even though it writes nothing.
 await db.query('BEGIN');
 await db.query(`INSERT INTO sync_t SELECT * FROM jsonb_populate_recordset(NULL::sync_t,$1::jsonb) ON CONFLICT(id) DO UPDATE SET name=excluded.name,n=excluded.n WHERE to_jsonb(sync_t) IS DISTINCT FROM to_jsonb(excluded)`,[JSON.stringify([{id:'a',name:'A',n:1}])]);
 assert.notEqual((await db.query("SELECT xmax::text x FROM sync_t WHERE id='a'")).rows[0].x,'0');
 await db.query('ROLLBACK');
 assert.equal(await run(db,sql,[{id:'a',name:'A',n:1},{id:'b',name:'B2',n:2},{id:'c',name:'C',n:3}]),2);
 assert.deepEqual((await db.query('SELECT id,name FROM sync_t ORDER BY id')).rows,[{id:'a',name:'A'},{id:'b',name:'B2'},{id:'c',name:'C'}]);
 const parents=upsertSql('sync_t',['id'],['id','name','n'],{insertOnly:true});
 assert.equal(await run(db,parents,[{id:'c',name:'changed',n:9},{id:'d',name:'D',n:4}]),1);
 assert.equal((await db.query("SELECT name FROM sync_t WHERE id='c'")).rows[0].name,'C');
});
test('re-seeing an unchanged manager writes nothing locally',async()=>{
 await putManagers([{user_id:'42',username:'cam',display_name:'Cam',avatar:'x'}]);
 const first=(await rows("SELECT updated_at,xmin::text FROM managers WHERE id='42'"))[0];
 await putManagers([{user_id:'42',username:'cam',display_name:'Cam',avatar:'x'}]);
 const second=(await rows("SELECT updated_at,xmin::text FROM managers WHERE id='42'"))[0];
 assert.deepEqual(second,first);
 await putManagers([{user_id:'42',username:'cam2',display_name:'Cam',avatar:'x'}]);
 assert.equal((await rows("SELECT username FROM managers WHERE id='42'"))[0].username,'cam2');
 await (await database()).close();
});
