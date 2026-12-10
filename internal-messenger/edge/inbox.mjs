const inboxLimit = 50;
const mentionBatch = 128;

// Shared result shape. Both the selected messages and their channels are read as the employee's RLS role.
const projection = `
  select m.id, m.channel_id, m.parent_id, coalesce(m.parent_id,m.id) as root_id,
         m.body, m.created_at, m.display_author, m.attachment_only,
         lawyeon_messenger.visible_author(m.channel_id,m.id) as author_name,
         coalesce(
           case when c.kind='direct' then (
             select string_agg(member->>'name', ', ' order by member->>'name',member->>'id')
               from jsonb_array_elements(lawyeon_messenger.channel_info(c.id)->'members') member
              where member->>'id' <> $1::uuid::text
           ) end, c.name
         ) as channel_name,
         i.last_activity_at, i.replies
    from items i
    join lawyeon_messenger.messages m on m.id=i.id
    join lawyeon_messenger.channels c on c.id=m.channel_id
   order by i.last_activity_at desc, m.id desc`;

async function threads(client, staff) {
  const { rows } = await client.query(`
    with participation as (
      select distinct channel_id, coalesce(parent_id,id) as root_id
        from lawyeon_messenger.messages where actor_id=$1::uuid
    ), items as (
      select p.root_id as id, max(r.created_at) as last_activity_at, count(*)::integer as replies
        from participation p
        join lawyeon_messenger.messages r on r.channel_id=p.channel_id and r.parent_id=p.root_id
          ${staff.message_actions ? 'and r.deleted_at is null' : ''}
       group by p.channel_id,p.root_id
       order by last_activity_at desc, p.root_id desc limit $2
    )
    ${projection}`, [staff.id, inboxLimit]);
  return rows;
}

async function mentions(client, staff) {
  // Escape the stored display name as literal text; keep Unicode boundaries in sync with the composer.
  const name = staff.display_name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const token = new RegExp(`(^|[^\\p{L}\\p{N}\\p{M}_@.])@${escaped}(?=$|[^\\p{L}\\p{N}\\p{M}_])`, 'u');
  const ids = [];
  let beforeTime = null;
  let beforeId = null;
  while (ids.length < inboxLimit) {
    const { rows } = await client.query(`
      select id, body, created_at::text as cursor_time
        from lawyeon_messenger.messages
       where actor_id <> $1::uuid and not attachment_only and strpos(body,$2) > 0
         ${staff.message_actions ? 'and deleted_at is null' : ''}
         and ($3::timestamptz is null or (created_at,id) < ($3::timestamptz,$4::uuid))
       order by created_at desc,id desc limit $5`,
      [staff.id, '@' + name, beforeTime, beforeId, mentionBatch]);
    for (const message of rows) {
      if (token.test(message.body)) ids.push(message.id);
      if (ids.length === inboxLimit) break;
    }
    if (rows.length < mentionBatch) break;
    const last = rows[rows.length - 1];
    beforeTime = last.cursor_time;
    beforeId = last.id;
  }
  if (!ids.length) return [];
  const { rows } = await client.query(`
    with items as (
      select msg.id, msg.created_at as last_activity_at,
             (select count(*)::integer from lawyeon_messenger.messages r
               where r.channel_id=msg.channel_id and r.parent_id=coalesce(msg.parent_id,msg.id)) as replies
        from lawyeon_messenger.messages msg where msg.id=any($2::uuid[])
    )
    ${projection}`, [staff.id, ids]);
  return rows;
}

export async function getInbox(client, staff, view) {
  if (view === 'threads') return { messages: await threads(client, staff) };
  if (view === 'mentions') return { messages: await mentions(client, staff) };
  throw Object.assign(new Error('Invalid inbox view'), { status: 400 });
}
