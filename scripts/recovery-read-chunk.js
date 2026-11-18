import {PGlite} from '@electric-sql/pglite';
import {writeFile,readFile} from 'node:fs/promises';
const [table,start,end,out]=process.argv.slice(2);
const root='/Users/cameron/.local/share/sleeper-rank/logical-recovery';
const db=new PGlite('/Users/cameron/.local/share/sleeper-rank/recovery-snapshot-2026-10-25');await db.waitReady;
await db.exec('SET default_transaction_read_only=on; SET enable_seqscan=off; SET enable_indexscan=off; SET enable_bitmapscan=off;');
const bounds=[`(${start},0)`,`(${end},0)`],lost=[];
let result;
try{result=(await db.query(`SELECT * FROM "${table}" WHERE ctid >= $1::tid AND ctid < $2::tid`,bounds)).rows;}
catch(e){
 if(!e.message.includes('toast'))throw e;
 const tids=(await db.query(`SELECT ctid::text tid FROM "${table}" WHERE ctid >= $1::tid AND ctid < $2::tid`,bounds)).rows.map(r=>r.tid);
 const schema=JSON.parse(await readFile(root+'/schema.json','utf8'));
 async function recover(ids){
  try{return (await db.query(`SELECT * FROM "${table}" WHERE ctid=ANY($1::tid[])`,[ids])).rows;}
  catch(error){if(!error.message.includes('toast'))throw error;if(ids.length>1){const mid=Math.floor(ids.length/2);return [...await recover(ids.slice(0,mid)),...await recover(ids.slice(mid))];}
   const row={},missing=[];
   for(const c of schema.columns.filter(c=>c.relname===table)){
    try{row[c.attname]=(await db.query(`SELECT "${c.attname}" v FROM "${table}" WHERE ctid=$1::tid`,[ids[0]])).rows[0].v;}
    catch(err){if(!err.message.includes('toast'))throw err;missing.push(c.attname);row[c.attname]=c.type==='jsonb'?{}:c.attnotnull?'':null;}
   }
   lost.push({table,tid:ids[0],id:row.id||row.path||row.manager_id,missing});return [row];
  }
 }
 result=await recover(tids);
}
await writeFile(out,JSON.stringify({rows:result,lost}));process.exit(0);
