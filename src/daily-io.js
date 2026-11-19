// Daily IO line for the overview: WAL written by the whole cloud database (Sleeper Rank and First
// Ballot together) since the start of the UTC day, from pg_current_wal_lsn(), plus database size.
// The day's starting position is kept in the local app_state row 'daily_io'; yesterday's total is
// closed out at the first sync of the new day.
export const lsnBytes=lsn=>{const [high,low]=String(lsn).split('/');return BigInt('0x'+high)*4294967296n+BigInt('0x'+low);};
const mb=bytes=>Math.round(Number(bytes)/1048576);
export function nextDailyIo(state,now,lsn,databaseBytes){
 const day=now.toISOString().slice(0,10);
 let next=state?.day===day&&state.startLsn?state:{day,startLsn:lsn,previous:state?.day&&state.startLsn?{day:state.day,databaseWalMb:mb(lsnBytes(lsn)-lsnBytes(state.startLsn))}:state?.previous||null};
 const io={day,databaseWalMb:mb(lsnBytes(lsn)-lsnBytes(next.startLsn)),databaseMb:mb(databaseBytes),previous:next.previous||null};
 return {state:next,io};
}
