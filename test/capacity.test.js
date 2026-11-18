import {test} from 'node:test';
import assert from 'node:assert/strict';
import {estimate,endpointCategory} from '../src/capacity.js';
test('forecasts reuse league-season calls across managers and share a single rate budget',()=>{
 const e=estimate({target:1200,mapped:100,discoveryCalls:200,membershipsPerUser:12,leagueSize:12,weeks:14,seasons:10,rpm:60,expandedFraction:1});
 assert.equal(e.discovery.calls,2400);assert.equal(e.assumptions.uniqueLeagueSeasons,1200);
 assert.equal(e.performance.calls,1200*9+1200*17);
 assert.equal(e.combined.calls,e.discovery.calls+e.performance.calls);
 assert.equal(e.combined.idealDays,e.combined.calls/86400);
 assert.equal(e.combined.planningDays,e.combined.calls/(86400*.8));
});
test('missing completed historical samples produce unknown forecasts, not zero',()=>{
 const e=estimate({mapped:100,discoveryCalls:100,membershipsPerUser:null,leagueSize:12});
 assert.equal(e.performance,null);assert.equal(e.combined,null);assert.equal(e.discovery.calls,1000000);
});
test('performance includes unexpanded mapped users',()=>{
 const e=estimate({target:100,mapped:100,discoveryCalls:50,membershipsPerUser:3,leagueSize:12,seasons:10,expandedFraction:.5});
 assert.equal(e.assumptions.additionalUserSeasonCalls,950);
});
test('endpoint stages are distinct',()=>{
 assert.equal(endpointCategory('user/1/leagues/nfl/2025'),'user_seasons');assert.equal(endpointCategory('league/2/users'),'league_users');assert.equal(endpointCategory('league/2/matchups/4'),'matchup_weeks');assert.equal(endpointCategory('league/2/rosters'),'rosters');
});
