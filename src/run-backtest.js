import {writeFile} from 'node:fs/promises';
import {database,rows} from './db.js';import {backtest} from './backtest.js';
const db=await database();
try{
 const data={games:await rows('SELECT * FROM games'),leagues:await rows('SELECT * FROM leagues'),managers:await rows('SELECT id,username FROM managers WHERE id IN (SELECT a FROM games UNION SELECT b FROM games)'),memberships:await rows('SELECT * FROM memberships'),weeklyScores:await rows('SELECT * FROM weekly_scores'),brackets:await rows('SELECT * FROM brackets')};
 const report=backtest(data);await writeFile('public/backtest-v5.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await db.close();}
