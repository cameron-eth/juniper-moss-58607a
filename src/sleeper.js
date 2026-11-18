import {recordApi} from './capacity.js';
import { createHash } from 'node:crypto';
import {reserveRequest} from './network.js';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const pending=new Map();

// Cache public discovery metadata for one day. Live NFL state gets a five-minute TTL.
export function sleeper(path,{refresh=false,lane='enrichment'}={}) {
  const key=`${refresh}:${path}`;
  if(pending.has(key))return pending.get(key);
  const result=(async()=>{
    const {database}=await import('./db.js');const db=await database();
    if(!refresh){const cached=await db.query('SELECT payload FROM api_cache WHERE path=$1 AND expires_at>now()',[path]);if(cached.rows.length){await recordApi(path,'cache_hit');return cached.rows[0].payload;}}
    for(let attempt=0;attempt<4;attempt++) {
      await reserveRequest(lane);
      let response;
      try {response=await fetch(`https://api.sleeper.app/v1/${path}`,{signal:AbortSignal.timeout(20000)});}
      catch(error){await recordApi(path,'network_error');if(attempt===3)throw error;await pause(2000*2**attempt);continue;}
      await recordApi(path,response.ok?'success':String(response.status));
      if(response.ok){const payload=await response.json();
        if(payload!==null)await db.query(`INSERT INTO api_cache VALUES($1,$2,now()+($3*interval '1 second'))
          ON CONFLICT(path) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at`,[path,JSON.stringify(payload),path==='state/nfl'?300:86400]);
        return payload;
      }
      if(response.status!==429 && response.status<500)throw new Error(`Sleeper returned ${response.status}`);
      const header=response.headers.get('retry-after');
      const parsed=Number(header);
      const retry=header?(Number.isFinite(parsed)?parsed*1000:Math.max(0,Date.parse(header)-Date.now())):0;
      const delay=Math.max(Number.isFinite(retry)?retry:0,response.status===429?60000:2000*2**attempt);
      // Global cooldown also applies to other processes using this database.
      await db.query(`UPDATE request_budget SET next_at=greatest(next_at,clock_timestamp()+($1*interval '1 millisecond')) WHERE id=1`,[delay]);
    }
    throw new Error('Sleeper unavailable after four attempts');
  })();
  pending.set(key,result);result.finally(()=>pending.delete(key)).catch(()=>{});return result;
}
export function classify(l) {
  const s=l.settings||{}, scoring=l.scoring_settings||{}, positions=l.roster_positions||[];
  let exclusion=null;
  if(l.sport!=='nfl'||l.season_type!=='regular') exclusion='Only regular NFL league seasons are supported';
  else if(s.best_ball) exclusion='Best ball is outside the initial cohort';
  else if(s.league_average_match) exclusion='Median matchups are outside the initial cohort';
  else if(!s.playoff_week_start || !positions.length || !Object.keys(scoring).length) exclusion='Missing format metadata';
  else if(![0,1,2].includes(s.type)) exclusion='Unknown league type';
  const scoringSorted=Object.fromEntries(Object.entries(scoring).sort(([a],[b])=>a.localeCompare(b)));
  const signature=JSON.stringify({scoring:scoringSorted,positions:[...positions].sort(),size:l.total_rosters,type:s.type});
  const hash=createHash('sha256').update(signature).digest('hex').slice(0,12);
  const mode=['Redraft','Keeper','Dynasty'][s.type]||'Unknown';
  const ppr=Number(scoring.rec||0);
  return {eligible:!exclusion,exclusion,cohort:`${mode} · ${positions.includes('SUPER_FLEX')?'SF':'1QB'} · ${ppr} PPR · ${l.total_rosters} teams · ${hash}`};
}
export function completedRegularWeeks(league,state) {
  const playoff=Number(league.settings?.playoff_week_start);
  if(!Number.isInteger(playoff)||playoff<2||playoff>19) return [];
  const season=Number(league.season), current=Number(state.season);
  if(season>current) return [];
  const last=season<current||league.status==='complete'?playoff-1:
    state.season_type==='post'?playoff-1:state.season_type==='regular'?Math.min(playoff-1,Number(state.week)-1):0;
  return Array.from({length:Math.max(0,last)},(_,i)=>i+1);
}
export function pairMatchups(entries,owners) {
  const groups=new Map();
  for(const e of entries) if(e.matchup_id!=null) {
    const key=String(e.matchup_id); if(!groups.has(key)) groups.set(key,[]); groups.get(key).push(e);
  }
  const games=[];
  for(const [id,pair] of groups) {
    if(pair.length!==2) continue;
    const [a,b]=pair, oa=owners.get(a.roster_id),ob=owners.get(b.roster_id);
    const pa=a.custom_points??a.points,pb=b.custom_points??b.points;
    if(!oa||!ob||oa===ob||typeof pa!=='number'||typeof pb!=='number'||!Number.isFinite(pa)||!Number.isFinite(pb)) continue;
    games.push({id,a:oa,b:ob,points_a:pa,points_b:pb});
  }
  return games;
}
