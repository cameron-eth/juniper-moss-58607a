import {workOne} from './ingest.js';
import {feedRefresh} from './pipeline.js';
if(!process.env.DATABASE_URL) throw new Error('Separate workers require DATABASE_URL. Local embedded mode runs its worker in the web process.');
console.log('Discovery worker ready');
let workerTurns=0;
let lastRefreshFeed=0;
while(true) {try {if(Date.now()-lastRefreshFeed>900000){await feedRefresh();lastRefreshFeed=Date.now();}const turn=workerTurns++;if(!await workOne({preferDiscovery:turn%5===0,preferRefresh:turn%5===1})) await new Promise(r=>setTimeout(r,2000));}catch(e){console.error(e.message);await new Promise(r=>setTimeout(r,5000));}}
