import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {publishRankings,rankingPage,managerRankings}=await import('../src/ranking-store.js');
const {partitionSnapshotTable,ensureRunPartition,dropRunPartitions,isPartitioned,partitionName,runLiteral}=await import('../src/cloud-snapshots.js');
const career=n=>Array.from({length:n},(_,i)=>({id:'m'+String(i).padStart(3,'0'),username:'user'+i,cohort:'redraft',rank:i+1,score:90-i/10,games:40,provisional:false}));
// The cloud sync writes snapshot rows with this statement (src/cloud-upsert.js).
const {upsertSql}=await import('../src/cloud-upsert.js');
const upsertRows=async(client,records)=>{
 const columns=(await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ranking_rows' ORDER BY ordinal_position")).rows.map(r=>r.column_name);
 const result=await client.query(upsertSql('ranking_rows',['run_id','cohort','manager_id'],columns),[JSON.stringify(records)]);
 return {rowCount:result.rows[0].changed};
};
test('run ids are validated before they reach DDL',()=>{
 assert.equal(runLiteral('2026-11-18T21:52:46.708Z'),"'2026-11-18T21:52:46.708Z'");
 assert.throws(()=>runLiteral("x'); DROP TABLE app_state; --"),/Invalid/);
 assert.throws(()=>partitionName('managers','x'),/Unsupported/);
 assert.match(partitionName('ranking_rows','one'),/^ranking_rows_[0-9a-f]{12}$/);
});
test('snapshot tables convert to per-run partitions; runs swap without DELETE',async()=>{
 const db=await database();
 const client={query:async(sql,args=[])=>{const r=await db.query(sql,args);return {...r,rowCount:r.rowCount??r.affectedRows};}};
 await db.transaction(tx=>publishRankings(tx,{generatedAt:'2026-11-18T21:52:46.708Z',career:career(120),leagues:[]}));
 const before=(await rankingPage({limit:5})).managers.map(m=>m.id);
 const indexesBefore=(await db.query("SELECT indexname FROM pg_indexes WHERE tablename='ranking_rows' ORDER BY 1")).rows.map(r=>r.indexname);

 const converted=await partitionSnapshotTable(client,'ranking_rows');
 assert.equal(converted.rows,120);assert.equal(converted.triggers,1);
 assert.equal((await partitionSnapshotTable(client,'league_ranking_rows')).rows,0);
 assert.equal(await isPartitioned(client,'ranking_rows'),true);
 assert.deepEqual((await partitionSnapshotTable(client,'ranking_rows')).skipped,true);
 assert.deepEqual((await db.query("SELECT indexname FROM pg_indexes WHERE tablename='ranking_rows' ORDER BY 1")).rows.map(r=>r.indexname),indexesBefore);
 assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE relname='ranking_rows'")).rows[0].relrowsecurity,true);
 assert.deepEqual((await rankingPage({limit:5})).managers.map(m=>m.id),before);
 assert.equal((await managerRankings('m001')).length,1);

 // Next run: own partition, loaded through the parent with the sync's upsert.
 const next='2026-11-19T12:00:00.000Z';
 assert.equal(await ensureRunPartition(client,'ranking_rows',next),true);
 assert.equal(await ensureRunPartition(client,'ranking_rows',next),false);
 const rows=career(130).map(m=>({run_id:next,cohort:m.cohort,manager_id:m.id,ranked:true,rank:m.rank,score:m.score,games:m.games,provisional:false,payload:m}));
 await upsertRows(client,rows);
 assert.equal((await upsertRows(client,rows)).rowCount,0);
 // The activity trigger moved to the partitioned parent and fires for newly ranked managers.
 assert.equal((await db.query("SELECT count(*)::int n FROM ranking_activity WHERE manager_id='m125' AND published_at IS NOT NULL")).rows[0].n,1);
 // Old run stays readable until the pointer moves; then its partition is dropped.
 assert.deepEqual(await dropRunPartitions(client,'ranking_rows',['2026-11-18T21:52:46.708Z',next]),[]);
 await db.query("UPDATE app_state SET value=jsonb_set(jsonb_set(value,'{runId}',to_jsonb($1::text)),'{counts,redraft}','130') WHERE key='rankings'",[next]);
 assert.deepEqual(await dropRunPartitions(client,'ranking_rows',[next]),[partitionName('ranking_rows','2026-11-18T21:52:46.708Z')]);
 assert.equal((await db.query('SELECT count(*)::int n FROM ranking_rows')).rows[0].n,130);
 const page=await rankingPage({limit:100});assert.equal(page.total,130);assert.equal(page.managers.length,100);assert.ok(page.nextCursor);
 await assert.rejects(upsertRows(client,[{...rows[0],run_id:'unpublished'}]),/partition/);
 await db.close();
});
