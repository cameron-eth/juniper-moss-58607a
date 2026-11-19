// SQL for writing a batch of rows to the cloud mirror.
// ON CONFLICT DO UPDATE ... WHERE <unchanged> still locks every conflicting row, and the lock is
// WAL-logged (often as a full-page image). Instead, existing rows are updated only when they differ
// (a plain UPDATE does not lock rows its WHERE skips) and missing rows are inserted.
// $1 is the batch as a JSON array. The single result column `changed` counts rows written.
const ident=name=>{if(!/^[a-z_]+$/.test(name))throw Error('Invalid sync identifier');return name;};
export function upsertSql(table,keys,columns,{insertOnly=false}={}){
 ident(table);keys.forEach(ident);columns.forEach(ident);
 const batch=`jsonb_populate_recordset(NULL::${table},$1::jsonb)`;
 const updatable=columns.filter(c=>!keys.includes(c));
 if(insertOnly||!updatable.length)
  return `WITH i AS (INSERT INTO ${table} SELECT * FROM ${batch} ON CONFLICT(${keys.join(',')}) DO NOTHING RETURNING 1) SELECT count(*)::int AS changed FROM i`;
 const match=keys.map(k=>`t.${k}=x.${k}`).join(' AND ');
 return `WITH x AS (SELECT * FROM ${batch}),
 u AS (UPDATE ${table} t SET ${updatable.map(c=>`${c}=x.${c}`).join(',')} FROM x WHERE ${match} AND to_jsonb(t) IS DISTINCT FROM to_jsonb(x) RETURNING 1),
 i AS (INSERT INTO ${table} SELECT * FROM x WHERE NOT EXISTS(SELECT 1 FROM ${table} t WHERE ${match}) ON CONFLICT(${keys.join(',')}) DO NOTHING RETURNING 1)
 SELECT ((SELECT count(*) FROM u)+(SELECT count(*) FROM i))::int AS changed`;
}
