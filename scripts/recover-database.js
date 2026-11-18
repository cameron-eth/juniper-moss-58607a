import {spawn} from 'node:child_process';
import {PGlite} from '@electric-sql/pglite';
import {writeFile,mkdir,readFile,appendFile} from 'node:fs/promises';
const root='/Users/cameron/.local/share/sleeper-rank';
const dir=root+'/logical-recovery';
await mkdir(dir,{recursive:true});
const source=new PGlite(root+'/recovery-snapshot-2026-10-25');
await source.waitReady;
await source.exec('SET default_transaction_read_only=on; SET enable_indexscan=off; SET enable_bitmapscan=off;');
const q=s=>'"'+s.replaceAll('"','""')+'"';
const rows=async sql=>(await source.query(sql)).rows;
const tables=await rows(`SELECT c.relname, ceil(pg_relation_size(c.oid)/8192.0)::int blocks FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY (c.relname='api_cache'),c.relname`);
const columns=await rows(`SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod) type,a.attnotnull,pg_get_expr(d.adbin,d.adrelid) def FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`);
const constraints=await rows(`SELECT c.relname,con.conname,con.contype,pg_get_constraintdef(con.oid) def FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY CASE WHEN con.contype='f' THEN 1 ELSE 0 END`);
const indexes=await rows(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND indexname NOT IN(SELECT conname FROM pg_constraint WHERE contype IN('p','u','x'))`);
const funcs=await rows(`SELECT pg_get_functiondef(p.oid) def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'`);
const triggers=await rows(`SELECT pg_get_triggerdef(t.oid) def FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal`);
const seqs=await rows(`SELECT sequencename FROM pg_sequences WHERE schemaname='public'`);
for(const s of seqs) s.state=(await rows(`SELECT last_value::text,is_called FROM ${q(s.sequencename)}`))[0];
const schema={tables,columns,constraints,indexes,funcs,triggers,seqs};
await writeFile(dir+'/schema.json',JSON.stringify(schema,null,2));
await source.close();
const target=new PGlite(root+'/rebuilt'); await target.waitReady;
let progress={};try{progress=JSON.parse(await readFile(dir+'/progress.json','utf8'));}catch{}
for(const {relname:t} of tables){
 if(progress[t]!=null)continue;
 const cols=columns.filter(c=>c.relname===t);
 await target.exec(`DROP TABLE IF EXISTS ${q(t)}; CREATE TABLE ${q(t)} (${cols.map(c=>q(c.attname)+' '+c.type+(c.attnotnull?' NOT NULL':'')).join(',')});`);
 console.log('COPY',t);
 let count=0;
 for(let start=0;start<tables.find(x=>x.relname===t).blocks;start+=1024){
  const out=dir+'/chunk.json';
  await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/recovery-read-chunk.js',t,String(start),String(start+1024),out],{stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',d=>error+=d);child.on('exit',code=>code===0?resolve():reject(Error(t+' block '+start+': '+error.slice(-2000))));child.on('error',reject);});
  const chunk=JSON.parse(await readFile(out,'utf8')),batch=chunk.rows;
  if(chunk.lost.length)await appendFile(dir+'/damaged.jsonl',chunk.lost.map(x=>JSON.stringify(x)).join('\n')+'\n');
  for(let i=0;i<batch.length;i+=500)await target.query(`INSERT INTO ${q(t)} SELECT * FROM jsonb_populate_recordset(NULL::${q(t)},$1::jsonb)`,[JSON.stringify(batch.slice(i,i+500))]);
  count+=batch.length;console.log(t,count,'blocks',start+1024);
 }
 const check=(await target.query(`SELECT count(*)::int n FROM ${q(t)}`)).rows[0].n;
 if(check!==count)throw Error('Count mismatch '+t);
 progress[t]=count;await writeFile(dir+'/progress.json',JSON.stringify(progress,null,2));console.log('DONE',t,count);
}
for(const s of seqs){await target.exec(`CREATE SEQUENCE IF NOT EXISTS ${q(s.sequencename)}`);await target.query('SELECT setval($1,$2,$3)',[s.sequencename,s.state.last_value,s.state.is_called]);}
for(const c of columns.filter(c=>c.def))await target.exec(`ALTER TABLE ${q(c.relname)} ALTER COLUMN ${q(c.attname)} SET DEFAULT ${c.def}`);
for(const c of constraints)await target.exec(`ALTER TABLE ${q(c.relname)} ADD CONSTRAINT ${q(c.conname)} ${c.def}`);
for(const i of indexes)await target.exec(i.indexdef);
for(const f of funcs)await target.exec(f.def);
for(const t of triggers)await target.exec(t.def);
await target.exec('ANALYZE');
await target.close();
console.log('RECOVERY_COMPLETE',JSON.stringify(progress));
process.exit(0);
