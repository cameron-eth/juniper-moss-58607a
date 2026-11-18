import {creatorIds,creatorFor,creatorFilter} from './creators.js';
import {rows} from './db.js';
const cache=new Map();
export async function annualStandings(season,cohort,q='',creators=false){
 creators=creatorFilter(creators);
 q=q.trim().toLowerCase().replace(/^@/,'');
 const key=season+':'+cohort+':'+q+':'+creators,existing=cache.get(key);
 if(existing&&Date.now()-existing.at<300000)return existing.data;
 const minimumGames=cohort==='dynasty'?13:26;
 const managers=await rows(`WITH records AS (
 SELECT m.manager_id,l.id league_id,
 coalesce((m.raw->'settings'->>'wins')::int,0) wins,
 coalesce((m.raw->'settings'->>'losses')::int,0) losses,
 coalesce((m.raw->'settings'->>'ties')::int,0) ties
 FROM memberships m JOIN leagues l ON l.id=m.league_id
 WHERE l.season=$1 AND l.eligible=true AND m.manager_id IS NOT NULL AND ($5::text[] IS NULL OR m.manager_id=ANY($5))
 AND CASE WHEN $2='dynasty' THEN l.cohort LIKE 'Dynasty%' ELSE l.cohort LIKE 'Redraft%' OR l.cohort LIKE 'Keeper%' END
 ), totals AS (SELECT manager_id,sum(wins)::int wins,sum(losses)::int losses,sum(ties)::int ties,count(*)::int leagues FROM records GROUP BY manager_id), qualified AS (
 SELECT *,wins+losses+ties games,100.0*(wins+ties*0.5)/nullif(wins+losses+ties,0) win_pct FROM totals WHERE wins+losses+ties >= $3)
 SELECT q.*,m.username,m.display_name FROM qualified q JOIN managers m ON m.id=q.manager_id WHERE lower(m.username) LIKE $4 ORDER BY win_pct DESC,wins DESC,manager_id LIMIT 100`,[season,cohort,minimumGames,q.replace(/[\\%_]/g,'\\$&')+'%',creators?creatorIds:null]);
 const data={season,cohort,minimumGames,managers:managers.map(m=>({...m,creator:creatorFor(m.manager_id)})),provisional:true,updatedAt:new Date().toISOString()};if(cache.size>=100)cache.delete(cache.keys().next().value);cache.set(key,{at:Date.now(),data});return data;
}
