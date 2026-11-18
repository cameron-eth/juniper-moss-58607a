import {database,rows} from './db.js';
export function endpointCategory(path){
 if(/^user\/[^/]+\/leagues\//.test(path))return 'user_seasons';
 if(/^league\/[^/]+\/users$/.test(path))return 'league_users';
 if(/^league\/[^/]+\/rosters$/.test(path))return 'rosters';
 if(/^league\/[^/]+\/matchups\//.test(path))return 'matchup_weeks';
 if(/^league\/[^/]+\/.*bracket$/.test(path))return 'brackets';
 if(path==='state/nfl')return 'nfl_state';
 return 'resolve_user';
}
export async function recordApi(path,outcome){
 const db=await database();
 await db.query(`INSERT INTO api_usage(bucket,category,outcome,calls) VALUES(date_trunc('minute',clock_timestamp()),$1,$2,1)
  ON CONFLICT(bucket,category,outcome) DO UPDATE SET calls=api_usage.calls+1`,[endpointCategory(path),outcome]);
}
export function estimate({target=1000000,mapped,discoveryCalls,membershipsPerUser,leagueSize,weeks=14,seasons=10,rpm=60,utilization=.8,expandedFraction=0}){
 const discovery= mapped>0?Math.ceil(target*discoveryCalls/mapped):null;
 const leagues=membershipsPerUser!=null&&leagueSize>0?Math.ceil(target*membershipsPerUser/leagueSize):null;
 const historyEnumeration=Math.ceil(target*Math.max(0,seasons-Math.max(0,Math.min(1,expandedFraction)))); // Complete the mapping-season scans too, where still pending.
 const performance=leagues===null?null:historyEnumeration+leagues*(1+1+weeks+1); // users, rosters, weeks, bracket; conservative no participant-cache credit.
 const timing=calls=>calls===null?null:{calls,idealDays:calls/(rpm*60*24),planningDays:calls/(rpm*60*24*utilization)};
 return {target,rpm,utilization,discovery:timing(discovery),performance:timing(performance),combined:timing(discovery===null||performance===null?null:discovery+performance),assumptions:{membershipsPerUser,leagueSize,weeks,seasons,uniqueLeagueSeasons:leagues,additionalUserSeasonCalls:historyEnumeration,performanceCallsPerLeague:weeks+3,expandedFraction,effectiveTargetManagersPerLeague:leagueSize}};
}
export async function capacityReport(){
 const year=new Date().getFullYear(),mappingSeason=year-1,seasons=year-2016;
 const baseline=(await rows("SELECT value FROM telemetry_meta WHERE key='started_at'"))[0]?.value;
 const population=(await rows(`SELECT (SELECT count(*)::int FROM managers) known_users,
  (SELECT count(DISTINCT manager_id)::int FROM league_users u JOIN leagues l ON l.id=u.league_id WHERE l.season=$1) mapped_sample,
  (SELECT count(DISTINCT league_id)::int FROM memberships) leagues_with_rosters,
  (SELECT count(DISTINCT manager_id)::int FROM memberships WHERE manager_id IS NOT NULL) users_with_roster_records,
  (SELECT count(*)::int FROM week_sync) downloaded_weeks,
  (SELECT count(*)::int FROM games) matchup_records`,[mappingSeason]))[0];
 const uniqueCache=await rows(`SELECT CASE WHEN path LIKE 'user/%/leagues/%' THEN 'user_seasons' WHEN path LIKE 'league/%/users' THEN 'league_users' WHEN path LIKE 'league/%/rosters' THEN 'rosters' WHEN path LIKE 'league/%/matchups/%' THEN 'matchup_weeks' WHEN path LIKE 'league/%/%bracket' THEN 'brackets' WHEN path='state/nfl' THEN 'nfl_state' ELSE 'resolve_user' END category,count(*)::int unique_successful_endpoints FROM api_cache GROUP BY 1`);
 const discovery=(await rows(`SELECT
  (SELECT count(*)::int FROM api_cache WHERE path LIKE $1) user_lists,
  (SELECT count(*)::int FROM api_cache c JOIN leagues l ON l.id=split_part(c.path,'/',2) WHERE c.path LIKE 'league/%/users' AND l.season=$2) participant_lists`,[`user/%/leagues/nfl/${mappingSeason}`,mappingSeason]))[0];
 // Read one row per fully enumerated user, never extrapolate unfinished season scans.
 const history=await rows(`SELECT split_part(path,'/',2) user_id,count(*)::int seasons,
  sum(jsonb_array_length(payload))::int memberships
  FROM api_cache WHERE path LIKE 'user/%/leagues/nfl/%' AND jsonb_typeof(payload)='array'
  AND split_part(path,'/',5)::int BETWEEN 2017 AND $1
  GROUP BY 1 HAVING count(DISTINCT split_part(path,'/',5))=$2`,[year,seasons]);
 const leagueSample=(await rows(`SELECT avg((raw->>'total_rosters')::numeric)::float8 league_size FROM leagues WHERE (raw->>'total_rosters') ~ '^[0-9]+$' AND (raw->>'total_rosters')::int>0`))[0];
 const weeks=(await rows(`SELECT avg((raw->'settings'->>'playoff_week_start')::int-1)::float8 weeks FROM leagues WHERE eligible=true AND (raw->'settings'->>'playoff_week_start')::int BETWEEN 2 AND 19 AND season<$1`,[year]))[0]?.weeks||14;
 const usage=await rows('SELECT category,outcome,sum(calls)::int calls FROM api_usage GROUP BY category,outcome ORDER BY category,outcome');
 const elapsed=(Date.now()-Date.parse(baseline))/60000;
 const measuredCalls=usage.filter(r=>r.outcome!=='cache_hit').reduce((s,r)=>s+r.calls,0);
 const input={mapped:population.mapped_sample,discoveryCalls:discovery.user_lists+discovery.participant_lists,membershipsPerUser:history.length?history.reduce((s,r)=>s+r.memberships,0)/history.length:null,leagueSize:12,expandedFraction:population.mapped_sample?Math.min(1,discovery.user_lists/population.mapped_sample):0,weeks:Math.ceil(weeks),seasons,rpm:Number(process.env.SLEEPER_REQUESTS_PER_MINUTE||60)};
 return {generatedAt:new Date().toISOString(),population,discoverySample:{season:mappingSeason,...discovery,callsPerMappedUser:input.mapped?input.discoveryCalls/input.mapped:null},historySample:{fullyEnumeratedUsers:history.length,meanLifetimeLeagueSeasons:input.membershipsPerUser,meanLeagueSize:leagueSample.league_size,meanRegularWeeks:weeks},telemetry:{startedAt:baseline,elapsedMinutes:elapsed,upstreamAttempts:measuredCalls,observedRequestsPerMinute:elapsed>0?measuredCalls/elapsed:null,usage},reconstructedUniqueSuccessfulEndpoints:uniqueCache,projection:estimate(input),discoverySensitivity:[1,2,4].map(multiplier=>({callsPerUserMultiplier:multiplier,...estimate({...input,discoveryCalls:input.discoveryCalls*multiplier}).discovery})),sharingSensitivity:[12,6,3].map(leagueSize=>estimate({...input,leagueSize})),performanceScenarios:[3,10,30,60].map(membershipsPerUser=>estimate({...input,membershipsPerUser,leagueSize:12,weeks:14})),caveats:['Existing cache counts are distinct successful endpoints, not historical request counts; retries and expired/refetched responses were not previously counted.','Mapping sample is one connected seed neighborhood with a changing discovery yield, not a random population sample.','The base projection assumes 12 of the target users share each league-season on average; this is an optimistic overlap assumption, not a measured fact. League participants outside the target population, empty rosters, and ownership changes reduce sharing and increase requests. See 6-way and 3-way sharing sensitivity.',
    'Career sample may be very small and biased toward active managers. Performance is downloaded once per league-season and reused across its managers.','Performance projection adds remaining user-season enumeration plus participant, roster, weekly matchup and bracket calls per unique league-season. It conservatively gives no cache credit to league participants.','One-season mapping estimate does not prove every mapped user has been expanded. Additional enumeration includes the estimated unfinished fraction of the first-season user scans, plus all remaining supported seasons.','All stage times share one request budget and are sequential-equivalent, not parallel speedups. Planning assumes 80% use of the request ceiling and continuous uptime.','NFL-state refreshes, retries, repeated metadata refreshes, postseason games and future season changes are excluded from projected calls.','Forecasts cover data collection only, not million-user ranking computation; current in-memory ranking engine is not validated at that scale.']};
}
