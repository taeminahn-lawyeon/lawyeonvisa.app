const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cursorTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

// Called only after visibleChannel() in the authenticated, member-scoped transaction.
export async function listConversationFiles(client, channel, params, messageActions) {
  const before = params.get('before');
  const message = params.get('before_id');
  const position = params.get('position');
  if ([before, message, position].some(value => value !== null) &&
      (!cursorTime.test(before || '') || !Number.isFinite(Date.parse(before)) ||
       !uuid.test(message || '') || !/^[0-3]$/.test(position || ''))) {
    throw Object.assign(new Error('Invalid file cursor'), {status: 400});
  }
  const schema = 'lawyeon_messenger';
  const {rows} = await client.query(`select f.id,f.name,f.size,f.position,m.id as message_id,m.parent_id,
      coalesce(m.parent_id,m.id) as root_id,
      to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      ${schema}.visible_author(m.channel_id,m.id) as author_name
    from ${schema}.messages m
    join ${schema}.message_files f on f.message_id=m.id and f.channel_id=m.channel_id
    where m.channel_id=$1 ${messageActions ? 'and m.deleted_at is null' : ''}
      and ($2::timestamptz is null or (m.created_at,m.id)<($2,$3::uuid)
        or (m.created_at=$2 and m.id=$3 and f.position>$4::smallint))
    order by m.created_at desc,m.id desc,f.position asc limit 51`,
  [channel,before,message,position]);
  const more = rows.length > 50;
  if (more) rows.pop();
  const last = rows.at(-1);
  return {files: rows, next: more ? {before:last.created_at, before_id:last.message_id, position:last.position} : null};
}
