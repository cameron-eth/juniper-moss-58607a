import pg from 'pg';
import {postgresOptions} from '../src/postgres.js';
const db=new pg.Client({...postgresOptions(process.env.SYNC_DATABASE_URL),statement_timeout:20000});await db.connect();
console.log(JSON.stringify((await db.query("SELECT key,value FROM app_state WHERE key IN ('overview','sync_health','rankings')")).rows));
console.log(JSON.stringify((await db.query('SELECT count(*)::int managers FROM managers')).rows));await db.end();
