import {loadPopulation} from './population-chart.js';
import {charts} from './charts.js';
let managers=[],request=0;
const status=document.querySelector('#chart-status');
async function load(){
 const current=++request;status.textContent='Loading charts…';loadPopulation();
 try{
 const params=new URLSearchParams({cohort:document.querySelector('input[name=cohort]:checked').value,confidence:document.querySelector('#confidence').checked?'established':'all',limit:'50'});
 const response=await fetch('/api/rankings?'+params);
 const data=response.status===503?await (await import('./recovery.js')).recoveryRead('/rankings?'+params):await response.json();
 if(current!==request)return;
 if(!response.ok&&response.status!==503)throw Error(data.error||'Unable to load charts');
 managers=data.managers;charts(managers);status.textContent='Leading managers above. Explore the wider population below.';
 }catch(error){if(current===request)status.textContent=error.message;}
}
for(const checkbox of document.querySelectorAll('input[name=cohort]'))checkbox.onchange=()=>{checkbox.checked=true;for(const other of document.querySelectorAll('input[name=cohort]'))if(other!==checkbox)other.checked=false;load();};
document.querySelector('#confidence').onchange=load;
document.querySelector('#chart-metric').onchange=()=>charts(managers);
function openProfile(target){const manager=target.closest('[data-manager]');if(manager)location.href='/rankings?manager='+encodeURIComponent(manager.dataset.manager)+'&cohort='+document.querySelector('input[name=cohort]:checked').value;}
document.addEventListener('click',event=>openProfile(event.target));
document.addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target.closest('[data-manager]')){event.preventDefault();openProfile(event.target);}});
load();
