if (location.hash === '#rankings' || new URLSearchParams(location.search).has('manager')) {
  location.replace('/rankings' + location.search);
} else {
  const $ = selector => document.querySelector(selector);
  const format = value => Number(value).toLocaleString();
  let previous = null;
  let timer;
  let snapshotVersion = 0;
  async function loadSnapshot(cohort='redraft') {
    const version = ++snapshotVersion;
    const list = $('#snapshot-managers');
    $('#snapshot-status').textContent = 'Loading rankings…';
    list.replaceChildren();
    for (const button of document.querySelectorAll('[data-snapshot-cohort]')) button.setAttribute('aria-pressed',String(button.dataset.snapshotCohort===cohort));
    try {
      const response = await fetch('/api/rankings?'+new URLSearchParams({cohort,limit:10}),{signal:AbortSignal.timeout(12000)});
      if(!response.ok) throw new Error('Unavailable');
      const data = await response.json();
      if(version!==snapshotVersion) return;
      for(const manager of data.managers.filter(m=>m.rank!=null).slice(0,10)) {
        const item=document.createElement('li');
        const link=document.createElement('a');
        link.href='/rankings?manager='+encodeURIComponent(manager.id)+'&cohort='+cohort;
        const rank=document.createElement('span');rank.className='snapshot-rank';rank.textContent=String(manager.rank).padStart(2,'0');
        const name=document.createElement('span');name.className='snapshot-name';name.textContent='@'+manager.username;
        const score=document.createElement('strong');score.textContent=Number(manager.score).toFixed(1);
        link.append(rank,name,score);item.append(link);list.append(item);
      }
      $('#snapshot-status').textContent=list.children.length ? 'Current published career rankings' : 'No qualifying managers in this format yet.';
    } catch {
      if(version===snapshotVersion) $('#snapshot-status').textContent='Rankings are temporarily unavailable. Try again shortly.';
    }
  }
  for(const button of document.querySelectorAll('[data-snapshot-cohort]')) button.onclick=()=>loadSnapshot(button.dataset.snapshotCohort);
  loadSnapshot();
  let activityTimer, flutterTimer;
  let pending = [];
  const seen = new Set();
  function flutter(perMinute) {
    clearTimeout(flutterTimer);
    flutterTimer = null;
    if (document.hidden || !pending.length) return;
    const manager = pending.shift();
    const card = document.createElement('a');
    card.href = '/rankings?manager='+encodeURIComponent(manager.manager_id)+'&cohort='+encodeURIComponent(manager.cohort);
    card.className = 'incoming-manager';
    const name = document.createElement('strong'); name.textContent = '@'+manager.username;
    const label = document.createElement('span'); label.textContent = (manager.cohort==='dynasty'?'Dynasty':'Redraft / Keeper')+' · Ranked '+new Date(manager.published_at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});
    card.append(name,label);
    document.querySelector('#manager-flutter').replaceChildren(card);
    flutterTimer = setTimeout(()=>flutter(perMinute),Math.max(1500,60000/Math.max(perMinute,.01)));
  }
  async function activity() {
    clearTimeout(activityTimer);
    try {
      const response = await fetch('/api/ranking-activity',{signal:AbortSignal.timeout(12000)});
      if(!response.ok) throw new Error('Unavailable');
      const data = await response.json();
      document.querySelector('#ranking-pace').textContent = data.perMinute.toFixed(2)+' managers / min · last hour';
      for(const manager of data.managers.slice().reverse()) {
        const key=manager.manager_id+':'+manager.cohort;
        if(!seen.has(key)){seen.add(key);pending.push(manager);}
      }
      if(pending.length && !flutterTimer) flutter(data.perMinute);
      else if(!seen.size) document.querySelector('#manager-flutter').textContent='Waiting for new rankings';
    } catch {
      document.querySelector('#ranking-pace').textContent='Activity temporarily unavailable';
    } finally { if(!document.hidden) activityTimer=setTimeout(activity,60000); }
  }
  // Rankings publish once a day; imports run under daily limits (see /api/overview schedule).
  function networkStatus(data) {
    const valid = value => { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.valueOf()) ? date : null; };
    const day = date => date.toLocaleDateString([], {month:'short', day:'numeric'});
    const parts = [];
    const schedule = data.schedule, counts = data.counts || {};
    const updated = valid(data.generatedAt);
    if (Number.isInteger(schedule?.publishHourUtc)) {
      const at = new Date(Date.UTC(2000, 0, 1, schedule.publishHourUtc)).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
      parts.push('Rankings update daily at '+at+(updated ? ' · last updated '+updated.toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) : '')+'.');
    } else if (updated) parts.push('Rankings last updated '+updated.toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'})+'.');
    const discover = counts.discovery_backlog, imports = counts.import_backlog, limits = schedule?.dailyLimits || {};
    if (Number.isFinite(discover) && Number.isFinite(imports)) {
      const left = discover + imports;
      if (left === 0) parts.push('Every known league is imported.');
      else {
        // Discovery and imports run side by side; every league still needs an import.
        const days = limits.enrichment > 0 ? Math.ceil(Math.max(limits.discovery > 0 ? discover / limits.discovery : 0, left / limits.enrichment)) : null;
        const eta = days ? new Date(Date.now() + days * 86400000) : null;
        parts.push(format(left)+' known leagues still to import'+(eta ? ', up to '+format(limits.enrichment)+' a day (around '+day(eta)+')' : '')+'.');
      }
    } else parts.push('Discovered managers may still be awaiting history.');
    return parts.join(' ');
  }
  async function refresh() {
    clearTimeout(timer);
    try {
      const response = await fetch('/api/overview', {signal: AbortSignal.timeout(12000), cache:'no-store'});
      if (!response.ok) throw new Error('Unavailable');
      const data = await response.json();
      const counts = data.counts;
      for (const [id, key] of [['population','managers'],['league-count','leagues'],['game-count','games']]) {
        $('#'+id).textContent = format(counts[key]);
      }
      $('#network-status').textContent = networkStatus(data);
      previous = counts;
    } catch {
      $('#network-status').textContent = 'Network updates are temporarily unavailable. Rankings are still available.';
      
    } finally {
      if (!document.hidden) timer = setTimeout(refresh,60000);
    }
  }
  document.addEventListener('visibilitychange',()=>{clearTimeout(timer);clearTimeout(activityTimer);clearTimeout(flutterTimer);flutterTimer=null;if(!document.hidden){refresh();activity();}});
  refresh();
  activity();
}
