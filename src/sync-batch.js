// Table/key identifiers come only from the sync's internal allowlist.
export function selectBatch(table,keys,cursor=null,limit=500,scope=null){
 if(!/^[a-z_]+$/.test(table)||keys.some(k=>!/^[a-z_]+$/.test(k)))throw Error('Invalid sync identifier');
 if(!Number.isInteger(limit)||limit<1||limit>500)throw Error('Invalid batch size');
 const values=[],where=[];
 if(scope){if(!/^[a-z_]+$/.test(scope.key))throw Error('Invalid scope');values.push(scope.value);where.push(`${scope.key}=$${values.length}`);}
 if(cursor){if(!Array.isArray(cursor)||cursor.length!==keys.length)throw Error('Invalid sync cursor');const placeholders=cursor.map(v=>{values.push(v);return '$'+values.length;});where.push(`(${keys.join(',')})>(${placeholders.join(',')})`);}
 values.push(limit);
 return {sql:`SELECT * FROM ${table}${where.length?' WHERE '+where.join(' AND '):''} ORDER BY ${keys.join(',')} LIMIT $${values.length}`,values};
}
export async function transferBatch({read,push,checkpoint,keys,cursor=null,limit=500}){
 const records=await read(cursor,limit);
 // Local selection finishes before any remote request begins.
 if(records.length)await push(records);
 const next=records.length?keys.map(k=>records.at(-1)[k]):cursor;
 const complete=records.length<limit;
 await checkpoint(next,complete,records.length);
 return {cursor:next,complete,count:records.length};
}
