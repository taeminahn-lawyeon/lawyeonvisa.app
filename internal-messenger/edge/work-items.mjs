const schema = 'lawyeon_messenger';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const kinds = new Set(['document','list','view','field','comment']);
const fail = (status=400) => Object.assign(new Error('Invalid work item request'),{status});
function id(value) { if (typeof value!=='string' || !uuid.test(value)) throw fail(); return value.toLowerCase(); }
function optionalId(value) { return value == null || value === '' ? null : id(value); }
function revision(value) { if (!Number.isSafeInteger(value) || value<0) throw fail(); return value; }
function bounded(value,max) { if (typeof value!=='string' || [...value].length>max) throw fail(); return value; }
function page(params, isText=false) {
  const after=params.get('after'), afterId=params.get('after_id');
  if (after === null && afterId===null) return [null,null];
  if (after===null || [...after].length>(isText?1000:40) || !uuid.test(afterId||'')) throw fail();
  if (!isText && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(after) ||
    !Number.isFinite(Date.parse(after)) || new Date(after).toISOString().slice(0,23)!==after.slice(0,23))) throw fail();
  return [after, afterId];
}
function slicePage(rows,key) {
  const hasMore=rows.length>40;
  if (hasMore) rows.pop();
  return {items:rows,next:hasMore?{after:rows.at(-1)[key],after_id:rows.at(-1).id}:null};
}
const stamp = col => `to_char(${col} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
async function definition(client,channel,kind,entryId) {
  const {rows}=await client.query(`select * from ${schema}.work_entries where channel_id=$1 and kind=$2 and id=$3`,[channel,kind,id(entryId)]);
  if (!rows.length) throw fail(404);
  return {...rows[0],version:Number(rows[0].version)};
}
async function taskTable(client,staff,channel,params) {
  const list=optionalId(params.get('list')),view=optionalId(params.get('saved'));
  if (list) await definition(client,channel,'list',list);
  const saved=view ? await definition(client,channel,'view',view):null;
  if (saved && saved.list_id!==list) throw fail(404);
  const settings=saved?.settings || {sort:'created',status:'all',assignee:'all'};
  const after=page(params,true);
  // All sort expressions are fixed SQL; the saved setting can never introduce SQL fragments.
  const key=settings.sort==='title'?'lower(t.title)':settings.sort==='due'?"coalesce(to_char(t.due_date,'YYYY-MM-DD'),'9999-99-99')":stamp('t.created_at');
  const {rows}=await client.query(`with scoped as (
      select t.id,t.channel_id,t.title,t.completed,t.assignee_id,t.due_date::text as due_date,${key} as sort_key
      from ${schema}.list_channel_tasks($1) t
      where ($2::uuid is null or exists(select 1 from ${schema}.work_task_lists b where b.task_id=t.id and b.list_id=$2))
      and ($3='all' or t.completed=($3='done')) and
        ($4='all' or ($4='me' and t.assignee_id=$5) or ($4='unassigned' and t.assignee_id is null))
    ), shown as (select * from scoped where ($6::text is null or (sort_key,id)>($6,$7::uuid))
      order by sort_key,id limit 41)
    select t.*,coalesce((select jsonb_object_agg(v.field_id,jsonb_build_object('value',v.value,'version',v.version))
       from ${schema}.work_field_values v join ${schema}.work_entries f on f.id=v.field_id
       where v.task_id=t.id and (f.list_id is null or f.list_id=$2)),'{}'::jsonb) as cells,
      coalesce((select array_agg(b.list_id order by b.list_id) from ${schema}.work_task_lists b where b.task_id=t.id),array[]::uuid[]) as lists,
      (select count(*)::int from ${schema}.work_entries c where c.task_id=t.id and c.kind='comment') as comments
    from shown t order by t.sort_key,t.id`,[channel,list,settings.status,settings.assignee,staff.id,...after]);
  return slicePage(rows,'sort_key');
}
async function read(client,staff,channel,params) {
  const view=params.get('view');
  if (view==='setup') {
    const {rows}=await client.query(`select id,kind,list_id,title,settings,version::int from ${schema}.work_entries
      where channel_id=$1 and kind in ('list','view','field') order by created_at,id`,[channel]);
    return {items:rows};
  }
  if (view==='document') return {item:await definition(client,channel,'document',params.get('id'))};
  if (view==='task') {
    const {rows}=await client.query(`select t.id,t.title,t.completed,t.assignee_id,t.due_date::text,
      coalesce((select array_agg(list_id order by list_id) from ${schema}.work_task_lists where task_id=t.id),array[]::uuid[]) as lists,
      coalesce((select jsonb_object_agg(field_id,jsonb_build_object('value',value,'version',version))
          from ${schema}.work_field_values where task_id=t.id),'{}'::jsonb) as cells
      from ${schema}.list_channel_tasks($1) t where t.id=$2`,[channel,id(params.get('task'))]);
    if(!rows.length)throw fail(404);
    return {item:rows[0]};
  }
  if (view==='rows') return taskTable(client,staff,channel,params);
  if (view!=='documents' && view!=='comments') throw fail();
  const task=view==='comments'?id(params.get('task')):null;
  if (task) {
    const {rows}=await client.query(`select ${schema}.work_task_visible($1,$2) as visible`,[channel,task]);
    if (!rows[0]?.visible) throw fail(404);
  }
  const after=page(params);
  const {rows}=await client.query(`select id,kind,task_id,title,${task?'body':"''::text as body"},created_by,updated_by,
      ${stamp('created_at')} as created_at,${stamp('updated_at')} as updated_at,version::int,(created_by=$6) as is_own
    from ${schema}.work_entries where channel_id=$1 and kind=$2 and task_id is not distinct from $3::uuid
      and ($4::timestamptz is null or (created_at,id)>($4,$5::uuid)) order by work_entries.created_at,id limit 41`,
  [channel,task?'comment':'document',task,...after,staff.id]);
  return slicePage(rows,'created_at');
}
export async function handleWorkItems(client,staff,{method,url,payload}) {
  const channel=id(url.searchParams.get('channel'));
  if (!staff?.id) throw fail(403);
  const visible=await client.query(`select id from ${schema}.channels where id=$1`,[channel]);
  if (!visible.rowCount) throw fail(404);
  if (method==='GET') return read(client,staff,channel,url.searchParams);
  if (method!=='POST') throw fail(405);
  const data=payload || {}; let sql,args;
  if (data.action==='value') {
    sql='set_work_cell($1,$2,$3,$4,$5)';args=[channel,id(data.task_id),id(data.field_id),bounded(data.value,1000),revision(data.version)];
  } else if(data.action==='membership') {
    if(typeof data.active!=='boolean')throw fail();
    sql='set_work_list_member($1,$2,$3,$4)';args=[channel,id(data.task_id),id(data.list_id),data.active];
  } else if(data.action==='save' || data.action==='remove') {
    if(!kinds.has(data.kind))throw fail();
    const version=revision(data.version), removing=data.action==='remove';
    if(removing&&!version)throw fail();
    const content=removing?{remove:true}:{title:bounded(data.title??'',120),body:bounded(data.body??'',20000),settings:data.settings||{},task_id:optionalId(data.task_id),list_id:optionalId(data.list_id)};
    sql='mutate_work_entry($1,$2,$3,$4,$5::jsonb)';args=[channel,data.kind,id(data.id),version,JSON.stringify(content)];
  } else throw fail();
  const {rows}=await client.query(`select ${schema}.${sql} as item`,args);
  return {item:rows[0].item};
}

