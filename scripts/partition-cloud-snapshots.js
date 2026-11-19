// One-time: convert the cloud ranking_rows and league_ranking_rows to per-run partitions.
// Deploy the partition-aware cloud sync first; the old sync cannot insert a new run afterwards.
// Usage: node --env-file=.env.sync scripts/partition-cloud-snapshots.js [--apply]
import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';
import {snapshotTables,isPartitioned,partitionSnapshotTable} from '../src/cloud-snapshots.js';
if(!process.env.SYNC_DATABASE_URL)throw Error('SYNC_DATABASE_URL is required');
const client=new pg.Client(postgresOptions(process.env.SYNC_DATABASE_URL));
await client.connect();
try{
 for(const table of snapshotTables){
  const size=(await client.query("SELECT pg_size_pretty(pg_total_relation_size(to_regclass($1))) AS size",[table])).rows[0].size;
  if(!process.argv.includes('--apply')){console.log(table,size,(await isPartitioned(client,table))?'already partitioned':'would be partitioned (pass --apply)');continue;}
  const started=Date.now(),result=await partitionSnapshotTable(client,table);
  const after=(await client.query("SELECT pg_size_pretty(pg_total_relation_size(c.oid)) AS size FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE i.inhparent=to_regclass($1)",[table])).rows.map(r=>r.size);
  console.log(JSON.stringify({...result,before:size,after,seconds:(Date.now()-started)/1000}));
 }
}finally{await client.end();}
