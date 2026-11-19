// One-off script from the Oct 25 2026 database recovery; kept for reference.
import {PGlite} from '@electric-sql/pglite';import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';import {postgresOptions} from '../../src/postgres.js';import {classify} from '../../src/sleeper.js';
const root='/Users/cameron/.local/share/sleeper-rank/logical-recovery';
const missing=JSON.parse(await readFile(root+'/missing-references.json','utf8'));
const db=new PGlite('/Users/cameron/.local/share/sleeper-rank/rebuilt');await db.waitReady;
const remote=new pg.Client({...postgresOptions(process.env.SYNC_DATABASE_URL),statement_timeout:20000});await remote.connect();
const wantedManagers=new Set(missing.managers.map(x=>x.id)),wantedLeagues=new Set(missing.leagues.map(x=>x.id));
async function putManager(m){const id=m.id||m.user_id;if(!id||!wantedManagers.has(id))return;await db.query('INSERT INTO managers(id,username,display_name,avatar) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[id,m.username||m.display_name||id,m.display_name||null,m.avatar||null]);wantedManagers.delete(id);}
async function putLeague(l){if(!l?.league_id||!wantedLeagues.has(l.league_id))return;const c=classify(l);await db.query('INSERT INTO leagues(id,name,season,previous_id,cohort,eligible,exclusion,raw,coverage) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING',[l.league_id,l.name||l.league_id,Number(l.season),l.previous_league_id||null,c.cohort,c.eligible,c.exclusion,JSON.stringify(l),'pending']);wantedLeagues.delete(l.league_id);}
for(let i=0;i<missing.managers.length;i+=500){const rows=(await remote.query('SELECT * FROM managers WHERE id=ANY($1::text[])',[missing.managers.slice(i,i+500).map(x=>x.id)])).rows;for(const row of rows)await putManager(row);}
console.log('AFTER_CLOUD',wantedManagers.size,wantedLeagues.size);await remote.end();
for(const id of [...wantedLeagues]){const r=(await db.query('SELECT payload FROM api_cache WHERE path=$1',['league/'+id])).rows[0];if(r)await putLeague(r.payload);}
console.log('AFTER_DIRECT_CACHE',wantedManagers.size,wantedLeagues.size);
for(const kind of ['users','leagues']){
 let after='';while((kind==='users'?wantedManagers:wantedLeagues).size){
  const rows=(await db.query(`SELECT path,payload FROM api_cache WHERE path>$1 AND path LIKE $2 ORDER BY path LIMIT 100`,[after,kind==='users'?'league/%/users':'user/%/leagues/nfl/%'])).rows;if(!rows.length)break;
  for(const r of rows){if(Array.isArray(r.payload))for(const item of r.payload)await (kind==='users'?putManager:putLeague)(item);}after=rows.at(-1).path;
 }
 console.log('AFTER_LIST_CACHE',kind,wantedManagers.size,wantedLeagues.size);
}
for(const [type,ids,save] of [['user',wantedManagers,putManager],['league',wantedLeagues,putLeague]])for(const id of [...ids]){
 const response=await fetch('https://api.sleeper.app/v1/'+type+'/'+id,{signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error(type+' '+id+' HTTP '+response.status);await save(await response.json());console.log('FETCHED',type,id);await new Promise(r=>setTimeout(r,500));
}
const damaged=[...new Set((await readFile(root+'/damaged.jsonl','utf8')).trim().split('\n').map(JSON.parse).filter(x=>x.table==='leagues').map(x=>x.id))];
for(const id of damaged){const l=JSON.parse(await readFile(root+'/league-repairs/'+id+'.json','utf8'));await db.query('UPDATE leagues SET raw=$2 WHERE id=$1',[id,JSON.stringify(l)]);}
if(wantedManagers.size||wantedLeagues.size)throw Error('Unresolved references');
const progress=JSON.parse(await readFile(root+'/progress.json','utf8'));progress.managers+=missing.managers.length;progress.leagues+=missing.leagues.length;await writeFile(root+'/progress.json',JSON.stringify(progress,null,2));
await db.close();console.log('REFERENCES_RESTORED',missing.managers.length,missing.leagues.length,'RESPONSES_REPAIRED',damaged.length);
