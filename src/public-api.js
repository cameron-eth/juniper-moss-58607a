import express from 'express';
import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {database,rows} from './db.js';
import {rankingPage,managerRankings,rankingMeta,rankingTable} from './ranking-store.js';
import {networkPage} from './network.js';
export const RATE_LIMIT=60;
export async function consumeQuota(db,client,limit=RATE_LIMIT){
 const {rows:[quota]}=await db.query(`INSERT INTO public_api_limits VALUES($1,1,clock_timestamp()+interval '1 minute')
 ON CONFLICT(client) DO UPDATE SET
 hits=CASE WHEN public_api_limits.reset_at<=clock_timestamp() THEN 1 ELSE least(public_api_limits.hits+1,$2+1) END,
 reset_at=CASE WHEN public_api_limits.reset_at<=clock_timestamp() THEN clock_timestamp()+interval '1 minute' ELSE public_api_limits.reset_at END
 RETURNING hits,greatest(1,ceil(extract(epoch FROM(reset_at-clock_timestamp()))))::int retry`,[client,limit]);
 return {allowed:quota.hits<=limit,remaining:Math.max(0,limit-quota.hits),retry:quota.retry};
}
export async function apiRateLimit(req,res,next){
 res.set('Cache-Control','private, no-store');
 try{
  // Express trusts only the immediate deployment proxy, not arbitrary earlier forwarded hops.
  const ip=req.ip||req.socket.remoteAddress;
  if(!isIP(ip||''))return res.status(400).json({error:'Invalid client address'});
  const client=createHash('sha256').update(ip).digest('hex');
  const db=await database(),quota=await consumeQuota(db,client);
  res.set({'RateLimit-Limit':String(RATE_LIMIT),'RateLimit-Remaining':String(quota.remaining),'RateLimit-Reset':String(quota.retry)});
  if(Math.random()<0.01)await db.query("DELETE FROM public_api_limits WHERE reset_at<now()-interval '1 day'");
  if(!quota.allowed)return res.set('Retry-After',String(quota.retry)).status(429).json({error:'Rate limit exceeded',retryAfter:quota.retry});
  next();
 }catch(error){console.error('API quota unavailable:',error.message);res.set('Retry-After','30').status(503).json({error:'API temporarily unavailable'});}
}
const integer=(value,fallback,max)=>{
 if(value===undefined)return fallback;
 if(typeof value!=='string'||!/^\d+$/.test(value)||Number(value)>max||Number(value)<1)throw Error('Invalid pagination limit');
 return Number(value);
};
const scalar=(value,fallback='')=>{if(value===undefined)return fallback;if(typeof value!=='string'||value.length>2000)throw Error('Invalid query parameter');return value;};
export function publicCors(req,res,next){
 res.set({'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Expose-Headers':'RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After','Cache-Control':'private, no-store'});
 if(req.method==='OPTIONS')return res.status(204).end();
 if(!['GET','HEAD'].includes(req.method))return res.set('Allow','GET, HEAD, OPTIONS').status(405).json({error:'This API is read-only'});
 next();
}
export const publicApi=express.Router();
publicApi.get('/overview',async(req,res)=>{
 const value=(await rows("SELECT value FROM app_state WHERE key='overview'"))[0]?.value;
 res.json(value?{counts:value.counts,generatedAt:value.generatedAt,syncedAt:value.syncedAt,cohorts:value.cohorts}:{counts:null,generatedAt:null,syncedAt:null,cohorts:[]});
});
publicApi.get('/rankings',async(req,res,next)=>{
 try{
 const cohort=scalar(req.query.cohort,'redraft'),confidence=scalar(req.query.confidence,'all');
 if(!['redraft','dynasty'].includes(cohort)||!['all','established'].includes(confidence))throw Error('Invalid cohort or confidence');
 const after=scalar(req.query.after);if(after){try{JSON.parse(Buffer.from(after,'base64url').toString());}catch{throw Error('Invalid ranking cursor');}}
 res.json(await rankingPage({cohort,confidence,after,creators:scalar(req.query.creators,'false'),q:scalar(req.query.q),limit:integer(req.query.limit,50,100)}));
 }catch(e){next(e);}
});
publicApi.get('/rankings/by-username/:username',async(req,res)=>{
 const username=req.params.username.trim().replace(/^@/,'');
 if(!/^[a-zA-Z0-9_-]{1,80}$/.test(username))return res.status(400).json({error:'Invalid username'});
 const matches=await rows('SELECT id,username,display_name,avatar FROM managers WHERE lower(username)=lower($1) ORDER BY updated_at DESC,id LIMIT 2',[username]);
 if(!matches.length)return res.status(404).json({error:'Username not found in the discovered directory'});
 if(matches.length>1)return res.status(409).json({error:'Multiple imported profiles match this username; use manager ID'});
 const manager=matches[0],meta=await rankingMeta();
 const ratings=(await rows(`SELECT payload FROM ${rankingTable(meta,'ranking_rows')} WHERE run_id=$1 AND manager_id=$2`,[meta.runId,manager.id])).map(r=>r.payload);
 const ranks=Object.fromEntries(['redraft','dynasty'].map(cohort=>{
  const r=ratings.find(r=>r.cohort===cohort);
  return [cohort,r?{status:r.rank==null?'unranked':'ranked',rank:r.rank??null,score:r.score,scoreVersion:r.scoreVersion,achievementIndex:r.achievementIndex,confidence:r.confidence,evidence:r.evidence,games:r.games,wins:r.wins,losses:r.losses,ties:r.ties,provisional:r.provisional}:{status:'not_available',rank:null,score:null,games:null}];
 }));
 res.json({manager,ranks,generatedAt:meta.generatedAt,coverage:'Imported results; career history may be incomplete'});
});
publicApi.get('/managers',async(req,res,next)=>{
 try{const q=scalar(req.query.q);if(q.length>80)throw Error('Search is limited to 80 characters');res.json(await networkPage({q,after:scalar(req.query.after),limit:integer(req.query.limit,50,100)}));}catch(e){next(e);}
});
publicApi.get('/leagues/:id/rank',async(req,res)=>{
 const league=(await rows('SELECT id,name,season,cohort,coverage,eligible,exclusion FROM leagues WHERE id=$1',[req.params.id]))[0];
 if(!league)return res.status(404).json({error:'League not found in the discovered directory'});
 const meta=await rankingMeta();
 const rating=(await rows(`SELECT payload FROM ${rankingTable(meta,'league_ranking_rows')} WHERE run_id=$1 AND league_id=$2`,[meta.runId,league.id]))[0]?.payload;
 const ranking=rating?{status:rating.status,rank:rating.rank,population:rating.population,eligiblePopulation:rating.eligiblePopulation,minimumPopulation:rating.minimumPopulation,observedPosition:rating.observedPosition,teamCoverage:rating.teamCoverage,observedWeeks:rating.observedWeeks,scoreVersion:rating.scoreVersion,cohort:rating.cohort,season:rating.season,score:rating.score,scoreType:rating.scoreType,provisional:rating.provisional,averageOpponentRating:rating.averageRating,rankBasis:rating.rankBasis}:{status:'not_available',rank:null,score:null};
 res.json({league,ranking,generatedAt:meta.generatedAt,coverage:'Imported league results; rankings may change as coverage grows'});
});
publicApi.get('/managers/:id',async(req,res)=>{
 const manager=(await rows('SELECT id,username,display_name,avatar FROM managers WHERE id=$1',[req.params.id]))[0];
 if(!manager)return res.status(404).json({error:'Manager not found'});
 // ranked_at: when this ranking run was calculated. A rating's own updated_at is the manager
 // profile's last refresh, not the ranking's freshness.
 const meta=await rankingMeta();
 res.json({manager,generatedAt:meta.generatedAt??null,ratings:(await managerRankings(req.params.id)).map(r=>({...r,ranked_at:meta.generatedAt??null}))});
});
publicApi.use((req,res)=>res.status(404).json({error:'API endpoint not found'}));
publicApi.use((error,req,res,next)=>{
 const invalid=/^Invalid |^Search is limited/.test(error.message);
 if(!invalid)console.error('Public API:',error.message);
 res.status(invalid?400:500).json({error:invalid?error.message:'Unable to read data'});
});
