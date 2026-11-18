import {workOne} from './ingest.js';
if(!process.env.DATABASE_URL) throw new Error('Separate workers require DATABASE_URL. Local embedded mode runs its worker in the web process.');
console.log('Discovery worker ready');
let workerTurns=0;
while(true) {try {if(!await workOne({preferDiscovery:workerTurns++%5===0})) await new Promise(r=>setTimeout(r,2000));}catch(e){console.error(e.message);await new Promise(r=>setTimeout(r,5000));}}
