// What to do with cloud lookup requests that already have a local job.
// - requeue: the local job no longer exists (for example after a database recovery). The request
//   goes back to 'queued' so the sync starts a fresh lookup instead of waiting forever.
// - publish: the local job ended but today's snapshot predates it. The sync computes this manager
//   and places their rows in the published run (src/cloud-sync.js publishProfile), then finishes.
// - finish: the local job ended and a ranking snapshot published after it ended is in the cloud,
//   so the user's results are visible. A job that ends while a computation is already running can
//   be reported one snapshot early, because generatedAt is stamped after the data is read.
const time=value=>value==null?NaN:new Date(value).getTime();
export function lookupActions(requests,jobs,published){
 const byId=new Map(jobs.map(job=>[job.id,job]));
 const publishedAt=time(published?.generatedAt);
 const actions=[];
 for(const request of requests){
  if(!request.local_job_id)continue;
  const job=byId.get(request.local_job_id);
  if(!job){actions.push({type:'requeue',request});continue;}
  if(job.status==='running')continue;
  const ended=Math.max(time(job.created_at)||0,time(job.finished_at)||0);
  actions.push({type:publishedAt>=ended?'finish':'publish',request,status:job.status});
 }
 return actions;
}
