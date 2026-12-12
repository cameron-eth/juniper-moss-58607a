// The ranking thread. Started once by the web process (src/ranking-thread.js) and kept:
//
// - It reads its own data, through the web process's database connection, a page at a time
//   (src/ranking-data.js). Nothing large is handed over as workerData or sent back, so the history
//   is in memory once, here, and not also in the web process.
// - It keeps the game network between calculations (src/network-cache.js), for profile lookups.
// - A full ranking is published from here, 500 rows at a time; the web process gets a summary.
// - Its heap has its own limit (RANKING_HEAP_MB): running out ends this thread and fails that one
//   calculation, not the worker process.
//
// Messages to the web process: begin/query/end (a transaction and its statements), done/failed (a
// request's outcome). From it: request, session/closed (transaction opened/ended), rows/error.
//
// Given rows as workerData (tests, one-off scripts) it calculates once and posts the result.
import {parentPort,workerData} from 'node:worker_threads';
import v8 from 'node:v8';
import os from 'node:os';
import {calculate} from './ranking-calc.js';

if(workerData?.games)parentPort.postMessage(calculate(workerData));
else await serve();

async function serve(){
 const {createNetworkCache}=await import('./network-cache.js');
 const {pagedQuery,readNetwork,readManager,internGame,internLeague}=await import('./ranking-data.js');
 const {publishRankings}=await import('./ranking-store.js');
 const cache=createNetworkCache({game:internGame,league:internLeague});
 const waiting=new Map();
 let sequence=0;
 const reply=key=>new Promise((resolve,reject)=>waiting.set(key,{resolve,reject}));
 const settle=(key,error,value)=>{const w=waiting.get(key);if(!w)return;waiting.delete(key);if(error)w.reject(Error(error));else w.resolve(value);};

 // One transaction on the web process's connection; fn receives query(sql,args) with each().
 async function transaction(fn){
  const session=++sequence;
  const opened=reply('session:'+session),closed=reply('closed:'+session);
  closed.catch(()=>{});
  parentPort.postMessage({type:'begin',session});
  const unopened=closed.then(()=>{throw Error('Transaction did not open');});
  unopened.catch(()=>{});
  try{await Promise.race([opened,unopened]);}finally{waiting.delete('session:'+session);}
  let result;
  try{
   result=await fn(pagedQuery((sql,args)=>{
    const id=++sequence,rows=reply('rows:'+id);
    parentPort.postMessage({type:'query',session,id,sql,args});
    return rows;
   }));
  }catch(error){
   parentPort.postMessage({type:'end',session,commit:false});
   await closed.catch(()=>{});
   throw error;
  }
  parentPort.postMessage({type:'end',session,commit:true});
  await closed;
  return result;
 }

 const megabytes=bytes=>Math.round(bytes/1048576);
 const memory=()=>({heapMb:megabytes(v8.getHeapStatistics().used_heap_size),rssMb:megabytes(process.memoryUsage.rss()),peakRssMb:Math.round(process.resourceUsage().maxRSS/1024)});

 async function computeAll(){
  const started=Date.now(),stages=[];
  const stage=name=>{const m={stage:name,seconds:Math.round((Date.now()-started)/1000),...memory()};stages.push(m);console.log(`Ranking ${name}: ${m.seconds}s, ranking heap ${m.heapMb} MB, process RSS ${m.rssMb} MB (peak ${m.peakRssMb} MB of ${megabytes(os.totalmem())} MB)`);};
  let data=await transaction(query=>readNetwork(query,cache));
  const rows={games:data.games.length,managers:data.managers.length,leagues:data.leagues.length,memberships:data.memberships.length,weeklyScores:data.weeklyScores.length,brackets:data.brackets.length,known:data.known.length};
  stage('read');
  let result=calculate(data,{stage,lean:true});
  data=null;
  await publishRankings({transaction:fn=>transaction(query=>fn({query}))},result);
  const summary={generatedAt:result.generatedAt,algorithmVersion:result.algorithmVersion,rows,
   managers:result.managers.length,leagues:result.leagues.length,predictions:result.predictionCount,career:result.career.length};
  result=null;
  stage('published');
  return {...summary,stages,memory:memory()};
 }

 const computeOne=async managerId=>calculate(await transaction(query=>readManager(query,cache,managerId)),{lean:true});

 let queue=Promise.resolve();
 parentPort.on('message',message=>{
  if(message.type==='request'){
   // One calculation at a time: they share the network held here.
   queue=queue.then(async()=>{
    try{parentPort.postMessage({type:'done',id:message.id,result:message.op==='compute'?await computeAll():await computeOne(message.managerId)});}
    catch(error){parentPort.postMessage({type:'failed',id:message.id,error:error.message});}
   });
  }
  else if(message.type==='session')settle('session:'+message.session);
  else if(message.type==='closed')settle('closed:'+message.session,message.error);
  else if(message.type==='rows')settle('rows:'+message.id,null,{rows:message.rows});
  else if(message.type==='error')settle('rows:'+message.id,message.error);
 });
}
