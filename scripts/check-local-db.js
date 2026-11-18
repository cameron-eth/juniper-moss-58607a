import {PGlite} from '@electric-sql/pglite';
const db=new PGlite('/Users/cameron/.local/share/sleeper-rank/live',{debug:1});
try{await db.waitReady;console.log('LOCAL_DB_READY');console.log((await db.query("SELECT oid,relname,relkind FROM pg_class WHERE relfilenode=16477")).rows);}finally{await db.close();}
