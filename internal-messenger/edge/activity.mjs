const emojis = new Set(['👍', '✅', '👀', '🙌', '❤️', '🎉', '🙏', '💡']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function rejected(status) {
  return Object.assign(new Error('Request rejected'), { status });
}

async function hasReactionLibrary(client) {
  const {rows} = await client.query(`select coalesce(has_function_privilege(current_user,
    to_regprocedure('lawyeon_messenger.reaction_library()'),'EXECUTE'),false) as enabled`);
  return rows[0]?.enabled === true;
}

export async function getReactionLibrary(client) {
  if (!await hasReactionLibrary(client)) return null;
  const {rows} = await client.query('select emoji,label,category from lawyeon_messenger.reaction_library() order by ordinal');
  return rows;
}

async function allowedReaction(client, emoji) {
  if (typeof emoji !== 'string' || !emoji || emoji.length > 32) return false;
  if (emojis.has(emoji)) return true;
  if (!await hasReactionLibrary(client)) return false;
  const {rows} = await client.query('select lawyeon_messenger.supports_reaction($1) as allowed',[emoji]);
  return rows[0]?.allowed === true;
}

export async function decorateMessages(client, messages) {
  if (!messages.length) return messages;
  const { rows } = await client.query(`
    select message_id, emoji, count(*)::integer as count,
           bool_or(staff_id = (select lawyeon_messenger.actor())) as mine
      from lawyeon_messenger.reactions
     where message_id = any($1::uuid[])
     group by message_id, emoji
     order by message_id, emoji`, [messages.map(message => message.id)]);
  const byMessage = new Map();
  for (const { message_id, ...reaction } of rows) {
    if (!byMessage.has(message_id)) byMessage.set(message_id, []);
    byMessage.get(message_id).push(reaction);
  }
  return messages.map(message => ({ ...message, reactions: byMessage.get(message.id) ?? [] }));
}

export async function decorateChannels(client, channels, messageActions, replyReads=false) {
  if (!channels.length) return channels;
  if (replyReads) {
    // The channel cursor tracks activity seen in the sidebar. An unopened
    // thread keeps its own unread destination even after that cursor advances.
    const {rows}=await client.query(`
      select m.channel_id, count(*)::int as unread,
        count(m.parent_id)::int as unread_replies,
        (array_agg(m.id order by m.created_at desc,m.id desc) filter(where m.parent_id is not null
          and (cr.read_at is null or (m.created_at,m.id)>(cr.read_at,cr.read_id))))[1] as latest_unseen_reply,
        (array_agg(m.id order by m.created_at,m.id) filter(where m.parent_id is null))[1] as first_unread_id,
        (array_agg(m.parent_id order by m.created_at,m.id) filter(where m.parent_id is not null))[1] as unread_root,
        (array_agg(m.id order by m.created_at,m.id) filter(where m.parent_id is not null))[1] as unread_reply
      from lawyeon_messenger.messages m
      left join lawyeon_messenger.channel_reads cr on cr.channel_id=m.channel_id and cr.staff_id=(select lawyeon_messenger.actor())
      left join lawyeon_messenger.reply_reads tr on tr.channel_id=m.channel_id and tr.root_id=m.parent_id and tr.staff_id=(select lawyeon_messenger.actor())
      where m.channel_id=any($1::uuid[]) and m.deleted_at is null and m.actor_id<>(select lawyeon_messenger.actor())
        and case when m.parent_id is null then cr.read_at is null or (m.created_at,m.id)>(cr.read_at,cr.read_id)
          else tr.read_at is null or (m.created_at,m.id)>(tr.read_at,tr.read_id) end
      group by m.channel_id`,[channels.map(c=>c.id)]);
    const counts=new Map(rows.map(({channel_id,...data})=>[channel_id,data]));
    return channels.map(c=>({...c,...(counts.get(c.id) || {unread:0,unread_replies:0,latest_unseen_reply:null})}));
  }
  const { rows } = await client.query(`
    select m.channel_id, count(*)::int as unread
      from lawyeon_messenger.messages m
      left join lawyeon_messenger.channel_reads r
        on r.channel_id = m.channel_id and r.staff_id = (select lawyeon_messenger.actor())
     where m.channel_id = any($1::uuid[]) and m.parent_id is null ${messageActions ? 'and m.deleted_at is null' : ''}
       and m.actor_id <> (select lawyeon_messenger.actor())
       and (r.read_at is null or (m.created_at, m.id) > (r.read_at, r.read_id))
     group by m.channel_id`, [channels.map(channel => channel.id)]);
  const unread = new Map(rows.map(row => [row.channel_id, row.unread]));
  return channels.map(channel => ({ ...channel, unread: unread.get(channel.id) ?? 0 }));
}

export async function handleActivity(client, { route, method, channel, payload, messageActions, replyReads }) {
  if (method !== 'POST') throw rejected(405);
  if (!uuid.test(channel) || !uuid.test(payload?.messageId)) throw rejected(400);
  const id = payload.messageId;
  if (route === 'read') {
    if (payload.parentId != null) {
      if (!replyReads || !uuid.test(payload.parentId)) throw rejected(400);
      await client.query('select lawyeon_messenger.mark_replies_read($1,$2,$3)', [channel,payload.parentId,id]);
      return {ok:true};
    }
    const activity = payload.activityId ?? null;
    if (activity !== null && (!replyReads || !uuid.test(activity))) throw rejected(400);
    // Bound the channel acknowledgement to the snapshot shown by the client.
    // A later roster may already include a reply to a post that the current
    // timeline hasn't loaded. Never skip such a post or advance reply_reads.
    const target = await client.query(`
      select case when (a.created_at,a.id) > (m.created_at,m.id) and not exists (
        select 1 from lawyeon_messenger.messages newer
        where newer.channel_id=m.channel_id and newer.parent_id is null
          and (newer.created_at,newer.id) > (m.created_at,m.id)
          and (newer.created_at,newer.id) <= (a.created_at,a.id)
      ) then a.id else m.id end as through_id
      from lawyeon_messenger.messages m
      left join lawyeon_messenger.messages a on a.channel_id=m.channel_id and a.id=$3 and a.parent_id is not null
      where m.channel_id=$1 and m.id=$2 and m.parent_id is null
        and ($3::uuid is null or a.id is not null)`, [channel, id, activity]);
    if (!target.rowCount) throw rejected(404);
    // Copy the database timestamp directly so sub-millisecond precision survives.
    await client.query(`
      insert into lawyeon_messenger.channel_reads as r (staff_id, channel_id, read_id, read_at)
      select (select lawyeon_messenger.actor()), channel_id, id, created_at
        from lawyeon_messenger.messages where channel_id = $1 and id = $2
      on conflict (staff_id, channel_id) do update
         set read_id = excluded.read_id, read_at = excluded.read_at
       where (excluded.read_at, excluded.read_id) > (r.read_at, r.read_id)`, [channel, target.rows[0].through_id]);
    return { ok: true };
  }

  if (route !== 'reaction') throw rejected(404);
  if (typeof payload.active !== 'boolean' || !await allowedReaction(client,payload.emoji)) throw rejected(400);
  const target = await client.query(`
    select 1 from lawyeon_messenger.messages
     where channel_id = $1 and id = $2 and lawyeon_messenger.is_member(channel_id, true)
       ${messageActions ? 'and deleted_at is null' : ''}`, [channel, id]);
  if (!target.rowCount) throw rejected(404);
  const values = [channel, id, payload.emoji];
  if (payload.active) {
    await client.query(`
      insert into lawyeon_messenger.reactions (channel_id, message_id, emoji, staff_id)
      values ($1, $2, $3, lawyeon_messenger.actor())
      on conflict (message_id, emoji, staff_id) do nothing`, values);
  } else {
    await client.query(`
      delete from lawyeon_messenger.reactions
       where channel_id = $1 and message_id = $2 and emoji = $3
         and staff_id = (select lawyeon_messenger.actor())`, values);
  }
  const [message] = await decorateMessages(client, [{ id }]);
  return { reactions: message.reactions };
}
