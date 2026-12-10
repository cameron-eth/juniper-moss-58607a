// The web process's side of the ranking thread (src/ranking-worker.js): starts it on first use,
// sends it requests, and runs its SQL on this process's database connection, one transaction at a
// time. Rows pass through a page at a time; nothing is kept here.
//
// If the thread ends (for example at its heap limit), its open transaction is rolled back, the
// waiting request fails, and the next request starts a new thread.
import {Worker} from 'node:worker_threads';
import {database} from './db.js';

const requests=new Map(),sessions=new Map();
let worker=null,sequence=0;

/**
 * Heap limit of the ranking thread, in MB (RANKING_HEAP_MB, default 8192). At 3.4M games the
 * ranking keeps about 4 GB and peaks near 6 GB. A process-wide --max-old-space-size (NODE_OPTIONS,
 * or WORKER_HEAP_MB in scripts/cloud-start.js) applies to this thread as well and wins.
 */
export function rankingHeapMb(env=process.env){
 const mb=Number(env.RANKING_HEAP_MB);
 return Number.isInteger(mb)&&mb>=256?mb:8192;
}
/** The process-wide heap flag in MB, if one is set. */
export function processHeapFlagMb(args=[...process.execArgv,...String(process.env.NODE_OPTIONS||'').split(/\s+/)]){
 const found=args.map(arg=>/^--max[-_]old[-_]space[-_]size=(\d+)$/.exec(arg)).filter(Boolean).at(-1);
 return found?Number(found[1]):null;
}

function ended(thread,error){
 if(worker!==thread)return;
 worker=null;
 for(const session of sessions.values())session.reject(error);
 for(const request of requests.values())request.reject(error);
 requests.clear();
}

async function openSession(thread,id){
 try{
  const db=await database();
  await db.transaction(tx=>new Promise((resolve,reject)=>{
   sessions.set(id,{tx,resolve,reject});
   thread.postMessage({type:'session',session:id});
  }));
  thread.postMessage({type:'closed',session:id});
 }catch(error){thread.postMessage({type:'closed',session:id,error:error.message});}
 finally{sessions.delete(id);}
}

function receive(thread,message){
 if(message.type==='begin')openSession(thread,message.session);
 else if(message.type==='query'){
  const session=sessions.get(message.session);
  if(!session)return thread.postMessage({type:'error',id:message.id,error:'No open transaction'});
  session.tx.query(message.sql,message.args).then(
   result=>thread.postMessage({type:'rows',id:message.id,rows:result.rows}),
   error=>thread.postMessage({type:'error',id:message.id,error:error.message}));
 }
 else if(message.type==='end'){
  const session=sessions.get(message.session);
  if(message.commit)session?.resolve();else session?.reject(Error('Ranking transaction rolled back'));
 }
 else if(message.type==='done'||message.type==='failed'){
  const request=requests.get(message.id);
  if(!request)return;
  requests.delete(message.id);
  if(message.type==='done')request.resolve(message.result);else request.reject(Error(message.error));
  if(!requests.size)thread.unref();
 }
}

function start(){
 const flag=processHeapFlagMb();
 if(flag!==null&&flag<rankingHeapMb())console.log(`Ranking thread heap is capped at ${flag} MB by --max-old-space-size, below RANKING_HEAP_MB=${rankingHeapMb()}`);
 const thread=new Worker(new URL('./ranking-worker.js',import.meta.url),{resourceLimits:{maxOldGenerationSizeMb:rankingHeapMb()}});
 thread.on('message',message=>receive(thread,message));
 thread.on('error',error=>ended(thread,error.code==='ERR_WORKER_OUT_OF_MEMORY'?Error(`Ranking thread reached its heap limit (${Math.min(rankingHeapMb(),processHeapFlagMb()??Infinity)} MB)`):error));
 thread.on('exit',code=>ended(thread,Error(`Ranking thread exited with code ${code}`)));
 return thread;
}

/** Ask the ranking thread for {op:'compute'} or {op:'profile',managerId}; resolves with its result. */
export function rankingRequest(request){
 if(!worker)worker=start();
 const id=++sequence;
 // An idle thread does not keep the process alive; one that is working does.
 worker.ref();
 return new Promise((resolve,reject)=>{
  requests.set(id,{resolve,reject});
  worker.postMessage({type:'request',id,...request});
 });
}

/** Stop the thread (tests, shutdown). A later request starts a new one. */
export async function stopRankingThread(){
 const thread=worker;
 if(!thread)return;
 ended(thread,Error('Ranking thread stopped'));
 await thread.terminate();
}
