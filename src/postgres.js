import {readFileSync} from 'node:fs';
export function postgresOptions(connectionString){
 const url=new URL(connectionString);
 if(url.hostname.endsWith('.aivencloud.com')){
  for(const key of ['sslmode','sslrootcert','sslcert','sslkey'])url.searchParams.delete(key);
  return {connectionString:url.toString(),ssl:{ca:readFileSync(new URL('./certs/aiven-ca.crt',import.meta.url),'utf8'),rejectUnauthorized:true}};
 }
 if(url.hostname.endsWith('.supabase.com')||url.hostname.endsWith('.supabase.co')){
  for(const key of ['sslmode','sslrootcert','sslcert','sslkey'])url.searchParams.delete(key);
  return {connectionString:url.toString(),ssl:{ca:readFileSync(new URL('./certs/supabase-ca.crt',import.meta.url),'utf8'),rejectUnauthorized:true}};
 }
 return {connectionString};
}
