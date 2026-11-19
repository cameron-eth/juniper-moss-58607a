// One-off script from the Oct 25 2026 database recovery; kept for reference.
import {PGlite} from '@electric-sql/pglite';import {readFile,writeFile} from 'node:fs/promises';import {pairMatchups} from '../../src/sleeper.js';
const root='/Users/cameron/.local/share/sleeper-rank/logical-recovery';const db=new PGlite('/Users/cameron/.local/share/sleeper-rank/rebuilt');await db.waitReady;
const candidates=(await db.query(`WITH scores AS(SELECT league_id,week,count(*) FILTER(WHERE manager_id IS NOT NULL) n FROM weekly_scores GROUP BY league_id,week), played AS(SELECT league_id,week,count(*) n FROM games GROUP BY league_id,week) SELECT s.league_id,s.week FROM scores s LEFT JOIN played p USING(league_id,week) WHERE s.n>2*coalesce(p.n,0)`)).rows;
console.log('CANDIDATE_WEEKS',candidates.length);
const missing=[];let inserted=0,checked=0;
for(const w of candidates){
 const league=(await db.query('SELECT season,cohort,raw FROM leagues WHERE id=$1',[w.league_id])).rows[0];
 if(w.week>=Number(league.raw?.settings?.playoff_week_start))continue;
 const cache=(await db.query('SELECT payload FROM api_cache WHERE path=$1',['league/'+w.league_id+'/matchups/'+w.week])).rows[0];
 if(!Array.isArray(cache?.payload)){missing.push(w);continue;}
 const owners=new Map((await db.query('SELECT roster_id,manager_id FROM memberships WHERE league_id=$1',[w.league_id])).rows.map(m=>[m.roster_id,m.manager_id]));
 const games=pairMatchups(cache.payload,owners).map(g=>({id:`${w.league_id}:${w.week}:${g.id}`,league_id:w.league_id,season:league.season,week:w.week,a:g.a,b:g.b,points_a:g.points_a,points_b:g.points_b,phase:'regular',cohort:league.cohort}));
 if(games.length)inserted+=(await db.query(`INSERT INTO games SELECT * FROM jsonb_populate_recordset(NULL::games,$1::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,[JSON.stringify(games)])).rows.length;
 if(++checked%500===0)console.log('CHECKED',checked,'RESTORED',inserted);
}
const p=JSON.parse(await readFile(root+'/progress.json','utf8'));p.games+=inserted;await writeFile(root+'/progress.json',JSON.stringify(p,null,2));await writeFile(root+'/matchup-gaps.json',JSON.stringify({checked,inserted,missing},null,2));await db.close();console.log('MATCHUP_REPAIR_COMPLETE',checked,inserted,'UNCACHED',missing.length);
