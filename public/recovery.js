let snapshot;
async function load(){if(!snapshot)snapshot=fetch('/recovery/latest.json').then(r=>{if(!r.ok)throw Error('Saved rankings unavailable');return r.json()}).catch(e=>{snapshot=null;throw e});return snapshot;}
export async function recoveryRead(path){
 const data=await load(),url=new URL(path,location.origin),p=url.searchParams;
 const notice=document.querySelector('#status');if(notice){notice.hidden=false;notice.textContent=`Saved rankings from ${new Date(data.overview.generatedAt).toLocaleString()}. Live updates and rank requests are temporarily unavailable.`;}
 if(url.pathname==='/overview')return data.overview;
 if(url.pathname==='/rankings'){
  const cohort=p.get('cohort')||'redraft',q=(p.get('q')||'').trim().replace(/^@/,'').toLowerCase();
  const matches=data.career.filter(m=>m.cohort===cohort&&(p.get('confidence')!=='established'||!m.provisional)&&m.username.toLowerCase().startsWith(q));
  const offset=(p.get('after')||'').startsWith('saved:')?Number(p.get('after').slice(6))||0:0,limit=Math.min(100,Number(p.get('limit'))||50);
  return {managers:matches.slice(offset,offset+limit),total:matches.length,nextCursor:offset+limit<matches.length?'saved:'+(offset+limit):null,generatedAt:data.overview.generatedAt};
 }
 if(url.pathname==='/network/managers'){
  const q=(p.get('q')||'').trim().replace(/^@/,'').toLowerCase();
  const matches=[...new Map(data.career.filter(m=>m.username.toLowerCase().startsWith(q)).map(m=>[m.id,m])).values()];
  return {managers:matches.slice(0,8),nextCursor:null};
 }
 if(url.pathname.startsWith('/managers/')){
  const id=decodeURIComponent(url.pathname.split('/')[2]),ratings=data.career.filter(m=>m.id===id);if(!ratings.length)throw Error('This user is not in the saved rankings');
  return {manager:ratings[0],ratings,memberships:[],nextHistoryOffset:null,backfill:null};
 }
 throw Error('Live service is temporarily unavailable. Saved rankings are available on the home page.');
}
