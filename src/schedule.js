// Daily cadence for the local worker (src/pipeline.js):
// - one full ranking publish per day, at RANKING_PUBLISH_HOUR_UTC (default 9 = 4 am ET), and only
//   when league work finished since the last one;
// - a per-lane daily cap on background league tasks (imports, discovery, refresh), counted per UTC
//   day. Lookups (priority lane) are never capped.
const integer=(value,fallback,min,max)=>{const n=Number(value);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
export const publishHourUtc=()=>integer(process.env.RANKING_PUBLISH_HOUR_UTC,9,0,23);
export const dailyLimits=()=>({
 enrichment:integer(process.env.DAILY_IMPORT_LIMIT,3000,0,1e6),
 discovery:integer(process.env.DAILY_DISCOVERY_LIMIT,3000,0,1e6),
 refresh:integer(process.env.DAILY_REFRESH_LIMIT,1000,0,1e6),
});
export const utcDay=now=>now.toISOString().slice(0,10);
export function lastScheduledPublish(now,hour=publishHourUtc()){
 const at=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),hour));
 if(at>now)at.setUTCDate(at.getUTCDate()-1);
 return at;
}
export function publishDue(now,lastGeneratedAt,hour=publishHourUtc()){
 const last=Date.parse(lastGeneratedAt);
 return !Number.isFinite(last)||last<lastScheduledPublish(now,hour).getTime();
}
// intake: {day,counts:{lane:n}} as stored in the local app_state row 'intake'.
export function intakeFor(intake,now){return intake?.day===utcDay(now)?intake:{day:utcDay(now),counts:{}};}
export function remaining(intake,lane,now,limits=dailyLimits()){
 if(!(lane in limits))return Infinity;
 return Math.max(0,limits[lane]-(intakeFor(intake,now).counts[lane]||0));
}
export function record(intake,lane,now){
 const current=intakeFor(intake,now);
 return {...current,counts:{...current.counts,[lane]:(current.counts[lane]||0)+1}};
}
