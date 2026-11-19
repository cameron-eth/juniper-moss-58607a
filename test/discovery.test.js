import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
process.env.SLEEPER_REQUESTS_PER_MINUTE='950';
const {database,rows}=await import('../src/db.js');
const {workOne,startJob}=await import('../src/ingest.js');
const {feedDiscovery,knownDiscoveryId}=await import('../src/pipeline.js');
const paths=[];
globalThis.fetch=async url=>{
 const path=String(url).split('/v1/')[1];paths.push(path);
 const users=[{user_id:'1',username:'known'},{user_id:'9',username:'newcomer'}];
 if(/^league\/k[12]\/users$/.test(path))return {ok:true,json:async()=>users};
 throw new Error('Unexpected fixture path '+path);
};
test('discovery covers known eligible leagues newest season first and never expands',async()=>{
 const db=await database();
 const add=(id,season,eligible,coverage)=>db.query("INSERT INTO leagues(id,name,season,cohort,eligible,raw,coverage) VALUES($1,$1,$2,'c',$3,'{}',$4)",[id,season,eligible,coverage]);
 await add('k2',2025,true,'pending');await add('k1',2026,true,'pending');await add('x',2026,false,'pending');await add('d',2026,true,'participants discovered');
 // An older crawl job that would expand; the scoped lane must leave it alone.
 await db.query("INSERT INTO jobs(id,seed,config,status) VALUES('old-crawl','someone','{\"discoveryOnly\":true,\"depth\":3}','running')");
 await db.query("INSERT INTO tasks(job_id,kind,entity,depth) VALUES('old-crawl','user','77',0)");
 await feedDiscovery();await feedDiscovery();
 assert.deepEqual((await rows('SELECT entity FROM tasks WHERE job_id=$1 ORDER BY id',[knownDiscoveryId])).map(r=>r.entity),['k1','k2']);
 assert.equal((await workOne({lane:'discovery',jobId:knownDiscoveryId})).kind,'league');
 assert.equal((await workOne({lane:'discovery',jobId:knownDiscoveryId})).kind,'league');
 assert.equal(await workOne({lane:'discovery',jobId:knownDiscoveryId}),false);
 assert.deepEqual((await rows("SELECT id,coverage FROM leagues WHERE id IN ('k1','k2') ORDER BY id")).map(r=>r.coverage),['participants discovered','participants discovered']);
 assert.equal((await rows("SELECT count(*)::int n FROM managers WHERE id='9'"))[0].n,1);
 assert.equal((await rows("SELECT count(*)::int n FROM tasks WHERE kind='user' AND job_id=$1",[knownDiscoveryId]))[0].n,0);
 assert.equal((await rows("SELECT status FROM tasks WHERE job_id='old-crawl'"))[0].status,'pending');
 assert.deepEqual(paths,['league/k1/users','league/k2/users']);
 await db.close();
});
