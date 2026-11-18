// Bootstrap the replacement public database from the verified recovery export.
// DATABASE_URL must point to the new, empty database; never to the local crawler.
import {readFile} from 'node:fs/promises';
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is required');
const {database}=await import('../src/db.js');
const {publishRankings}=await import('../src/ranking-store.js');
const data=JSON.parse(await readFile(new URL('../public/recovery/latest.json',import.meta.url),'utf8'));
const db=await database();
try{
 const current=(await db.query("SELECT value FROM app_state WHERE key='rankings'")).rows[0]?.value;
 if(current&&current.generatedAt>data.overview.generatedAt)throw Error('Refusing to replace newer rankings');
 const managers=[...new Map(data.career.map(m=>[m.id,{id:m.id,username:m.username,display_name:m.display_name||m.username,avatar:m.avatar||null}])).values()];
 for(let i=0;i<managers.length;i+=500)await db.query(`INSERT INTO managers(id,username,display_name,avatar)
 SELECT id,username,display_name,avatar FROM jsonb_to_recordset($1::jsonb) x(id text,username text,display_name text,avatar text)
 ON CONFLICT(id) DO NOTHING`,[JSON.stringify(managers.slice(i,i+500))]);
 await db.transaction(tx=>publishRankings(tx,{generatedAt:data.overview.generatedAt,career:data.career,leagues:[]}));
 await db.query("INSERT INTO app_state VALUES('overview',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify({...data.overview,counts:{managers:managers.length,leagues:0,games:0},snapshot:false,syncedAt:new Date().toISOString(),storageMode:'serving-only',directoryImportPending:true})]);
 console.log(JSON.stringify({managers:managers.length,rankings:data.career.length,size:(await db.query('SELECT pg_size_pretty(pg_database_size(current_database())) size')).rows[0].size}));
}finally{await db.close()}
