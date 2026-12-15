import { getReactionLibrary, decorateChannels, decorateMessages, handleActivity } from './activity.mjs';
import { getInbox } from './inbox.mjs';
import { attachMetadata, downloadFile, fileLimits, parseFiles, storeFiles, verifyFileRetry } from './files.mjs';
import { actionFields, handleMessageAction, listMarkedMessages } from './message-actions.mjs';
import { listConversationFiles } from './conversation-files.mjs';
import { draftRequest, readDraft, writeDraft } from './drafts.mjs';
import { channelWorkRequest } from './channel-work.mjs';

import { governanceRequest } from './governance.mjs';
import { pushRequest } from './push-notifications.mjs';
import { teamDirectoryRequest } from './team-directory.mjs';
import { advancedSearch } from './advanced-search.mjs';
import { personalWorkspaceRequest } from './personal-workspace.mjs';
import { sharingRequest, attachForwarded } from './collaboration-sharing.mjs';
import { deliveryRequest } from './delivery.mjs';
import { lifecycleRequest } from './lifecycle.mjs';
import { handleWorkItems } from './work-items.mjs';
import { workflowRequest } from './workflows.mjs';
import { navigationRequest } from './navigation-admin.mjs';

const schema = 'lawyeon_messenger';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statuses = new Set(['진행 중', '자료 대기', '제출 완료', '종결']);
const casePhases = new Set(['inquiry', 'active', 'closed']);
const invalid = (status = 400) => Object.assign(new Error('Invalid request'), {status});

function id(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid();
  return value;
}

function displayName(row, ownId) {
  if (row.kind !== 'direct') return row.name;
  return row.members?.filter(member => member.id !== ownId).map(member => member.name).join(', ') || row.name;
}

async function channelManagementEnabled(client) {
  const {rows} = await client.query(`select bool_and(coalesce(has_function_privilege(current_user,
    to_regprocedure(signature), 'EXECUTE'), false)) as enabled
    from unnest($1::text[]) as functions(signature)`, [[
    schema+'.can_rename_channel(uuid)', schema+'.rename_channel(uuid,text,text)',
    schema+'.can_delete_channel(uuid)', schema+'.delete_channel(uuid,text)'
  ]]);
  return rows[0].enabled === true;
}

async function channelList(client, staff, sessionMarker) {
  const manageChannels = await channelManagementEnabled(client);
  const result = await client.query(`
    select c.id, c.kind, c.name, info->'members' as members,
           coalesce((to_jsonb(c)->>'is_group_dm')::boolean,false) as is_group_dm, to_jsonb(c)->>'archived_at' as archived_at,
           (select p.id from ${schema}.channels p where p.id = (to_jsonb(c)->>'parent_id')::uuid) as parent_id,
           to_jsonb(c)->>'sidebar_group' as sidebar_group, (to_jsonb(c)->>'sidebar_order')::int as sidebar_order,
           to_jsonb(c)->>'nav_id' as nav_id,
           ${staff.editable_navigation ? `(select p.nav_id from ${schema}.channels p where p.nav_id = c.nav_parent)` : "to_jsonb(c)->>'nav_parent'"} as nav_parent,
           (to_jsonb(c)->>'nav_visible')::boolean as nav_visible,
           (to_jsonb(c)->>'case_order')::integer as case_order,
           (to_jsonb(c)->>'nav_order')::int as nav_order, to_jsonb(c)->>'case_phase' as case_phase,
           info->>'status' as status, info->>'next_action' as next_action,
           ${staff.channel_invites ? schema+'.can_rename_channel(c.id) and '+schema+'.is_member(c.id,true)' : "coalesce((info->>'can_manage_members')::boolean, false)"} as can_add_members,
           ${manageChannels ? schema+'.can_rename_channel(c.id)' : 'false'} as can_rename,
           ${manageChannels ? schema+'.can_delete_channel(c.id)' : 'false'} as can_delete,
           ${staff.relo_replies && staff.can_manage_staff ? schema+'.can_reply_as_relo(c.id)' : 'false'} as can_reply_as_relo,
           ${schema}.is_member(c.id, true) as can_post
    from ${schema}.channels c
    cross join lateral ${schema}.channel_info(c.id) as details(info)
    order by c.created_at, c.id`);
  const channels = result.rows.map(row => ({...row, name: displayName(row, staff.id)}));
  const directory = await client.query(`select id, name from ${schema}.directory() order by name, id`);
  const automaticMembers = staff.team_enrollment
    ? (await client.query(`select ${schema}.default_channel_members() as ids`)).rows[0].ids
    : [];
  return {
    staff: {id: staff.id, name: staff.display_name, canPostAsRelo: channels.some(room => room.can_reply_as_relo), canManageStaff: staff.can_manage_staff, sessionMarker},
    channels: await decorateChannels(client, channels, staff.message_actions, staff.notification_preferences),
    directory: directory.rows,
    capabilities: { attachments: fileLimits, messageActions: staff.message_actions === true, conversationFiles: true,
      privateDrafts: staff.private_drafts === true, channelWork: staff.channel_work === true,
      channelRename: manageChannels, channelDelete: manageChannels,
      channelNavigation: staff.channel_navigation === true, defaultChannelMembers: automaticMembers,
      deletedMessages: staff.deleted_messages === true && staff.can_manage_staff === true, caseOrder: staff.case_order === true,
      delegatedChannelPosts: staff.relo_channel_posts === true,
      editableNavigation: staff.editable_navigation === true, channelInvites: staff.channel_invites === true,
      notificationPreferences:staff.notification_preferences, delivery:staff.delivery, sharing:staff.sharing, channelLifecycle:staff.channel_lifecycle,
      workItems:staff.work_items, workflows:staff.workflows, governance:staff.governance,
      teamDirectory:staff.team_directory, pushNotifications:staff.push_notifications, personalWorkspace:staff.personal_workspace, advancedSearch:staff.advanced_search, reactionLibrary:await getReactionLibrary(client) }
  };
}

async function manageChannel(client, channel, data) {
  if (!await channelManagementEnabled(client)) throw invalid(404);
  // Keep the exact old name for the compare-and-swap. Imported rooms may predate the 100-character creation limit.
  if (typeof data.expectedName !== 'string' || !data.expectedName.length || /[\u0000\ud800-\udfff]/u.test(data.expectedName)) throw invalid();
  if (data.action === 'delete') {
    const {rows} = await client.query(`select ${schema}.delete_channel($1,$2) as result`, [channel,data.expectedName]);
    return rows[0].result;
  }
  if (typeof data.name !== 'string' || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(data.name)) throw invalid();
  const name = data.name.trim();
  if (!name || [...name].length > 100) throw invalid();
  const {rows} = await client.query(`select ${schema}.rename_channel($1,$2,$3) as result`, [channel,name,data.expectedName]);
  return rows[0].result;
}

async function openChannel(client, data, staff) {
  if (!['case', 'direct'].includes(data?.kind) || !Array.isArray(data.members) || data.members.length > 200) throw invalid();
  if (data.kind === 'case' && staff.editable_navigation && !staff.can_manage_staff) throw invalid(403);
  const members = [...new Set(data.members.map(id))];
  const name = data.kind === 'case' && typeof data.name === 'string' ? data.name.trim() : '';
  if (data.kind === 'case' && (!name || name.length > 100)) throw invalid();
  if (data.casePhase !== undefined) {
    if (data.kind !== 'case' || !casePhases.has(data.casePhase)) throw invalid();
    if (!staff.channel_navigation) throw invalid(404);
    const {rows} = await client.query(`select ${schema}.open_case_channel($1,$2::uuid[],$3) as id`, [name,members,data.casePhase]);
    return rows[0];
  }
  if (data.kind === 'direct' && members.length !== 1) throw invalid();
  const {rows} = await client.query(`select ${schema}.open_channel($1, $2, $3::uuid[]) as id`, [data.kind, name, members]);
  return rows[0];
}

// Updating case_status may also move the room between the active and closed lists.
// Serialize the ordinary status form and the administrator's phase form before checking that transition.
async function lockCaseTransition(client, channel) {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 3028))', [channel]);
}

async function updateCase(client, staff, channel, data) {
  if (!statuses.has(data?.status) || typeof data.next_action !== 'string' || data.next_action.length > 500) throw invalid();
  if (staff.editable_navigation) {
    await lockCaseTransition(client, channel);
    if (!staff.can_manage_staff) {
      const {rows} = await client.query(`select case_phase from ${schema}.channels where id=$1`, [channel]);
      const phase = rows[0]?.case_phase;
      if (phase && (phase === 'closed') !== (data.status === '종결')) throw invalid(403);
    }
  }
  if (data.add_members !== undefined) {
    if (!Array.isArray(data.add_members) || data.add_members.length > 200) throw invalid();
    const members = [...new Set(data.add_members.map(id))];
    if (members.length) await client.query(`select ${schema}.add_case_members($1, $2::uuid[])`, [channel, members]);
  }
  await client.query(`select ${schema}.set_case_info($1, $2, $3)`, [channel, data.status, data.next_action.trim()]);
  return {ok: true};
}

async function approveStaff(client, staff, data) {
  if (!staff.can_manage_staff) throw invalid(403);
  const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const subject = data?.google_subject || null;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || name.length > 80 ||
      (subject !== null && (typeof subject !== 'string' || !/^\d{1,255}$/.test(subject)))) throw invalid();
  const {rows} = await client.query(`select ${schema}.approve_staff($1, $2, $3) as id`, [email, name, subject]);
  return rows[0];
}

const messageFields = `m.id, m.channel_id, m.parent_id, m.created_at, m.body, m.display_author, m.attachment_only,
  ${schema}.visible_author(m.channel_id, m.id) as author_name`;

function messageProjection(staff) {
  if (!staff.message_actions) return messageFields;
  // Older schemas have no delegated edit policy. Ownership still controls deletion.
  const canEditRelo = staff.relo_message_edits && staff.can_manage_staff
    ? `case when m.display_author='relo' and m.deleted_at is null then ${schema}.can_edit_relo(m.channel_id) else false end`
    : 'false';
  return `${messageFields}, ${actionFields}, ${canEditRelo} as can_edit_relo`;
}

async function visibleChannel(client, channel) {
  const {rowCount} = await client.query(`select id from ${schema}.channels where id = $1`, [channel]);
  if (!rowCount) throw invalid(404);
}

async function messageRoot(client, staff, channel, parent) {
  if (!parent) return null;
  const {rows} = await client.query(`select ${messageProjection(staff)} from ${schema}.messages m
    where m.channel_id = $1 and m.id = $2 and m.parent_id is null`, [channel, parent]);
  if (!rows.length) throw invalid(404);
  return rows[0];
}

async function messagePage(client, staff, url, channel, parent) {
  const cursor = url.searchParams.has('before') ? id(url.searchParams.get('before')) : null;
  const root = await messageRoot(client, staff, channel, parent);
  const {rows} = await client.query(`select ${messageProjection(staff)},
    (select count(*)::int from ${schema}.messages r where r.channel_id = m.channel_id and r.parent_id = m.id) as replies
    from ${schema}.messages m
    where m.channel_id = $1 and m.parent_id is not distinct from $2::uuid
    and ($3::uuid is null or (m.created_at, m.id) < (select p.created_at, p.id from ${schema}.messages p
      where p.channel_id = $1 and p.parent_id is not distinct from $2::uuid and p.id = $3))
    order by m.created_at desc, m.id desc limit 101`, [channel, parent, cursor]);
  const more = rows.length > 100;
  if (more) rows.pop();
  const nextCursor = more ? rows[rows.length - 1].id : null;
  const withReactions = await decorateMessages(client, root ? [...rows, root] : rows);
  const decorated = await attachMetadata(client, withReactions);
  if (staff.sharing) await attachForwarded(client,decorated);
  return {root: root ? decorated.pop() : null, messages: decorated.reverse(), nextCursor};
}

async function sendMessage(client, staff, channel, parent, data) {
  if (typeof data?.body !== 'string' || data.body.length > 12000) throw invalid();
  const delegated = data.author === 'relo';
  if (delegated) {
    if (!staff.can_manage_staff || !(staff.relo_channel_posts || (parent && staff.relo_replies))) throw invalid(403);
  } else if (data.author !== undefined && data.author !== 'staff') throw invalid(403);
  const requestId = data.request_id === undefined ? null : id(data.request_id);
  if (delegated && !requestId) throw invalid();
  const files = parseFiles(data.attachments);
  const caption = data.body.trim();
  if ((!caption && !files.length) || (files.length && !requestId)) throw invalid();
  const attachmentOnly = !caption;
  const body = caption || '첨부파일';
  if (delegated) {
    const procedure = staff.relo_channel_posts ? 'post_delegated_relo_message' : 'post_delegated_relo_reply';
    const {rows} = await client.query(`select ${schema}.${procedure}($1,$2,$3,$4,$5,$6::text[],$7::bytea[]) as posted`,
      [channel,parent,body,requestId,attachmentOnly,files.map(f=>f.name),files.map(f=>f.bytes)]);
    const {id: messageId, replayed} = rows[0].posted;
    const result = {id: messageId};
    if (staff.private_drafts && data.draft_version !== undefined) {
      result.draft = replayed ? await readDraft(client,channel,parent) : await writeDraft(client,channel,parent,'',data.draft_version);
    }
    return result;
  }
  if (requestId) {
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [staff.id + ':' + requestId]);
    const submitter = staff.relo_replies && staff.can_manage_staff ? 'coalesce(delegated_by, actor_id)' : 'actor_id';
    const {rows} = await client.query(`select id, channel_id, parent_id, body, attachment_only, display_author from ${schema}.messages
      where ${submitter} = $1 and request_id = $2`, [staff.id, requestId]);
    if (rows.length) {
      const prior = rows[0];
      if (prior.display_author !== 'staff' || prior.channel_id !== channel || prior.parent_id !== parent || prior.body !== body || prior.attachment_only !== attachmentOnly) throw invalid(409);
      if (staff.sharing && (await attachForwarded(client,[prior]))[0].forwarded) throw invalid(409);
      await verifyFileRetry(client, prior.id, files);
      if (staff.private_drafts && data.draft_version !== undefined) {
        // The first transaction already consumed the draft. A retry must preserve subsequent edits.
        return {id: prior.id, draft: await readDraft(client,channel,parent)};
      }
      return {id: prior.id};
    }
  }
  if (parent) await messageRoot(client, staff, channel, parent);
  const {rows} = await client.query(`insert into ${schema}.messages
    (channel_id, parent_id, actor_id, display_author, body, request_id, attachment_only)
    values ($1, $2, $3, 'staff', $4, $5, $6) returning id`, [channel, parent, staff.id, body, requestId, attachmentOnly]);
  await storeFiles(client, channel, rows[0].id, files);
  if (staff.private_drafts && data.draft_version !== undefined) {
    rows[0].draft = await writeDraft(client, channel, parent, '', data.draft_version);
  }
  return rows[0];
}

async function search(client, staff, url) {
  const term = (url.searchParams.get('q') || '').trim();
  if (!term || term.length > 200) throw invalid();
  const filters = {in: [], from: [], has: new Set(), before: [], after: []};
  const modifier = /(^|\s)(in|from|has|before|after):(?:"([^"]+)"|([^\s"]+))(?=\s|$)/gi;
  const freeText = term.replace(modifier, (original, space, modifierName, quoted, single) => {
    const key = modifierName.toLowerCase();
    const value = (quoted ?? single).trim();
    if (key === 'in' || key === 'from') {
      const name = value.replace(key === 'in' ? /^#/ : /^@/, '').trim();
      if (!name) return original;
      filters[key].push(name);
    } else if (key === 'has') {
      const kind = value.toLowerCase();
      if (kind !== 'link' && kind !== 'file') return original;
      filters.has.add(kind);
    } else {
      const instant = new Date(value + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') ||
          Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) throw invalid();
      filters[key].push(value);
    }
    return '';
  }).trim();
  const conditions = [];
  const values = [];
  function bind(value) {
    values.push(value);
    return '$' + values.length;
  }
  if (url.searchParams.has('channel')) conditions.push('m.channel_id = ' + bind(id(url.searchParams.get('channel'))) + '::uuid');
  if (staff.message_actions) conditions.push('m.deleted_at is null');
  if (freeText) {
    const needle = bind(freeText);
    conditions.push(`(strpos(lower(m.body), lower(${needle})) > 0 or exists (
      select 1 from ${schema}.message_files f where f.message_id = m.id and strpos(lower(f.name), lower(${needle})) > 0))`);
  }
  if (filters.in.length) {
    const names = bind(filters.in);
    const ownId = bind(staff.id);
    conditions.push(`exists (select 1 from unnest(${names}::text[]) as requested(name)
      where (c.kind <> 'direct' and lower(c.name) = lower(requested.name)) or
        (c.kind = 'direct' and exists (select 1 from jsonb_array_elements(${schema}.channel_info(c.id)->'members') as member
          where member->>'id' <> ${ownId}::text and lower(member->>'name') = lower(requested.name))))`);
  }
  if (filters.from.length) {
    const authors = bind(filters.from);
    conditions.push(`exists (select 1 from unnest(${authors}::text[]) as requested(name)
      where lower(${schema}.visible_author(m.channel_id, m.id)) = lower(requested.name))`);
  }
  if (filters.has.has('file')) conditions.push(`exists (select 1 from ${schema}.message_files f where f.message_id = m.id)`);
  if (filters.has.has('link')) conditions.push(`m.body ~* 'https?://[^[:space:]<>"'']+'`);
  if (filters.after.length) {
    const earliest = filters.after.sort().at(-1);
    conditions.push(`m.created_at >= (${bind(earliest)}::date::timestamp at time zone 'Asia/Seoul')`);
  }
  if (filters.before.length) {
    const latest = filters.before.sort()[0];
    conditions.push(`m.created_at < (${bind(latest)}::date::timestamp at time zone 'Asia/Seoul')`);
  }
  const {rows} = await client.query(`select ${messageProjection(staff)}, c.kind, c.name,
    case when c.kind = 'direct' then ${schema}.channel_info(c.id)->'members' end as members
    from ${schema}.messages m join ${schema}.channels c on c.id = m.channel_id
    where ${conditions.join(' and ')}
    order by m.created_at desc, m.id desc limit 50`, values);
  const withFiles = await attachMetadata(client, rows);
  return {messages: withFiles.map(row => {
    const {kind, name, members, ...message} = row;
    return {...message, channel_name: displayName({kind, name, members}, staff.id)};
  })};
}

export async function workspaceRequest(client, staff, {method, route, url, payload, sessionMarker}) {
  if (route === 'navigation' && staff.editable_navigation) return navigationRequest(client,staff,method,payload);
  if (route === 'push-notifications' && staff.push_notifications) return pushRequest(client,staff,{method,url,payload});
  if (route === 'team-directory' && staff.team_directory) return teamDirectoryRequest(client,method,url,payload,staff);
  if (route === 'personal-workspace' && staff.personal_workspace) return personalWorkspaceRequest(client,method,url,payload);
  if (route === 'governance' && staff.governance) {
    const channel = id(url.searchParams.get('channel'));
    await visibleChannel(client,channel);
    return governanceRequest(client,channel,method,url.searchParams,payload);
  }
  if (route === 'delivery' && staff.delivery) return deliveryRequest(client,staff,{method,url,payload});
  if (route === 'sharing' && staff.sharing && method === 'POST') return sharingRequest(client,payload);
  if (route === 'channel-lifecycle' && staff.channel_lifecycle) return lifecycleRequest(client,method,url,payload);
  if (route === 'work-items' && staff.work_items) return handleWorkItems(client,staff,{method,url,payload});
  if (route === 'workflows' && staff.workflows) {
    const channel = id(url.searchParams.get('channel'));
    await visibleChannel(client,channel);
    return workflowRequest(client,channel,method,url,payload);
  }
  if (route === 'drafts' && staff.private_drafts) return draftRequest(client, method, url, payload);
  if (method === 'GET' && route === 'channels') return channelList(client, staff, sessionMarker);
  if (method === 'POST' && route === 'channels') return openChannel(client, payload, staff);
  if (method === 'POST' && route === 'staff') return approveStaff(client, staff, payload);
  if (method === 'GET' && route === 'search') {
    if (staff.advanced_search) return advancedSearch(client,staff,url,{messageProjection,displayName,attachMetadata});
    return search(client,staff,url);
  }
  if (method === 'GET' && route === 'inbox') {
    const result = await getInbox(client, staff, url.searchParams.get('view'));
    return {...result, messages: await attachMetadata(client, await decorateMessages(client, result.messages))};
  }
  if (staff.message_actions && method === 'GET' && route === 'message-list') {
    if (url.searchParams.get('view') === 'deleted') return listMarkedMessages(client, staff, url);
    const result = await listMarkedMessages(client, staff, url);
    return {...result, messages: await attachMetadata(client, await decorateMessages(client, result.messages))};
  }
  if (staff.message_actions && method === 'POST' && route === 'message-action') return handleMessageAction(client, staff, url, payload);
  const channelWork = route === 'channel-work' && staff.channel_work;
  if (!channelWork && !['channel-info', 'messages', 'reaction', 'read', 'file', 'conversation-files'].includes(route)) throw invalid(404);
  const channel = id(url.searchParams.get('channel'));
  await visibleChannel(client, channel);
  if (route === 'channel-info' && method === 'POST' && (payload?.action === 'rename' || payload?.action === 'delete')) {
    return manageChannel(client, channel, payload);
  }
  if (route === 'channel-info' && method === 'POST' && payload?.action === 'invite') {
    if (!staff.channel_invites) throw invalid(404);
    if (!Array.isArray(payload.members) || payload.members.length < 1 || payload.members.length > 200) throw invalid();
    const members = [...new Set(payload.members.map(id))];
    const {rows} = await client.query(`select ${schema}.invite_channel_members($1,$2::uuid[]) as added`,[channel,members]);
    return {ok:true,added:rows[0].added};
  }
  if (route === 'channel-info' && method === 'POST' && payload?.action === 'phase') {
    if (!staff.channel_navigation) throw invalid(404);
    if (staff.editable_navigation && !staff.can_manage_staff) throw invalid(403);
    if (!casePhases.has(payload.phase) || !casePhases.has(payload.expectedPhase)) throw invalid();
    if (staff.editable_navigation) await lockCaseTransition(client, channel);
    const {rows} = await client.query(`select ${schema}.set_case_phase($1::uuid,$2,$3) as result`, [channel,payload.phase,payload.expectedPhase]);
    if (rows[0].result.conflict) throw invalid(409);
    return rows[0].result;
  }
  if (channelWork) return channelWorkRequest(client, channel, method, url.searchParams, payload);
  if (route === 'conversation-files' && method === 'GET') return listConversationFiles(client, channel, url.searchParams, staff.message_actions);
  if (route === 'file' && method === 'GET') return downloadFile(client, channel, id(url.searchParams.get('id')), staff.message_actions);
  if (route === 'channel-info' && method === 'POST') return updateCase(client, staff, channel, payload);
  if (route === 'reaction' || route === 'read') return handleActivity(client, {method, route, channel, payload, replyReads:staff.notification_preferences, messageActions: staff.message_actions});
  if (route !== 'messages') throw invalid(405);
  const parent = url.searchParams.has('parent') ? id(url.searchParams.get('parent')) : null;
  if (method === 'GET') return messagePage(client, staff, url, channel, parent);
  if (method === 'POST') return sendMessage(client, staff, channel, parent, payload);
  throw invalid(405);
}
