const $=s=>document.querySelector(s),canvas=$('#population-canvas'),ctx=canvas.getContext('2d'),tip=$('#population-tooltip'),slider=$('#population-limit');
let data=[],cursor='',total=0,generation=0,controller,loading=false,runId=null,points=[],coordinateCounts=new Map(),bins=new Map(),selected=-1,cohort='redraft',confidence='all',timer;
const fmt=n=>Number(n).toLocaleString();
export async function loadPopulation(){
 generation++;controller?.abort();controller=new AbortController();data=[];cursor='';total=0;runId=null;loading=false;selected=-1;tip.hidden=true;
 cohort=$('input[name=cohort]:checked').value;confidence=$('#confidence').checked?'established':'all';slider.max=1000;slider.value=1000;slider.disabled=true;draw();await fill(1000,generation);
}
async function fill(target,version){
 if(loading||data.length>=target||(data.length&&!cursor))return;loading=true;
 try{
 do{
  $('#population-status').textContent=`Loading ${fmt(data.length)} managers…`;
  const r=await fetch('/api/chart-population?'+new URLSearchParams({cohort,confidence,after:cursor,limit:Math.min(5000,target-data.length)}),{signal:controller.signal});
  if(!r.ok)throw Error('Unable to load chart records');const page=await r.json();if(version!==generation)return;
  if(runId&&page.runId!==runId){loadPopulation();return;}runId=page.runId;
  data.push(...page.managers);cursor=page.nextCursor;total=page.total;
  slider.max=Math.max(1,total);slider.disabled=total===0;
  if(data.length===page.managers.length)slider.value=Math.min(target,total)||1;
  draw();
 }while(cursor&&data.length<target);
 }catch(e){if(version===generation&&e.name!=='AbortError')$('#population-status').textContent='Chart unavailable. Change format to retry.';}
 finally{if(version===generation){loading=false;if(data.length>=target && Number(slider.value)>data.length && cursor)fill(Number(slider.value),version);}}
}
slider.oninput=()=>{clearTimeout(timer);$('#population-value').textContent=fmt(slider.value);tip.hidden=true;selected=-1;draw();timer=setTimeout(()=>fill(Number(slider.value),generation),250);};
function draw(){
 const width=Math.max(280,canvas.parentElement.clientWidth),height=Math.max(380,Math.min(600,width*.65)),dpr=Math.min(devicePixelRatio||1,2);
 canvas.style.width=width+'px';canvas.style.height=height+'px';canvas.width=width*dpr;canvas.height=height*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);
 const visible=data.slice(0,Number(slider.value)),L=48,R=width-18,T=36,B=height-58,CX=(L+R)/2,CY=(T+B)/2;
 let extent=10;for(const m of visible)extent=Math.max(extent,Math.abs(m.winPct-m.allPlayWinPct));extent=Math.ceil(extent);
 ['#f7eee6','#e9f1eb','#f0eeee','#edf0ec'].forEach((color,i)=>{ctx.fillStyle=color;ctx.fillRect(i%2?CX:L,i<2?T:CY,(R-L)/2,(B-T)/2);});
 ctx.strokeStyle='#475569';ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(CX,T);ctx.lineTo(CX,B);ctx.moveTo(L,CY);ctx.lineTo(R,CY);ctx.stroke();ctx.setLineDash([]);
 ctx.fillStyle='#94a3b8';ctx.font='11px sans-serif';ctx.textAlign='left';ctx.fillText('Bad / lucky',L+8,T+16);ctx.fillText('Bad / unlucky',L+8,B-10);ctx.textAlign='right';ctx.fillText('Good / lucky',R-8,T+16);ctx.fillText('Good / unlucky',R-8,B-10);
 ctx.fillText('+'+extent,L-8,T+4);ctx.fillText('0',L-8,CY+4);ctx.fillText('−'+extent,L-8,B);ctx.textAlign='center';ctx.fillText('0%',L,B+20);ctx.fillText('50%',CX,B+20);ctx.fillText('100%',R,B+20);ctx.fillText('All-play win rate',CX,height-10);ctx.save();ctx.translate(12,CY);ctx.rotate(-Math.PI/2);ctx.fillText('Schedule luck (percentage points)',0,0);ctx.restore();
 points=[];bins=new Map();coordinateCounts=new Map();
 const groups=[[],[],[],[]],colors=['#f59e0b','#60a5fa','#94a3b8','#2dd4bf'];
 visible.forEach((m,i)=>{const x=L+m.allPlayWinPct/100*(R-L),y=CY-(m.winPct-m.allPlayWinPct)/extent*(CY-T);points.push({x,y,m});const coordinateKey=m.allPlayWinPct+','+m.winPct;coordinateCounts.set(coordinateKey,(coordinateCounts.get(coordinateKey)||0)+1);const key=Math.floor(x/16)+','+Math.floor(y/16);if(!bins.has(key))bins.set(key,[]);bins.get(key).push(i);groups[(m.winPct-m.allPlayWinPct>=0?0:2)+(m.allPlayWinPct>50?1:0)].push({x,y});});
 const radius=visible.length>10000?1.8:3;
 groups.forEach((group,i)=>{ctx.beginPath();for(const {x,y} of group){ctx.moveTo(x+radius,y);ctx.arc(x,y,radius,0,Math.PI*2);}ctx.fillStyle=colors[i];ctx.globalAlpha=visible.length>10000?.65:.88;ctx.fill();ctx.globalAlpha=1;ctx.strokeStyle='#0f172a';ctx.lineWidth=.55;ctx.stroke();});
 $('#population-value').textContent=fmt(slider.value);
 $('#population-status').textContent=`${fmt(visible.length)} plotted · ${fmt(total)} with scoring data in this format. Discovered users without scoring history are excluded.`;
}
function show(index){
 selected=index;const p=points[index];if(!p){tip.hidden=true;return;}
 tip.replaceChildren();const name=document.createElement('a');name.textContent='@'+p.m.username;name.href='/rankings?manager='+encodeURIComponent(p.m.id)+'&cohort='+cohort;
 const overlaps=coordinateCounts.get(p.m.allPlayWinPct+','+p.m.winPct)||1;
 const details=document.createElement('p');details.textContent=`${p.m.rank==null?'Unranked':'Rank #'+fmt(p.m.rank)} · Score ${Number(p.m.score).toFixed(1)}\nAll-play ${p.m.allPlayWinPct.toFixed(1)}% · Win rate ${p.m.winPct.toFixed(1)}%\nLuck ${(p.m.winPct-p.m.allPlayWinPct).toFixed(1)} pp · ${fmt(p.m.games)} games${p.m.rank==null?'\nUnranked scores are capped at 30.':''}${overlaps>1?'\n'+fmt(overlaps)+' managers share these chart coordinates.':''}`;
 tip.append(name,details);tip.hidden=false;tip.style.left=Math.max(0,Math.min(p.x+12,canvas.clientWidth-260))+'px';tip.style.top=Math.max(0,p.y-105)+'px';
}
canvas.onpointermove=e=>{const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,bx=Math.floor(x/16),by=Math.floor(y/16);let best=-1,distance=144;for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(const i of bins.get((bx+a)+','+(by+b))||[]){const p=points[i],d=(p.x-x)**2+(p.y-y)**2;if(d<distance){distance=d;best=i;}}show(best);};
canvas.onclick=()=>{if(selected>=0)show(selected);};
canvas.onkeydown=e=>{if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(e.key)){e.preventDefault();show(Math.max(0,Math.min(points.length-1,selected+(e.key==='ArrowRight'||e.key==='ArrowDown'?1:-1))));}if(e.key==='Escape')tip.hidden=true;if(e.key==='Enter'&&selected>=0)tip.querySelector('a')?.click();};
new ResizeObserver(()=>draw()).observe(canvas.parentElement);
