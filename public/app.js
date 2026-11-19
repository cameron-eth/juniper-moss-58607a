import {metricHelp} from './metric-help.js';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const helpLabel=(label,key=label)=>`${esc(label)} <button type="button" class="metric-help" data-tip="${esc(key)}" aria-label="About ${esc(label||key)}"><img class="ui-icon" src="/icons/info.svg" alt="" aria-hidden="true" width="18" height="18"></button>`;
function careerStats(s){
 const number=(value,digits=0)=>value==null?'Unknown':Number(value).toLocaleString(undefined,{minimumFractionDigits:digits,maximumFractionDigits:digits});
 const titleWeight=s.breakdown?.find(b=>b.key==='championships')?.weight??0;
 const card=(label,value,key=label)=>`<div class="career-stat"><dt>${metricHelp[key]?helpLabel(label,key):esc(label)}</dt><dd>${esc(value)}</dd></div>`;
 return `<section class="career-summary" aria-label="Career achievements and scoring"><h3>Career achievements &amp; scoring</h3>
 <div class="career-stat-group"><h4>Achievements</h4><dl class="career-stat-grid">${card('Championships',number(s.championships))}${card('Playoff appearances',number(s.playoffAppearances))}${card('Achievement index',number(s.achievementIndex,1)+(s.achievementIndex==null?'':' / 100'))}</dl><p>${number(s.postseasonSeasons)} league-seasons with verified postseason results. Championship rate contributes ${titleWeight}% of your Sleeper score. Playoff appearances count toward the separate achievement index.</p></div>
 <div class="career-stat-group"><h4>Against the whole league</h4><dl class="career-stat-grid two-columns">${card('All-play record',s.allPlayWins==null?'Unknown':`${number(s.allPlayWins)}–${number(s.allPlayLosses)}–${number(s.allPlayTies)}`,'All-play W–L–T')}${card('All-play win rate',number(s.allPlayWinPct,1)+(s.allPlayWinPct==null?'':'%'),'All-play %')}</dl><p>Record shown as wins, losses and ties. ${number(s.allPlayComparisons)} comparisons across ${number(s.allPlayWeeks)} imported league-weeks.</p></div>
 ${s.scoreVersion==='career-v8'?`<div class="career-stat-group"><h4>Skill signals</h4><dl class="career-stat-grid">${card('Normalized scoring',number(s.normalizedScoring,1))}${card('Schedule-adjusted performance',number(s.scheduleAdjustedPerformance,1))}${card('MaxPF efficiency',number(s.maxPfEfficiency,1)+(s.maxPfEfficiency==null?'':'%'))}</dl><p>Lineup efficiency uses ${number(s.maxPfWeeks)} complete lineup weeks. Missing MaxPF evidence can withhold a rank.</p></div>`:''}
 <div class="career-stat-group"><h4>Points and margins</h4><dl class="career-stat-grid">${card('Points for',number(s.pointsFor,2),'PF')}${card('Points against',number(s.pointsAgainst,2),'PA')}${card('PF / PA',number(s.pfPaRatio,3)+(s.pfPaRatio==null?'':'×'))}${card('Average margin',number(s.averageMargin,2))}${card('Average winning margin',number(s.averageVictoryMargin,2),'Average margin in wins')}</dl><p>Based on ${number(s.marginGames)} imported eligible regular-season matchups.</p></div></section>`;
}
function decorateMetrics(root=document){
 for(const el of root.querySelectorAll('th, .method-table h3, .profile-stats small, .breakdown-row > span, .chip')){
  if(el.querySelector('.metric-help'))continue;
  const label=el.childNodes[0]?.textContent.trim();
  if(metricHelp[label])el.insertAdjacentHTML('beforeend',helpLabel('',label));
 }
}
const colors=['#60a5fa','#94a3b8','#fb923c','#4ade80','#2dd4bf','#38bdf8','#facc15','#f472b6','#a3e635','#596b94'];
const labelsV8={winning:'Winning',quality:'Quality wins',schedule:'Schedule-adjusted performance',scoring:'Normalized scoring',lineup:'MaxPF efficiency',consistency:'Consistency',league:'League strength',championships:'Championships',playoffs:'Playoff appearances',margin:'Scoring margin',pfpa:'PF / PA'};
const labels={...labelsV8,schedule:'Opponents',scoring:'All-play performance'};
let rankingCursors=[''],rankingPageIndex=0,nextRankingCursor=null,chartManagers=[],rankingRequest=0;
let managers=[],overview,lookupTimer,searchVersion=0,profileTimer,activeProfile;
async function api(path,options){if(new URL(path,location.origin).searchParams.get('after')?.startsWith('saved:'))return (await import('/recovery.js')).recoveryRead(path);const r=await fetch('/api'+path,options);if(r.status===503&&(!options?.method||options.method==='GET'))return (await import('/recovery.js')).recoveryRead(path);const data=await r.json();if(!r.ok)throw new Error(data.error||'Unable to complete request');return data;}
function status(text){$('#status').hidden=false;$('#status').textContent=text;}
function emptyChart(title,copy){return `<div class="empty-chart"><strong>${title}</strong><p>${copy}</p></div>`;}
async function refresh(){
 overview=await api('/overview');$('#population').textContent=overview.counts.managers.toLocaleString();$('#league-count').textContent=overview.counts.leagues.toLocaleString();
 if(overview.demo)status('Demo dataset · All managers and results shown are synthetic.');
 if(rankingPageIndex===0)await rankings();
}
const careerHeading=$('#leaderboard thead').innerHTML;
const yearSelect=$('#ranking-year');
for(let year=new Date().getFullYear();year>=2017;year--)yearSelect.add(new Option(String(year),String(year)));
async function annualRankings(request){
 const data=await api('/annual?'+new URLSearchParams({season:yearSelect.value,cohort:document.querySelector('input[name=cohort]:checked').value,q:$('#ranking-search').value,creators:String($('#creators')?.checked||false)}));
 if(request!==rankingRequest)return;
 nextRankingCursor=null;$('#previous-results').disabled=true;$('#next-results').disabled=true;
 $('#results-page').textContent='Up to 100 managers';
 $('#leaderboard thead').innerHTML='<tr><th>Position</th><th>Manager</th><th>Record</th><th>Win %</th><th>Leagues</th></tr>';
 $('#ranking-count').textContent=`${data.managers.length} shown · ${data.season}`;
 $('#ranking-rows').innerHTML=data.managers.map((m,i)=>`<tr><td>${i+1}</td><td><button data-manager="${esc(m.manager_id)}">${esc(m.creator?.name||m.display_name||m.username)}</button><small>@${esc(m.username)}${m.creator?' · '+esc(m.creator.organization):''}</small>${m.creator?`<a class="creator-source" href="${esc(m.creator.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Public account attribution for ${esc(m.creator.name)}">Account source</a>`:''}</td><td>${m.wins}–${m.losses}–${m.ties}</td><td>${Number(m.win_pct).toFixed(1)}%</td><td>${m.leagues}</td></tr>`).join('')||'<tr><td colspan="5" class="empty-table">No qualifying records found for this year.</td></tr>';
}
async function rankings(){
 const request=++rankingRequest;
 const annual=yearSelect.value!=='career';
 $('#confidence').disabled=annual;
 $('#year-note').hidden=!annual;
 $('#year-note').textContent='Provisional yearly standings: win rate, then wins. Imported regular-season records only; 26 games for Redraft / Keeper, 13 for Dynasty. Full-season completion is not verified here. Profiles show career totals.';
 if(annual)return annualRankings(request);
 $('#leaderboard thead').innerHTML=careerHeading;
 decorateMetrics($('#leaderboard'));

 const data=await api('/rankings?'+new URLSearchParams({cohort:document.querySelector('input[name=cohort]:checked').value,confidence:$('#confidence').checked?'established':'all',q:$('#ranking-search').value,creators:String($('#creators')?.checked||false),limit:'50',after:rankingCursors[rankingPageIndex]||''}));
 if(request!==rankingRequest)return;
 if(data.reset){rankingCursors=[''];rankingPageIndex=0;return rankings();}
 nextRankingCursor=data.nextCursor;
 $('#previous-results').disabled=rankingPageIndex===0;$('#next-results').disabled=!nextRankingCursor;
 $('#results-page').textContent=`Page ${rankingPageIndex+1} · 50 per page`;
 managers=data.managers.sort((a,b)=>{
  const rankedA=a.rank!=null,rankedB=b.rank!=null;
  if(rankedA!==rankedB)return rankedA?-1:1;
  return (rankedA?a.rank-b.rank:(b.score??-1)-(a.score??-1))||a.id.localeCompare(b.id);
 });
 $('#ranking-count').textContent=`${managers.length.toLocaleString()} shown · ${data.total.toLocaleString()} ${$('#ranking-search').value.trim()?'matching usernames':'in group'}`;
 $('#ranking-rows').innerHTML=managers.length?managers.slice(0,100).map(m=>`<tr><td>${m.rank??'—'}</td><td><button data-manager="${esc(m.id)}">${esc(m.creator?.name||m.display_name||m.username)}</button><small>@${esc(m.username)}${m.creator?' · '+esc(m.creator.organization):''}</small>${m.creator?`<a class="creator-source" href="${esc(m.creator.sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Public account attribution for ${esc(m.creator.name)}">Account source</a>`:''}</td><td class="highlight">${m.score===null?'—':m.score.toFixed(1)}</td><td>${m.wins}–${m.losses}–${m.ties}</td><td>${m.winPct.toFixed(1)}%</td><td>${m.allPlayWins==null?'—':`${m.allPlayWins}–${m.allPlayLosses}–${m.allPlayTies}`}</td><td>${m.allPlayWinPct?.toFixed(1)??'—'}${m.allPlayWinPct==null?'':'%'}</td><td>${m.qualityWins}</td><td>${m.championships??"—"}</td><td>${m.playoffAppearances??"—"}</td><td>${m.pfPaRatio?.toFixed(2)??"—"}</td><td>${m.averageMargin?.toFixed(1)??"—"}</td><td>${m.averageVictoryMargin?.toFixed(1)??"—"}</td><td>${m.leagueCount} / ${m.seasonCount}</td><td>${m.evidence?.confidenceLabel??'limited'}<small>${m.confidence}% evidence</small></td><td>${m.averageLeagueStrength==null?'—':m.averageLeagueStrength.toFixed(1)}</td><td class="standing">${!m.qualified?(m.qualificationRule==='full-season'?'Unranked · Full dynasty season needed · ':`Unranked · ${m.games}/${m.minimumGames} games · `):m.coreReady===false?'Unranked · Core coverage incomplete · ':m.provisional?'Provisional · ':''}${m.recordLeagueCount}/${m.leagueCount} known league records · Partial history</td></tr>`).join(''):`<tr><td colspan="17" class="empty-table">${$('#ranking-search').value.trim()?'No matching usernames in this group. Try another name or format, or <a href="/get-my-rank">get your rank</a>.':'The network is growing. Search your name above to bring in your results.'}</td></tr>`;
 if(rankingPageIndex===0)chartManagers=managers;

}
async function search(){
 const version=++searchVersion,name=$('#search').value.trim();if(!name){$('#search-results').hidden=true;return;}
 const result=await api('/network/managers?'+new URLSearchParams({q:name,limit:'8'}));if(version!==searchVersion)return;
 $('#search-results').hidden=false;
 $('#search-results').innerHTML=result.managers.map(m=>`<div class="search-result"><button data-manager="${esc(m.id)}">${esc(m.display_name||m.username)}<small>@${esc(m.username)}</small></button><button class="action" data-lookup="${esc(m.username)}">Get my rank <img class="ui-icon" src="/icons/arrow-up-right.svg" alt="" aria-hidden="true" width="18" height="18"></button></div>`).join('');
 if(!result.managers.some(m=>m.username.toLowerCase()===name.toLowerCase()))$('#search-results').innerHTML+=`<div class="search-empty"><p>${result.managers.length?'Not seeing your profile?':'No profile found for'} <strong>${esc(name)}</strong>${result.managers.length?'':'.'}</p><button class="action" data-lookup="${esc(name)}">Get my rank <img class="ui-icon" src="/icons/arrow-up-right.svg" alt="" aria-hidden="true" width="18" height="18"></button></div>`;
}
$('#search-form').onsubmit=e=>{e.preventDefault();search().catch(e=>status(e.message));};
let debounce;$('#search').oninput=()=>{clearTimeout(debounce);debounce=setTimeout(()=>search().catch(e=>status(e.message)),300);};
let rankingSearchTimer;
$('#ranking-search').oninput=()=>{clearTimeout(rankingSearchTimer);++rankingRequest;nextRankingCursor=null;$('#next-results').disabled=true;$('#previous-results').disabled=true;rankingSearchTimer=setTimeout(()=>{rankingCursors=[''];rankingPageIndex=0;rankings().catch(e=>status(e.message));},300);};
const refreshFilters=()=>{rankingCursors=[''];rankingPageIndex=0;rankings().catch(e=>status(e.message));};
for(const checkbox of document.querySelectorAll('input[name=cohort]'))checkbox.onchange=()=>{
 checkbox.checked=true;
 for(const other of document.querySelectorAll('input[name=cohort]'))if(other!==checkbox)other.checked=false;
 refreshFilters();
};
$('#confidence').onchange=refreshFilters;
if($('#creators'))$('#creators').onchange=refreshFilters;
yearSelect.onchange=refreshFilters;
$('#next-results').onclick=()=>{if(!nextRankingCursor)return;rankingCursors[++rankingPageIndex]=nextRankingCursor;rankings().catch(e=>status(e.message));$('.table-scroll').scrollTop=0;};
$('#previous-results').onclick=()=>{if(!rankingPageIndex)return;rankingPageIndex--;rankings().catch(e=>status(e.message));$('.table-scroll').scrollTop=0;};
async function lookup(name,button){
 if(overview?.demo){status('This is a synthetic demo. Live lookup is available in the live workspace.');return;}
 button.disabled=true;status(`Requesting ${name}’s rank. This request goes ahead of background discovery.`);
 try{const result=await api('/lookup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:name})});clearTimeout(lookupTimer);
 const poll=async()=>{try{const progress=await api('/lookup/'+result.jobId);if(progress.ready){status(progress.ranked?`${name}’s rank is ready.`:`${name}’s results are ready. More games or history are needed to qualify for a rank.`);await refresh();await profile(progress.seed);return;}
 if(progress.finished||['not_found','failed'].includes(progress.status)){status(progress.status==='not_found'?`Sleeper username ${name} was not found. Check the spelling and try again.`:progress.status==='failed'?`The request for ${name} failed. Please try again later.`:`The import for ${name} finished, but there are no eligible results to rank yet.`);await refresh();return;}
 status(progress.queuePosition>1?`${name} is in the priority queue. ${progress.queuePosition-1} request(s) ahead. You can keep exploring.`:progress.status==='queued'?`${name} is next in the priority queue. Waiting for the worker to pick it up.`:`Collecting and scoring ${name}’s history. This request has priority over background discovery.`);lookupTimer=setTimeout(poll,15000);
 }catch(e){status(e.message);}};await poll();
 }catch(e){status(e.message);}finally{button.disabled=false;}
}
async function profile(id,historyOffset=0){
 activeProfile=id;clearTimeout(profileTimer);
 const d=await api('/managers/'+encodeURIComponent(id)+'?historyOffset='+historyOffset),s=d.ratings.find(m=>m.cohort===document.querySelector('input[name=cohort]:checked').value);
 if(activeProfile!==id)return;
 $('#detail-content').innerHTML=`<span class="eyebrow">MANAGER PROFILE</span><h2>${esc(d.manager.display_name||d.manager.username)}</h2><p>@${esc(d.manager.username)}</p>${s?`<div class="profile-stats"><article><small>Sleeper score</small><strong>${s.score==null?'—':s.score.toFixed(1)}</strong></article><article><small>Imported record</small><strong>${s.wins}–${s.losses}–${s.ties}</strong></article><article><small>Standing</small><strong>${s.rank?'#'+s.rank:'Unranked'}</strong></article></div><p>${esc(s.scoreVersion||'Unknown version')} · ${s.leagueType} career · ${s.games} imported standings games across ${s.recordLeagueCount} league-seasons and ${s.seasonCount} seasons. ${s.ratedGames} eligible matchups contribute to the score. ${s.provisional?'Provisional score.':''} ${esc(s.reason||'Ranked within the observed eligible population.')} ${Math.round(s.totalPoints).toLocaleString()} total points · ${s.averagePoints.toFixed(1)} points per game.</p><p>Average league strength: ${s.averageLeagueStrength==null?'Not available':s.averageLeagueStrength.toFixed(1)+'/100'}. Records available for ${s.recordLeagueCount} of ${s.leagueCount} discovered league-seasons. Historical coverage may be incomplete.</p><h3>Evidence confidence</h3><p>${s.confidence}% · ${esc(s.evidence?.confidenceLabel||"limited")} evidence. Imported matchup coverage: ${s.evidence?.matchupCoverage??"—"}%. Complete scoring-week coverage: ${s.evidence?.scoringCoverage??"—"}%. Eligible league records available: ${s.evidence?.eligibleLeagueRecordCoverage??"—"}%. These percentages describe known records, not verified lifetime completeness. The confidence label does not change your score. Games played separately determine how much credit your win percentage earns.</p>${careerStats(s)}<h3>How your score adds up</h3>${s.winningHistoryWeight!=null?`<p>Your ${s.games} games give your win percentage ${(s.winningHistoryWeight*100).toFixed(1)}% credit in the winning component.</p>`:''}${s.breakdown.map((b,i)=>`<div class="breakdown-row"><span>${(s.scoreVersion==='career-v8'?labelsV8:labels)[b.key]} <small>${b.effectiveWeight?.toFixed(1)??b.weight}% effective</small></span><div class="metric-track"><i style="width:${b.value??0}%;background:${colors[i]}"></i></div><b>${b.value==null?'Unknown':(b.contribution??0).toFixed(2)}</b></div>`).join('')}<p>Core weights stay fixed. Missing core metrics withhold a score rather than increasing other weights. Each row contributes to the raw metric index: ${s.rawIndex?.toFixed(1)??'—'}. The fixed scoring scale converts that index to ${s.uncappedScore?.toFixed(1)??'—'}/100 before the NR cap. ${s.rank==null?'Unranked Sleeper scores are capped at 30. ':''}${s.scoreCapped?`Calculated score: ${s.uncappedScore.toFixed(1)}; Sleeper score after cap: ${s.score.toFixed(1)}. `:''} ${helpLabel('Evidence confidence')}: ${s.confidence}% (an evidence index, not a probability).</p>`:`<p>We’ve found your profile. Your competitive results haven’t been processed yet.</p><button class="action" data-lookup="${esc(d.manager.username)}">Get my rank <img class="ui-icon" src="/icons/arrow-up-right.svg" alt="" aria-hidden="true" width="18" height="18"></button>`}<p>${d.backfill?'Career history import: '+esc(d.backfill.status)+' · 2017 onward, including linked previous seasons. A completed import covers available Sleeper records; playoff games are not included in these regular-season totals. Keeper seasons count toward Redraft / Keeper.':'Full historical backfill has not been requested yet.'}</p><button class="action" data-lookup="${esc(d.manager.username)}">Request updated rank <img class="ui-icon" src="/icons/arrow-up-right.svg" alt="" aria-hidden="true" width="18" height="18"></button><h3 style="margin-top:28px">League history</h3><ul class="profile-leagues">${d.memberships.filter(l=>(document.querySelector('input[name=cohort]:checked').value==='dynasty'?l.cohort?.startsWith('Dynasty'):l.cohort?.startsWith('Redraft')||l.cohort?.startsWith('Keeper'))).map(l=>`<li>${esc(l.name)}<span>${l.season} · ${l.raw?.settings?`${l.raw.settings.wins||0}–${l.raw.settings.losses||0}–${l.raw.settings.ties||0}`:'Record pending'} · Strength ${s?.leagueStrengths?.find(x=>x.id===l.id)?.strength.toFixed(1)??'pending'}</span></li>`).join('')||'<li>League results will appear as they become available.</li>'}</ul>${historyOffset>0?`<button class="action" data-history="${esc(id)}" data-offset="${Math.max(0,historyOffset-25)}">Previous leagues</button>`:''} ${d.nextHistoryOffset!=null?`<button class="action" data-history="${esc(id)}" data-offset="${d.nextHistoryOffset}">More leagues <img class="ui-icon" src="/icons/arrow-right.svg" alt="" aria-hidden="true" width="18" height="18"></button>`:''}`;
 decorateMetrics($('#detail-content'));
 if(!$('#detail').open)$('#detail').showModal();
 if(d.backfill?.status==='running')profileTimer=setTimeout(()=>{if($('#detail').open&&activeProfile===id)profile(id).catch(e=>status(e.message));},15000);
}
$('#close-detail').onclick=()=>{clearTimeout(profileTimer);activeProfile=null;$('#detail').close();};
document.addEventListener('click',e=>{const history=e.target.closest('[data-history]');if(history){profile(history.dataset.history,Number(history.dataset.offset)).catch(e=>status(e.message));return;}const lookupButton=e.target.closest('[data-lookup]'),manager=e.target.closest('[data-manager]');if(lookupButton){location.href='/get-my-rank?username='+encodeURIComponent(lookupButton.dataset.lookup);return;}if(manager)profile(manager.dataset.manager).catch(e=>status(e.message));});
document.addEventListener('keydown',e=>{const m=e.target.closest('svg [data-manager]');if(m&&['Enter',' '].includes(e.key)){e.preventDefault();profile(m.dataset.manager).catch(e=>status(e.message));}});
if(new URLSearchParams(location.search).get('cohort')==='dynasty')for(const input of document.querySelectorAll('input[name=cohort]'))input.checked=input.value==='dynasty';
refresh().then(()=>{const id=new URLSearchParams(location.search).get('manager');if(id)return profile(id);}).catch(e=>status(e.message));setInterval(()=>refresh().catch(()=>{}),30000);

decorateMetrics();
const metricTooltip=document.createElement('div');
metricTooltip.id='metric-tooltip';metricTooltip.setAttribute('role','tooltip');metricTooltip.hidden=true;document.body.append(metricTooltip);
let tooltipTrigger;
function hideMetricHelp(){tooltipTrigger?.removeAttribute('aria-describedby');tooltipTrigger=null;metricTooltip.hidden=true;}
function showMetricHelp(button){
 const copy=metricHelp[button.dataset.tip];if(!copy)return;
 hideMetricHelp();(button.closest('dialog')||document.body).append(metricTooltip);tooltipTrigger=button;button.setAttribute('aria-describedby',metricTooltip.id);metricTooltip.textContent=copy;metricTooltip.hidden=false;
 const r=button.getBoundingClientRect(),w=metricTooltip.offsetWidth,h=metricTooltip.offsetHeight;
 metricTooltip.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px';
 metricTooltip.style.top=Math.max(8,r.bottom+h+12<innerHeight?r.bottom+8:r.top-h-8)+'px';
}
document.addEventListener('pointerover',e=>{const b=e.target.closest('.metric-help');if(b)showMetricHelp(b);});
document.addEventListener('pointerout',e=>{if(e.target.closest('.metric-help')&&!e.relatedTarget?.closest?.('.metric-help'))hideMetricHelp();});
document.addEventListener('focusin',e=>{const b=e.target.closest('.metric-help');if(b)showMetricHelp(b);});
document.addEventListener('focusout',e=>{if(e.target.closest('.metric-help'))hideMetricHelp();});
document.addEventListener('click',e=>{const b=e.target.closest('.metric-help');if(b)showMetricHelp(b);else hideMetricHelp();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideMetricHelp();});
window.addEventListener('scroll',hideMetricHelp,true);
window.addEventListener('resize',hideMetricHelp);
