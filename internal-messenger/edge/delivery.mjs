import {parseFiles} from './files.mjs';
const schema = 'lawyeon_messenger';
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bad = (status=400) => Object.assign(new Error('Invalid delivery request'), {status});
const emptyId = '00000000-0000-0000-0000-000000000000';
function id(value) { if (!validId.test(value)) throw bad(); return value; }
function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw bad();
  return value;
}
async function settings(client) {
  const {rows} = await client.query(`select coalesce(p.desktop,false) as desktop,p.dnd_until,
    ${schema}.delivery_worker_active() as scheduled, clock_timestamp() as now
    from (select ${schema}.actor() as id) a left join ${schema}.delivery_preferences p on p.staff_id=a.id`);
  return rows[0];
}
async function list(client, params) {
  const offset=Number(params.get('offset')||0);
  if (!Number.isSafeInteger(offset)||offset<0||offset>2147483647) throw bad();
  const {rows}=await client.query(`select q.id,q.kind,q.channel_id,q.message_id,m.parent_id as target_parent,q.body,q.due_at,
    q.state,q.revision, array(select f.name from ${schema}.delivery_files f where f.job_id=q.id order by f.position) as files
    from ${schema}.delivery_queue q left join ${schema}.messages m on m.id=q.message_id and m.channel_id=q.channel_id
    order by q.due_at,q.id limit 51 offset $1`,[offset]);
  return {items:rows.slice(0,50),next:rows.length>50?offset+50:null};
}
async function feed(client,staff,params) {
  const prefs=await settings(client);
  const since=params.get('since');
  const {rows:reminders}=await client.query(`select q.id,q.revision,q.channel_id,q.message_id,m.parent_id as target_parent
    from ${schema}.delivery_queue q left join ${schema}.messages m on m.id=q.message_id and m.channel_id=q.channel_id
    where q.kind='reminder' and q.due_at<=$1 and (q.message_id is null or m.deleted_at is null)
    order by q.due_at desc limit 100`,[prefs.now]);
  if (!since || (prefs.dnd_until && new Date(prefs.dnd_until)>new Date(prefs.now))) {
    return {prefs,reminders:since?[]:reminders,messages:[],cursor:prefs.now,cursorId:emptyId,more:false};
  }
  const {rows}=await client.query(`select m.id,m.channel_id,m.parent_id,
    to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor,
    coalesce(a.mode,'default') as mode,c.kind,
    case when strpos(m.body,$5)>0 then m.body end as mention_text,
    (m.parent_id is not null and exists(select 1 from ${schema}.messages p where p.channel_id=m.channel_id
      and (p.id=m.parent_id or p.parent_id=m.parent_id) and p.actor_id=$1 and p.created_at<=m.created_at)) as participating
    from ${schema}.messages m join ${schema}.channels c on c.id=m.channel_id
    left join ${schema}.channel_alerts a on a.channel_id=c.id and a.staff_id=$1
    where m.actor_id<>$1 and m.deleted_at is null and coalesce(a.mode,'default')<>'mute'
      and (m.created_at,m.id)>($2::timestamptz,$3::uuid) and m.created_at<=$4
    order by m.created_at,m.id limit 101`,[staff.id,time(since),id(params.get('cursor_id')||emptyId),prefs.now,'@'+staff.display_name]);
  const more=rows.length>100;
  if(more) rows.pop();
  const end=rows.at(-1);
  const escaped=staff.display_name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const mention=new RegExp('(^|[^\\p{L}\\p{N}\\p{M}_@.])@'+escaped+'(?=$|[^\\p{L}\\p{N}\\p{M}_])','u');
  const matches=rows.filter(r=>r.mode==='all' || (r.mention_text && mention.test(r.mention_text)) ||
    (r.mode==='default' && (r.kind==='direct'||r.kind==='group_direct'||r.participating)));
  return {prefs,reminders,messages:matches.map(({id,channel_id,parent_id})=>({id,channel_id,parent_id})),
    cursor:more?end.cursor:prefs.now,cursorId:more?end.id:emptyId,more};
}
export async function deliveryRequest(client, staff, {method,url,payload}) {
  const params=url.searchParams;
  if(method==='GET') {
    if(params.get('view')==='feed') return feed(client,staff,params);
    if(params.get('view')==='settings') {
      const prefs=await settings(client), channel=params.get('channel');
      const result=channel?await client.query(`select mode from ${schema}.channel_alerts where channel_id=$1`,[id(channel)]):{rows:[]};
      return {...prefs,mode:result.rows[0]?.mode||'default'};
    }
    if(!params.has('view') || params.get('view')==='items') return list(client,params);
    throw bad();
  }
  if(method!=='POST') throw bad(405);
  switch(payload?.action) {
    case 'plan': {
      if (!['schedule','reminder'].includes(payload.kind) || typeof payload.body!=='string' || payload.body.length>12000) throw bad();
      if(payload.kind==='schedule' && !(await settings(client)).scheduled) {
        throw Object.assign(new Error('예약 발송 작업이 활성화되지 않았습니다.'),{status:503});
      }
      const files=parseFiles(payload.attachments).map(({name,bytes})=>({name,data:bytes.toString('base64')}));
      const {rows}=await client.query(`select ${schema}.plan_delivery($1,$2,$3,$4,$5,$6,$7::jsonb) as id`,
        [id(payload.request_id),payload.kind,id(payload.channel),payload.message? id(payload.message):null,payload.body,
          time(payload.due_at),JSON.stringify(files)]);
      return rows[0];
    }
    case 'cancel':
    case 'reschedule': {
      if(!Number.isSafeInteger(payload.revision) || payload.revision<1 ||
        (payload.body!=null && (typeof payload.body!=='string'||payload.body.length>12000))) throw bad();
      await client.query(`select ${schema}.change_delivery($1,$2,$3,$4,$5)`,[id(payload.id),payload.revision,payload.action,
        payload.action==='cancel'?null:time(payload.due_at),payload.body??null]);
      return {ok:true};
    }
    case 'settings': {
      if(!['all','mentions','mute','default','desktop','dnd'].includes(payload.mode)) throw bad();
      if(payload.mode==='desktop' && typeof payload.desktop!=='boolean') throw bad();
      await client.query(`select ${schema}.delivery_settings($1,$2,$3,$4)`,[payload.channel?id(payload.channel):null,
        payload.mode,payload.until?time(payload.until):null,payload.desktop??null]);return {ok:true};
    }
    default: throw bad();
  }
}
