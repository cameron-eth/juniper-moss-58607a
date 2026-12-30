import {test,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR='memory://';
const {database}=await import('../src/db.js');
const {backfillBrackets,wantsBracket}=await import('../src/bracket-backfill.js');
const {careerMetrics}=await import('../src/career-metrics.js');
after(async()=>(await database()).close());

const playoffs={sport:'nfl',status:'complete',total_rosters:4,settings:{playoff_week_start:15,playoff_teams:2,league_average_match:1}};
const final=[{r:1,m:1,p:1,t1:1,t2:2,w:1,l:2}];

test('a league left out of the rating for its format still wants its bracket',()=>{
 assert.equal(wantsBracket({eligible:true,raw:{}}),true,'rated leagues, as before');
 assert.equal(wantsBracket({eligible:false,raw:playoffs}),true,'median matchups: the playoffs still crown a champion');
 assert.equal(wantsBracket({eligible:false,raw:{...playoffs,settings:{playoff_week_start:0,playoff_teams:4,best_ball:1}}}),false,'no playoff start: no playoffs');
 assert.equal(wantsBracket({eligible:false,raw:{...playoffs,sport:'nba'}}),false,'not an NFL league');
});

test('completed excluded leagues get their bracket once, and the title counts',async()=>{
 const db=await database();
 const league=(id,eligible,coverage,raw)=>db.query(`INSERT INTO leagues(id,name,season,cohort,eligible,exclusion,coverage,raw) VALUES($1,$1,2024,'c',$2,$3,$4,$5)`,
  [id,eligible,eligible?null:'Median matchups are outside the initial cohort',coverage,JSON.stringify(raw)]);
 await league('median',false,'excluded',playoffs);
 await league('median-live',false,'excluded',{...playoffs,status:'in_season'});
 await league('no-playoffs',false,'excluded',{...playoffs,settings:{playoff_week_start:0,playoff_teams:0}});
 await league('rated',true,'regular-season observed',playoffs);
 await league('not-imported',false,'participants discovered',playoffs);
 await league('had-one',false,'excluded',playoffs);
 await db.query(`INSERT INTO brackets VALUES('had-one','[]')`);
 const asked=[];
 const fetch=async path=>{asked.push(path);return final;};
 assert.deepEqual(await backfillBrackets(db,{fetch}),{leagues:1,stored:1});
 assert.deepEqual(asked,['league/median/winners_bracket'],'only the completed, imported excluded league without one');
 assert.deepEqual(await backfillBrackets(db,{fetch}),{leagues:0,stored:0},'asked once');
 const raw=(await db.query(`SELECT raw FROM brackets WHERE league_id='median'`)).rows[0].raw;
 const won=careerMetrics('ann',[],[{id:'median',raw:playoffs}],[{league_id:'median',roster_id:1,manager_id:'ann'}],[{league_id:'median',raw}]);
 assert.equal(won.championships,1,'the title won in the median league counts');
 assert.equal(won.postseasonSeasons,1);
});

test('a response that is not a list is asked again later',async()=>{
 const db=await database();
 await db.query(`INSERT INTO leagues(id,name,season,cohort,eligible,exclusion,coverage,raw) VALUES('nulled','nulled',2023,'c',false,'x','excluded',$1)`,[JSON.stringify(playoffs)]);
 assert.deepEqual(await backfillBrackets(db,{fetch:async()=>null}),{leagues:1,stored:0});
 assert.deepEqual(await backfillBrackets(db,{fetch:async()=>final}),{leagues:1,stored:1});
});
