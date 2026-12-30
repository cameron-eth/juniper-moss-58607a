import {markLeagueChanged} from './network-cache.js';
import {storeWeeklyScores} from './all-play.js';
import { randomUUID } from 'node:crypto';
import { database,rows,putManager,putManagers } from './db.js';
import { sleeper as sleeperApi,classify,completedRegularWeeks,pairMatchups } from './sleeper.js';
import {wantsBracket} from './bracket-backfill.js';
const sleeper=sleeperApi;
export async function enqueue(db,job,kind,entity,depth,source) {
  const limit=kind==='user'?job.config.maxUsers:job.config.maxLeagues;
  // Serialize budget checks within each job across PostgreSQL workers.
  await db.query('SELECT id FROM jobs WHERE id=$1 FOR UPDATE',[job.id]);
  await db.query(`INSERT INTO tasks(job_id,kind,entity,depth,source)
    SELECT $1,$2,$3,$4,$5 WHERE (SELECT coalesce(sum(total),0) FROM task_totals WHERE job_id=$1 AND kind=$2)<$6
    ON CONFLICT(job_id,kind,entity) DO NOTHING`,[job.id,kind,entity,depth,source,limit]);
}
export async function startJob(seed,config) {
  const user=await sleeper(`user/${encodeURIComponent(seed)}`);
  if(!user?.user_id) throw new Error('Sleeper username or ID was not found');
  await putManager(user);
  const db=await database(), job={id:randomUUID(),config};
  await db.transaction(async tx=>{
    await tx.query('INSERT INTO jobs(id,seed,config) VALUES($1,$2,$3)',[job.id,String(user.user_id),JSON.stringify(config)]);
    await enqueue(tx,job,'user',String(user.user_id),0,'seed');
  });
  return job.id;
}
export async function workOne({preferDiscovery=false,preferRefresh=false,lane=null,preferKind=null,jobId=null}={}) {
  const db=await database();
  const jobs=await rows(`SELECT id FROM jobs WHERE status='running'
   AND ($1::text IS NULL OR (CASE WHEN config->>'lookupName' IS NOT NULL THEN 'priority' WHEN config->>'discoveryOnly'='true' THEN 'discovery' WHEN config->>'refresh'='true' THEN 'refresh' ELSE 'enrichment' END)=$1)
   AND ($4::text IS NULL OR id=$4)
   ORDER BY CASE WHEN $3 AND config->>'refresh'='true' THEN 0 WHEN $3 THEN 1 ELSE 0 END,
   CASE WHEN $2 AND config->>'discoveryOnly'='true' THEN 0 WHEN $2 THEN 1 ELSE 0 END,
   CASE WHEN config->>'lookupName' IS NOT NULL THEN 0 ELSE 1 END,created_at,id`,[lane,preferDiscovery,preferRefresh,jobId]);
  let claimed=[];
  for(const job of jobs){
   for(const kind of preferKind?[preferKind,null]:[null]){
    const result=await db.query(`UPDATE tasks SET status='processing',attempts=attempts+1,lease_until=now()+interval '10 minutes',updated_at=now()
     WHERE id=(SELECT id FROM tasks WHERE job_id=$1 AND ($2::text IS NULL OR kind=$2)
      AND ((status='pending' AND available_at<=now()) OR (status='processing' AND lease_until<now()))
      ORDER BY depth,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,[job.id,kind]);
    claimed=result.rows;if(claimed.length)break;
   }
   if(claimed.length)break;
  }
  if(!claimed.length) {
    await db.query(`UPDATE jobs j SET status=CASE WHEN EXISTS(SELECT 1 FROM tasks WHERE job_id=j.id AND status='failed') THEN 'partial' ELSE 'complete' END
      WHERE status='running' AND NOT EXISTS(SELECT 1 FROM tasks WHERE job_id=j.id AND status IN ('pending','processing'))`);
    return false;
  }
  const t=claimed[0], job=(await rows('SELECT * FROM jobs WHERE id=$1',[t.job_id]))[0];
  const sleeper=(path,options={})=>sleeperApi(path,{...options,lane:job.config.discoveryOnly?'discovery':'enrichment'});
  const heartbeat=setInterval(()=>db.query("UPDATE tasks SET lease_until=now()+interval '10 minutes' WHERE id=$1 AND status='processing' AND attempts=$2",[t.id,t.attempts]).catch(e=>console.error('Lease renewal failed:',e.message)),30000);
  try {
    if(t.kind==='user') {
      for(const season of job.config.seasons) {
        const leagues=await sleeper(`user/${encodeURIComponent(t.entity)}/leagues/nfl/${season}`);
        if(!Array.isArray(leagues)) throw new Error('Invalid leagues response');
        for(const l of leagues) {
          const c=classify(l);
          await db.transaction(async tx=>{
            await enqueue(tx,job,'league',l.league_id,t.depth,t.entity);
            const accepted=await tx.query("SELECT id FROM tasks WHERE job_id=$1 AND kind='league' AND entity=$2",[job.id,l.league_id]);
            if(!accepted.rows.length) return;
            await tx.query(`INSERT INTO leagues(id,name,season,previous_id,cohort,eligible,exclusion,raw) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
              ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,name=excluded.name`,[l.league_id,l.name,Number(l.season),l.previous_league_id||null,c.cohort,c.eligible,c.exclusion,JSON.stringify(l)]);
            await markLeagueChanged(tx,l.league_id);
          });
        }
      }
    } else {
      const league=(await rows('SELECT * FROM leagues WHERE id=$1',[t.entity]))[0];
      // Follow explicit season links as well as the user's annual league lists.
      // Task uniqueness prevents repeated downloads and malformed lineage cycles.
      if(job.config.followHistory && league.previous_id && league.previous_id!=='0') {
        const previousId=league.previous_id;
        const scheduled=await rows("SELECT id FROM tasks WHERE job_id=$1 AND kind='league' AND entity=$2",[job.id,previousId]);
        if(!scheduled.length) {
          const cached=(await rows('SELECT raw FROM leagues WHERE id=$1',[previousId]))[0];
          const previous=cached?.raw||await sleeper(`league/${previousId}`);
          if(!previous?.league_id || String(previous.league_id)!==previousId)throw new Error('Missing previous season metadata');
          const c=classify(previous);
          await db.transaction(async tx=>{
            await enqueue(tx,job,'league',previousId,t.depth,t.entity);
            const accepted=await tx.query("SELECT id FROM tasks WHERE job_id=$1 AND kind='league' AND entity=$2",[job.id,previousId]);
            if(!accepted.rows.length)throw new Error('Career history exceeds the league limit');
            await tx.query(`INSERT INTO leagues(id,name,season,previous_id,cohort,eligible,exclusion,raw) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
              ON CONFLICT(id) DO NOTHING`,[previousId,previous.name,Number(previous.season),previous.previous_league_id||null,c.cohort,c.eligible,c.exclusion,JSON.stringify(previous)]);
            await markLeagueChanged(tx,previousId);
          });
        }
      }
      const users=await sleeper(`league/${t.entity}/users`,{refresh:job.config.refresh});
      if(!Array.isArray(users)) throw new Error('Invalid participants response');
      await putManagers(users);
      await db.query(`INSERT INTO league_users SELECT $1,value FROM jsonb_array_elements_text($2::jsonb) ON CONFLICT DO NOTHING`,[t.entity,JSON.stringify(users.filter(u=>u.user_id).map(u=>String(u.user_id)))]);
      for(const u of users.filter(u=>u.user_id)) {
        if(t.depth<job.config.depth) await db.transaction(tx=>enqueue(tx,job,'user',String(u.user_id),t.depth+1,t.entity));
      }
      if(job.config.discoveryOnly) {
        await db.query("UPDATE leagues SET coverage=CASE WHEN coverage='pending' THEN 'participants discovered' ELSE coverage END,synced_at=now() WHERE id=$1",[t.entity]);
        await markLeagueChanged(db,t.entity);
      } else {
      const rosters=await sleeper(`league/${t.entity}/rosters`,{refresh:job.config.refresh});
      if(!Array.isArray(rosters))throw new Error('Invalid rosters response');
      const ids=new Set(users.map(u=>String(u.user_id))), owners=new Map();
      for(const r of rosters) {
        // Co-owned rosters cannot be reliably attributed to one manager.
        const owner=r.owner_id&&ids.has(String(r.owner_id))&&!(r.co_owners?.length)?String(r.owner_id):null;
        if(owner) owners.set(r.roster_id,owner);
        await db.query(`INSERT INTO memberships(league_id,roster_id,manager_id,raw) VALUES($1,$2,$3,$4)
          ON CONFLICT(league_id,roster_id) DO UPDATE SET manager_id=excluded.manager_id,raw=excluded.raw
          WHERE (memberships.manager_id,memberships.raw) IS DISTINCT FROM (excluded.manager_id,excluded.raw)`,[t.entity,r.roster_id,owner,JSON.stringify(r)]);
      }
      if(league.eligible) {
        const state=await sleeper('state/nfl');
        const allWeeks=completedRegularWeeks(league.raw,state);
        const selectedWeeks=job.config.refreshWeeks?allWeeks.slice(-job.config.refreshWeeks):allWeeks;
        let players=null;
        for(const week of selectedWeeks) {
          if(!job.config.refresh && (await rows('SELECT week FROM week_sync WHERE league_id=$1 AND week=$2',[t.entity,week])).length) continue;
          const entries=await sleeper(`league/${t.entity}/matchups/${week}`,{refresh:job.config.refresh});
          if(!Array.isArray(entries)||!entries.length) throw new Error(`Missing matchup data for week ${week}`);
          if(entries.length!==rosters.length||new Set(entries.map(e=>e.roster_id)).size!==rosters.length)throw new Error(`Incomplete matchup data for week ${week}`);
          if(players===null&&entries.some(e=>e.players_points))players=await sleeper('players/nfl');
          const games=pairMatchups(entries,owners);
          await db.transaction(async tx=>{
            await tx.query('DELETE FROM weekly_scores WHERE league_id=$1 AND week=$2',[t.entity,week]);
            await storeWeeklyScores(tx,t.entity,week,entries,owners,{slots:league.raw.roster_positions,players});
            await tx.query('DELETE FROM games WHERE league_id=$1 AND week=$2',[t.entity,week]);
            for(const g of games) await tx.query(`INSERT INTO games(id,league_id,season,week,a,b,points_a,points_b,phase,cohort)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,'regular',$9)`,[`${t.entity}:${week}:${g.id}`,t.entity,league.season,week,g.a,g.b,g.points_a,g.points_b,league.cohort]);
            await tx.query('INSERT INTO week_sync VALUES($1,$2) ON CONFLICT DO NOTHING',[t.entity,week]);
            await markLeagueChanged(tx,t.entity);
          });
        }
      }
      // Titles are read from the bracket, also in leagues left out of the rating for their format.
      if(wantsBracket(league)) {
        const bracket=await sleeper(`league/${t.entity}/winners_bracket`,{refresh:job.config.refresh});
        if(Array.isArray(bracket)) await db.query('INSERT INTO brackets VALUES($1,$2) ON CONFLICT(league_id) DO UPDATE SET raw=excluded.raw',[t.entity,JSON.stringify(bracket)]);
      }
      await db.query('UPDATE leagues SET coverage=$2,synced_at=now() WHERE id=$1',[t.entity,league.eligible?(owners.size===rosters.length?'regular-season observed':'partial ownership'):'excluded']);
      await markLeagueChanged(db,t.entity);
      }
    }
    await db.query("UPDATE tasks SET status='done',lease_until=NULL,updated_at=now(),error=NULL WHERE id=$1 AND attempts=$2",[t.id,t.attempts]);
  } catch(e) {
    await db.query(`UPDATE tasks SET status=$2,error=$3,lease_until=NULL,available_at=now()+($4 * interval '1 second'),updated_at=now() WHERE id=$1 AND attempts=$5`,[t.id,t.attempts>=4?'failed':'pending',String(e.message).slice(0,500),2**t.attempts*5,t.attempts]);
  } finally {clearInterval(heartbeat);}
  await db.query(`UPDATE jobs SET status=CASE WHEN EXISTS(SELECT 1 FROM tasks WHERE job_id=$1 AND status='failed') THEN 'partial' ELSE 'complete' END
    WHERE id=$1 AND status='running' AND NOT EXISTS(SELECT 1 FROM tasks WHERE job_id=$1 AND status IN ('pending','processing'))`,[job.id]);
  return {discoveryOnly:!!job.config.discoveryOnly,kind:t.kind};
}
