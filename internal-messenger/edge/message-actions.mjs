const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = (status=400) => Object.assign(new Error('Invalid message action'), { status });
const schema = 'lawyeon_messenger';

export const actionFields = `m.edited_at, m.deleted_at, m.revision,
  (m.actor_id=(select lawyeon_messenger.actor()) and m.display_author='staff') as is_own,
  exists(select 1 from lawyeon_messenger.message_pins p where p.message_id=m.id) as pinned,
  exists(select 1 from lawyeon_messenger.message_saves s where s.message_id=m.id) as saved`;

export async function handleMessageAction(client, staff, url, payload) {
  const channel = url.searchParams.get('channel');
  if (!staff?.id || !uuid.test(channel) || !uuid.test(payload?.messageId)) throw invalid();
  const { action, body, revision, active } = payload;
  if (action === 'purge') {
    if (!staff.deleted_messages) throw invalid(404);
    if (staff.can_manage_staff !== true) throw invalid(403);
    if (Object.keys(payload).some(k=>!['action','messageId','revision'].includes(k)) ||
        !Number.isInteger(revision) || revision<1 || revision>2147483647) throw invalid();
    await client.query(`select ${schema}.purge_deleted_message($1,$2,$3)`,[channel,payload.messageId,revision]);
    return {ok:true};
  }
  const changesMessage = action === 'edit' || action === 'delete';
  if (changesMessage) {
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647) throw invalid();
    if (action === 'edit' && (typeof body !== 'string' || body.length > 12000)) throw invalid();
  } else if (!['pin', 'save'].includes(action) || typeof active !== 'boolean') {
    throw invalid();
  }
  if (action === 'edit' && staff.relo_message_edits) {
    await client.query(`select ${schema}.edit_workspace_message($1,$2,$3,$4)`,
      [channel, payload.messageId, body.trim(), revision]);
    return {ok:true};
  }
  await client.query(`select ${schema}.change_message($1,$2,$3,$4,$5,$6)`,
    [channel, payload.messageId, action, action === 'edit' ? body.trim() : null,
      changesMessage ? revision : null, changesMessage ? null : active]);
  return { ok: true };
}

export async function listMarkedMessages(client, staff, url) {
  const view = url.searchParams.get('view');
  const channel = url.searchParams.get('channel');
  if (!staff?.id || !['pins', 'saved', 'deleted'].includes(view) || (view !== 'saved' && !uuid.test(channel))) throw invalid();
  const before = url.searchParams.get('before');
  const beforeId = url.searchParams.get('before_id');
  if (before !== null || beforeId !== null) {
    if (!uuid.test(beforeId) || typeof before !== 'string' || before.length > 48 || !Number.isFinite(Date.parse(before))) throw invalid();
  }
  if (view === 'deleted') {
    if (!staff.deleted_messages) throw invalid(404);
    if (staff.can_manage_staff !== true) throw invalid(403);
    const {rows} = await client.query(`select ${schema}.deleted_messages($1,$2,$3) as result`,[channel,before,beforeId]);
    return rows[0].result;
  }
  const table = view === 'pins' ? 'message_pins' : 'message_saves';
  const filter = view === 'pins' ? 'k.channel_id=$2::uuid' : 'k.staff_id=$2::uuid';
  const { rows } = await client.query(`select m.id,m.channel_id,m.parent_id,coalesce(m.parent_id,m.id) as root_id,
    m.body,m.attachment_only,m.created_at,m.display_author,${schema}.visible_author(m.channel_id,m.id) as author_name,
    case when c.kind='direct' then coalesce((
      select string_agg(person->>'name', ', ' order by person->>'name',person->>'id') from jsonb_array_elements(${schema}.channel_info(c.id)->'members') person
      where person->>'id'<>$1::uuid::text
    ),c.name) else c.name end as channel_name, k.created_at::text as marked_at
    from ${schema}.${table} k
    join ${schema}.messages m on m.id=k.message_id and m.channel_id=k.channel_id
    join ${schema}.channels c on c.id=m.channel_id
    where ${filter} and m.deleted_at is null and
      ($3::timestamptz is null or (k.created_at,k.message_id)<($3::timestamptz,$4::uuid))
    order by k.created_at desc,k.message_id desc limit 51`, [staff.id, view === 'pins' ? channel : staff.id, before, beforeId]);
  const more = rows.length > 50;
  if (more) rows.pop();
  const last = rows.at(-1);
  return { messages: rows, next: more ? { before: last.marked_at, before_id: last.id } : null };
}
