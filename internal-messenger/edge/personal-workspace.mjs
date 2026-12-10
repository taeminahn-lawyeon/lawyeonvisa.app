const schema='lawyeon_messenger';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid=(status=400)=>Object.assign(new Error('Invalid personal workspace request'),{status});
function id(value) {
  if (typeof value!=='string' || !uuid.test(value)) throw invalid();
  return value.toLowerCase();
}
function label(value,max) {
  if (typeof value!=='string' || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)) throw invalid();
  const trimmed=value.trim().normalize('NFC');
  if (!trimmed || [...trimmed].length>max) throw invalid();
  return trimmed;
}
function flag(value) {
  if (typeof value!=='boolean') throw invalid();
  return value;
}
function offset(params) {
  const value=Number(params.get('offset') || 0);
  if (!Number.isSafeInteger(value) || value<0 || value>2147483647) throw invalid();
  return value;
}
function page(rows,start,key) {
  const more=rows.length>50;
  if (more) rows.pop();
  return {[key]:rows,next:more ? start+50 : null};
}
async function roomScope(client,channel,write=false) {
  const {rows}=await client.query(`select ${schema}.is_member($1,false) as visible,${schema}.is_member($1,true) as writable`,[channel]);
  if (!rows[0].visible) throw invalid(404);
  if (write && !rows[0].writable) throw invalid(403);
}
function bookmarkUrl(value) {
  if (typeof value!=='string' || value.length>2048 || /[\s\u0000-\u001f\u007f]/u.test(value)) throw invalid();
  let url;
  try {url=new URL(value);} catch {throw invalid();}
  if (!['https:','http:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw invalid();
  let source=null;
  const host=url.hostname.toLowerCase().replace(/\.+$/,'');
  let pathname;
  try {pathname=decodeURIComponent(url.pathname);} catch {throw invalid();}
  if (['www.lawyeon-immigration.com','lawyeon-immigration.com'].includes(host) && /^\/team\/?$/i.test(pathname)) {
    const target=new URL('https://www.lawyeon-immigration.com/team/');
    if (url.search || url.hash) {
      source=id(url.searchParams.get('channel')); target.searchParams.set('channel',source);
      for (const field of ['thread','message']) if (url.searchParams.has(field)) target.searchParams.set(field,id(url.searchParams.get(field)));
    }
    url=target;
  }
  if (url.href.length>2048) throw invalid();
  return [url.href,source];
}
async function personal(client) {
  const {rows}=await client.query(`select ${schema}.get_personal_workspace() as data`);
  return rows[0].data;
}
async function sections(client,payload) {
  const section=id(payload.id);
  if (payload.action==='section-create') {
    const name=label(payload.name,72);
    const {rows}=await client.query(`insert into ${schema}.personal_sections(id,name) values($1,$2)
      on conflict do nothing returning id,name`,[section,name]);
    if (rows.length) return rows[0];
    const existing=await client.query(`select id,name from ${schema}.personal_sections where id=$1 or lower(name)=lower($2) order by (id=$1) desc limit 1`,[section,name]);
    if (!existing.rows.length) throw invalid(409);
    return existing.rows[0];
  }
  const expected=label(payload.expectedName,72);
  const prior=await client.query(`select name from ${schema}.personal_sections where id=$1 for update`,[section]);
  if (!prior.rows.length) throw invalid(404);
  const name=payload.action==='section-rename' ? label(payload.name,72) : null;
  if (name && prior.rows[0].name===name) return {id:section,name};
  if (prior.rows[0].name!==expected) throw invalid(409);
  if (name) await client.query(`update ${schema}.personal_sections set name=$2 where id=$1`,[section,name]);
  else await client.query(`delete from ${schema}.personal_sections where id=$1`,[section]);
  return {id:section,name};
}
async function roomPreference(client,payload,channel) {
  if (payload.action==='star') {
    await client.query(`insert into ${schema}.personal_rooms(channel_id,starred) values($1,$2)
      on conflict(staff_id,channel_id) do update set starred=excluded.starred`,[channel,flag(payload.active)]);
  } else {
    const section=payload.section===null?null:id(payload.section);
    if (section) {
      const {rowCount}=await client.query(`select id from ${schema}.personal_sections where id=$1`,[section]);
      if (!rowCount) throw invalid(404);
    }
    if (payload.action==='room-preference') {
      await client.query(`insert into ${schema}.personal_rooms(channel_id,section_id,starred) values($1,$2,$3)
        on conflict(staff_id,channel_id) do update set section_id=excluded.section_id,starred=excluded.starred`,
        [channel,section,flag(payload.starred)]);
    } else await client.query(`insert into ${schema}.personal_rooms(channel_id,section_id) values($1,$2)
      on conflict(staff_id,channel_id) do update set section_id=excluded.section_id`,[channel,section]);
  }
  return {ok:true};
}
async function follow(client,payload,channel) {
  const root=id(payload.root);
  if (payload.action==='seen') {
    if (typeof payload.through!=='string' || payload.through.length>36 || !Number.isFinite(Date.parse(payload.through))) throw invalid();
    await client.query(`update ${schema}.followed_threads set seen_through=greatest(seen_through,least($3::timestamptz,clock_timestamp()))
      where channel_id=$1 and root_id=$2`,[channel,root,payload.through]);
  } else if (flag(payload.active)) {
    const {rowCount}=await client.query(`select id from ${schema}.messages where channel_id=$1 and id=$2 and parent_id is null`,[channel,root]);
    if (!rowCount) throw invalid(404);
    await client.query(`insert into ${schema}.followed_threads(channel_id,root_id) values($1,$2) on conflict do nothing`,[channel,root]);
  } else await client.query(`delete from ${schema}.followed_threads where channel_id=$1 and root_id=$2`,[channel,root]);
  return {ok:true};
}
async function listThreads(client,start) {
  const {rows}=await client.query(`select f.channel_id,f.root_id,left(m.body,180) as body,
      ${schema}.visible_author(f.channel_id,m.id) as author_name,totals.replies,totals.unread,
      to_char(greatest(m.created_at,totals.latest) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as last_activity
    from ${schema}.followed_threads f join ${schema}.messages m on m.id=f.root_id and m.channel_id=f.channel_id
    cross join lateral (select count(*)::integer as replies,max(r.created_at) as latest,
      count(*) filter(where r.actor_id<>f.staff_id and r.created_at>f.seen_through)::integer as unread
      from ${schema}.messages r where r.channel_id=f.channel_id and r.parent_id=f.root_id and r.deleted_at is null) totals
    order by greatest(m.created_at,totals.latest) desc,f.root_id desc limit 51 offset $1`,[start]);
  return page(rows,start,'threads');
}
const bookmarkFields='id,channel_id,title,url,created_at,version';
async function bookmark(client,payload,channel) {
  const bookmarkId=id(payload.id), version=payload.version;
  if (!Number.isSafeInteger(version) || version<0 || version>2147483647) throw invalid();
  if (payload.action==='bookmark-delete') {
    if (!version) throw invalid();
    const {rowCount}=await client.query(`delete from ${schema}.room_bookmarks where id=$1 and channel_id=$2 and version=$3`,[bookmarkId,channel,version]);
    if (rowCount) return {deleted:true};
  } else {
    const title=label(payload.title,100),[url,linked]=bookmarkUrl(payload.url);
    if (linked) await roomScope(client,linked);
    const result = version===0
      ? await client.query(`insert into ${schema}.room_bookmarks(id,channel_id,title,url,linked_channel_id)
          values($1,$2,$3,$4,$5) on conflict do nothing returning ${bookmarkFields}`,[bookmarkId,channel,title,url,linked])
      : await client.query(`update ${schema}.room_bookmarks set title=$3,url=$4,linked_channel_id=$5
          where id=$1 and channel_id=$2 and version=$6 returning ${bookmarkFields}`,[bookmarkId,channel,title,url,linked,version]);
    if (result.rows.length) return {bookmark:result.rows[0]};
    const prior=await client.query(`select ${bookmarkFields} from ${schema}.room_bookmarks where id=$1 and channel_id=$2`,[bookmarkId,channel]);
    if (prior.rows[0]?.title===title && prior.rows[0].url===url) return {bookmark:prior.rows[0]};
    if (!prior.rows.length) throw invalid(404);
    throw invalid(409);
  }
  const {rowCount}=await client.query(`select id from ${schema}.room_bookmarks where id=$1 and channel_id=$2`,[bookmarkId,channel]);
  throw invalid(rowCount ? 409 : 404);
}
export async function personalWorkspaceRequest(client,method,url,payload) {
  const params=url.searchParams;
  if (method==='GET') {
    switch (params.get('view') || 'personal') {
      case 'personal': return personal(client);
      case 'threads': return listThreads(client,offset(params));
      case 'bookmarks': {
        const channel=id(params.get('channel')),start=offset(params); await roomScope(client,channel);
        const {rows}=await client.query(`select ${bookmarkFields} from ${schema}.room_bookmarks where channel_id=$1 order by created_at,id limit 51 offset $2`,[channel,start]);
        return page(rows,start,'bookmarks');
      }
      default: throw invalid();
    }
  }
  if (method!=='POST') throw invalid(405);
  const action=payload?.action;
  if (['section-create','section-rename','section-delete'].includes(action)) return sections(client,payload);
  const channel=id(payload?.channel), shared=action==='bookmark-save'||action==='bookmark-delete';
  await roomScope(client,channel,shared);
  if (shared) return bookmark(client,payload,channel);
  if (['star','section-assign','room-preference'].includes(action)) return roomPreference(client,payload,channel);
  if (action==='follow'||action==='seen') return follow(client,payload,channel);
  throw invalid();
}
