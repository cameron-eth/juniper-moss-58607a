// Cloud snapshot tables (ranking_rows, league_ranking_rows) can be LIST-partitioned by run_id.
// A run is loaded into its own partition and the previous run's partition is dropped after the
// published pointer moves: no DELETE, no dead tuples, and the table never holds a bloated copy.
// Readers keep filtering on run_id and are unaffected. Unpartitioned tables keep the old
// insert-then-DELETE behaviour, so this works before and after scripts/partition-cloud-snapshots.js.
import {createHash} from 'node:crypto';
export const snapshotTables=['ranking_rows','league_ranking_rows'];
const checkTable=table=>{if(!snapshotTables.includes(table))throw Error('Unsupported snapshot table');return table;};
export function runLiteral(runId){
 if(typeof runId!=='string'||!/^[A-Za-z0-9:.+_-]{1,64}$/.test(runId))throw Error('Invalid ranking run id');
 return `'${runId}'`;
}
export const partitionName=(table,runId)=>checkTable(table)+'_'+createHash('sha256').update(String(runId)).digest('hex').slice(0,12);
export async function isPartitioned(client,table){
 return (await client.query('SELECT relkind FROM pg_class WHERE oid=to_regclass($1)',[checkTable(table)])).rows[0]?.relkind==='p';
}
export async function runPartitions(client,table){
 return (await client.query('SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE i.inhparent=to_regclass($1)',[checkTable(table)])).rows.map(r=>r.relname);
}
// DDL on the parent waits for readers; never queue behind (and in front of) them for long.
async function ddl(client,statements){
 await client.query('BEGIN');
 try{
  await client.query("SET LOCAL lock_timeout='5s'");
  for(const sql of statements)await client.query(sql);
  await client.query('COMMIT');
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
}
export async function runPartitionExists(client,table,runId){return (await runPartitions(client,table)).includes(partitionName(table,runId));}
// Returns true when the partition was created now (any earlier progress for this run is void).
export async function ensureRunPartition(client,table,runId){
 const name=partitionName(table,runId);
 if((await runPartitions(client,table)).includes(name))return false;
 await ddl(client,[`CREATE TABLE ${name} PARTITION OF ${table} FOR VALUES IN (${runLiteral(runId)})`,`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`]);
 return true;
}
// Drops every run partition except the ones named in keep. Returns the dropped names.
export async function dropRunPartitions(client,table,keep){
 const wanted=new Set(keep.filter(Boolean).map(runId=>partitionName(table,runId)));
 const stale=(await runPartitions(client,table)).filter(name=>!wanted.has(name));
 for(const name of stale)await ddl(client,[`DROP TABLE ${name}`]);
 return stale;
}
// One-time conversion of an unpartitioned snapshot table. Readers keep working while the current
// run is copied (SHARE lock blocks only writers); the swap itself takes a brief exclusive lock.
// The old heap, including its dead tuples from earlier runs, is dropped, not vacuumed.
export async function partitionSnapshotTable(client,table){
 checkTable(table);
 if(await isPartitioned(client,table))return {table,skipped:true};
 const owner=(await client.query('SELECT pg_get_userbyid(relowner)=current_user AS ok FROM pg_class WHERE oid=to_regclass($1)',[table])).rows[0];
 if(!owner)throw Error(`${table} does not exist`);
 if(!owner.ok)throw Error(`Run as the owner of ${table}, so the sync can create and drop its partitions`);
 const next=table+'_partitioned';
 await client.query('BEGIN');
 try{
  await client.query("SET LOCAL lock_timeout='10s'");
  await client.query("SET LOCAL statement_timeout='15min'");
  await client.query(`LOCK TABLE ${table} IN SHARE MODE`);
  const runId=(await client.query("SELECT value->>'runId' AS run FROM app_state WHERE key='rankings'")).rows[0]?.run;
  if(!runId)throw Error('No published ranking run to keep');
  const indexes=(await client.query(`SELECT c.relname AS name,pg_get_indexdef(i.indexrelid) AS def,pg_get_constraintdef(con.oid) AS constraint
   FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid LEFT JOIN pg_constraint con ON con.conindid=i.indexrelid AND con.contype='p'
   WHERE i.indrelid=to_regclass($1) ORDER BY c.relname`,[table])).rows;
  const triggers=(await client.query('SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid=to_regclass($1) AND NOT tgisinternal',[table])).rows;
  await client.query(`CREATE TABLE ${next} (LIKE ${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS) PARTITION BY LIST (run_id)`);
  const part=partitionName(table,runId);
  await client.query(`CREATE TABLE ${part} PARTITION OF ${next} FOR VALUES IN (${runLiteral(runId)})`);
  const copied=(await client.query(`INSERT INTO ${part} SELECT * FROM ${table} WHERE run_id=$1`,[runId])).rowCount;
  for(const index of indexes){
   if(index.constraint)await client.query(`ALTER TABLE ${next} ADD CONSTRAINT ${index.name}_p ${index.constraint}`);
   else{
    const def=index.def.replace(/^(CREATE (?:UNIQUE )?INDEX )(\S+) ON (?:ONLY )?\S+ /,`$1${index.name}_p ON ${next} `);
    if(def===index.def)throw Error(`Unexpected index definition for ${index.name}`);
    await client.query(def);
   }
  }
  await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
  await client.query(`DROP TABLE ${table}`);
  await client.query(`ALTER TABLE ${next} RENAME TO ${table}`);
  for(const index of indexes){
   if(index.constraint)await client.query(`ALTER TABLE ${table} RENAME CONSTRAINT ${index.name}_p TO ${index.name}`);
   else await client.query(`ALTER INDEX ${index.name}_p RENAME TO ${index.name}`);
  }
  await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  await client.query(`ALTER TABLE ${part} ENABLE ROW LEVEL SECURITY`);
  // Recreated after the copy, so copying does not fire them for rows that were already published.
  for(const trigger of triggers)await client.query(trigger.def);
  await client.query('COMMIT');
  return {table,runId,partition:part,rows:copied,indexes:indexes.length,triggers:triggers.length};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
}
