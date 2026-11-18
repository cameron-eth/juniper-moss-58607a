// Keep the public serving database small. Raw imports remain in the local backup.
export const servingTables=new Set(['managers','leagues','memberships','jobs','ranking_rows','league_ranking_rows','app_state']);
export function servingRecord(table,record){
 if(table==='leagues')return {...record,raw:{}};
 if(table==='memberships')return {...record,raw:{settings:record.raw?.settings||{}}};
 if(table==='ranking_rows'){
  const {leagues,leagueStrengths,seasonResults,recordSources,seasons,...payload}=record.payload;
  return {...record,payload};
 }
 return record;
}
