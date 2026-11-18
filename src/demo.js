// Deliberately synthetic, reproducible population. Never inserts into a populated database.
import {database,rows,putManager} from './db.js';
import {classify} from './sleeper.js';
import {compute} from './service.js';
if(!process.env.DATA_DIR&&!process.env.DATABASE_URL)process.env.DATA_DIR='data/demo';
const db=await database();
if((await rows('SELECT id FROM managers LIMIT 1')).length)throw new Error('Demo requires an empty database');
const names=['Sunday Architect','Waiver Wizard','Fourth & Forever','The Commissioner','Gridiron Theory','Red Zone Renegade','Pocket Presence','Dynasty Department','Sunday Standard','The Long Game','Route Runner','Zero RB Club','Endzone Analyst','Draft Day Dreamer','Bench Mob','Rookie Season','Flex Appeal','Two Minute Drill','Touchdown Bureau','Play Action','Bye Week Bandit','Iron Formation','Deep Ball','The Underdog'];
let seed=831;function rand(){seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;}
for(let i=0;i<names.length;i++)await putManager({user_id:`demo-${i}`,username:names[i].toLowerCase().replace(/[^a-z0-9]/g,''),display_name:names[i]});
const leagueNames=['The Sunday Syndicate','Fourth Down Society','Sunday Night Lights','The War Room','Endzone Collective','The Commissioner’s Club'];
for(const season of [2023,2024,2025])for(let index=0;index<6;index++){
  const id=`demo-league-${season}-${index}`,raw={league_id:id,name:leagueNames[index],season:String(season),sport:'nfl',season_type:'regular',status:'complete',total_rosters:12,settings:{type:0,playoff_week_start:15},scoring_settings:{rec:1,pass_td:4,rush_td:6},roster_positions:['QB','RB','RB','WR','WR','TE','FLEX','K','DEF','BN','BN','BN','BN','BN','BN']};
  const c=classify(raw),participants=Array.from({length:12},(_,j)=>(j+index*4)%24);
  await db.query('INSERT INTO leagues(id,name,season,previous_id,cohort,eligible,raw,coverage,synced_at) VALUES($1,$2,$3,$4,$5,true,$6,$7,now())',[id,raw.name,season,season>2023?`demo-league-${season-1}-${index}`:null,c.cohort,JSON.stringify(raw),'synthetic complete']);
  for(let j=0;j<12;j++)await db.query('INSERT INTO memberships VALUES($1,$2,$3,$4)',[id,j+1,`demo-${participants[j]}`,JSON.stringify({owner_id:`demo-${participants[j]}`})]);
  for(let week=1;week<=14;week++){
    const rotation=[...participants];for(let r=0;r<(week-1)%11;r++)rotation.splice(1,0,rotation.pop());
    for(let k=0;k<6;k++){
      const a=rotation[k],b=rotation[11-k],pa=Math.round((90+(24-a)*1.5+rand()*65)*100)/100,pb=Math.round((90+(24-b)*1.5+rand()*65)*100)/100;
      await db.query("INSERT INTO games VALUES($1,$2,$3,$4,$5,$6,$7,$8,'regular',$9)",[`${id}:${week}:${k}`,id,season,week,`demo-${a}`,`demo-${b}`,pa,pb,c.cohort]);
    }
  }
}
const s=await compute();console.log(`Created synthetic demo: ${names.length} managers, ${s.leagues.length} league seasons, ${s.predictions.length} games.`);await db.close();
