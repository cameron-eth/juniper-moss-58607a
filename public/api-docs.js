const form=document.querySelector('#try-api'),output=document.querySelector('#api-response'),status=document.querySelector('#api-status');
form.addEventListener('submit',async event=>{
 event.preventDefault();
 const button=form.querySelector('button');button.disabled=true;output.hidden=true;document.querySelector('#api-response-empty').hidden=false;status.textContent='Reading imported ranks…';
 try{
  const response=await fetch('/api/v1/rankings/by-username/'+encodeURIComponent(form.elements.username.value.trim()));
  const data=await response.json();output.textContent=JSON.stringify(data,null,2);output.hidden=false;document.querySelector('#api-response-empty').hidden=true;
  status.textContent=response.ok?'Ranks retrieved.':response.status===429?`Rate limited. Try again in ${response.headers.get('Retry-After')} seconds.`:`Request returned ${response.status}: ${data.error}`;
 }catch{status.textContent='Unable to reach the API. Please try again.';}
 finally{button.disabled=false;}
});
