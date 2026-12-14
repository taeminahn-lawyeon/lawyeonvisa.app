import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const schema = 'lawyeon_messenger';
const bot = '626f7400-0000-4000-8000-000000000001';
const messages = (channel, parent) => 'messages?channel=' + channel + (parent ? '&parent=' + parent : '');
const delegated = () => ({body:'Reply prepared by Relo', author:'relo', request_id:randomUUID()});

export async function verifyDelegatedReplies({admin, json, request, manager, teammate, outsider, direct, schemaVersion}) {
  const {staff:ahn,capabilities} = await json(manager, 'channels');
  const channelPosts = schemaVersion >= 41;
  assert.equal(capabilities.delegatedChannelPosts, channelPosts);
  const {staff:colleague} = await json(teammate, 'channels');
  assert.equal(ahn.canPostAsRelo, true);
  assert.equal(colleague.canPostAsRelo, false);
  const {id:room} = await json(manager, 'channels', {kind:'case', name:'Delegated reply test', members:[colleague.id]});
  const canDelegate = async (session, id) => (await json(session, 'channels')).channels.find(c => c.id === id)?.can_reply_as_relo;
  assert.equal(await canDelegate(manager, room), true);
  assert.equal(await canDelegate(teammate, room), false);
  assert.equal(await canDelegate(manager, direct), false);

  const root = await json(teammate, messages(room), {body:'Case thread', request_id:randomUUID()});
  const thread = messages(room, root.id);
  const draft = 'drafts?channel=' + room + '&parent=' + root.id;
  const dmRoot = await json(manager, messages(direct), {body:'Private thread', request_id:randomUUID()});
  await json(null, thread, delegated(), 401);
  await json(outsider, thread, delegated(), 404);
  await json(teammate, thread, delegated(), 403);
  await json(manager, messages(direct, dmRoot.id), delegated(), 403);
  await json(manager, messages(room, dmRoot.id), delegated(), 404);
  if (!channelPosts) await json(manager, messages(room), delegated(), 403);
  await json(manager, thread, {author:'relo', body:'No idempotency key'}, 400);

  const text = 'Delegated reply with attachment';
  const attachment = {name:'thread-note.txt', data:Buffer.from('Private fixture').toString('base64')};
  const saved = await json(manager, draft, {body:text, version:0}, 200);
  const post = {...delegated(), body:text, attachments:[attachment], draft_version:saved.version};
  const [sent, retry] = await Promise.all([json(manager, thread, post), json(manager, thread, post)]);
  assert.equal(sent.id, retry.id);
  assert.equal((await json(manager, draft)).body, '');
  const newer = await json(manager, draft, {body:'Next reply', version:saved.version + 1}, 200);
  assert.equal((await json(manager, thread, post)).id, sent.id);
  assert.equal((await json(manager, draft)).version, newer.version);
  assert.equal((await json(manager, draft)).body, newer.body);

  const page = await json(teammate, thread);
  assert.equal(page.messages.length, 1);
  const [reply] = page.messages;
  assert.equal(reply.id, sent.id);
  assert.equal(reply.author_name, 'Relo');
  assert.equal(reply.display_author, 'relo');
  assert.equal(reply.attachments.length, 1);
  const file = 'file?channel=' + room + '&id=' + reply.attachments[0].id;
  const downloaded = await request(teammate, file);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(attachment.data, 'base64'));
  assert.equal((await request(outsider, file)).status, 404);

  const audit = async id => (await admin.query('select actor_id, delegated_by from ' + schema + '.messages where id=$1', [id])).rows[0];
  assert.deepEqual(await audit(sent.id), {actor_id:bot, delegated_by:ahn.id});
  if (channelPosts) {
    const channelRoute = messages(room);
    await json(teammate, channelRoute, delegated(), 403);
    await json(outsider, channelRoute, delegated(), 404);
    await json(manager, messages(direct), delegated(), 403);
    await json(manager, channelRoute, {author:'relo',body:'Missing request ID'}, 400);
    const channelDraft = 'drafts?channel=' + room;
    const savedDraft = await json(manager, channelDraft, {body:'Prepared announcement',version:0}, 200);
    const announcement = {...delegated(),body:'',attachments:[attachment],draft_version:savedDraft.version};
    const [posted, repeated] = await Promise.all([json(manager,channelRoute,announcement),json(manager,channelRoute,announcement)]);
    assert.equal(posted.id,repeated.id);
    assert.deepEqual(await audit(posted.id),{actor_id:bot,delegated_by:ahn.id});
    const item = (await json(teammate,channelRoute)).messages.find(m=>m.id===posted.id);
    assert.equal(item.author_name,'Relo');
    assert.equal(item.attachment_only,true);
    assert.equal(item.attachments[0].name,attachment.name);
    const cleared = await json(manager,channelDraft);
    assert.equal(cleared.body,'');
    const next = await json(manager,channelDraft,{body:'Next announcement',version:cleared.version},200);
    assert.equal((await json(manager,channelRoute,announcement)).id,posted.id);
    assert.equal((await json(manager,channelDraft)).version,next.version);
    await json(manager,channelRoute,{...announcement,author:'staff'},409);
    await json(manager,thread,announcement,409);
    await json(manager,channelRoute,{...announcement,body:'Changed'},409);
    assert.equal((await json(manager,channelDraft)).body,'Next announcement');
  }
  await json(manager, messages(room, sent.id), delegated(), 404);
  await json(manager, thread, {...post, body:'Different retry'}, 409);
  await json(manager, thread, {...post, author:'staff'}, 409);
  const human = {body:'Ordinary human reply', request_id:randomUUID()};
  const personal = await json(manager, thread, human);
  assert.deepEqual(await audit(personal.id), {actor_id:ahn.id, delegated_by:null});
  await json(manager, thread, {...human, author:'relo'}, 409);
  const fileOnly = await json(manager, thread, {...delegated(), body:'', attachments:[attachment]});
  const fileMessage = (await json(teammate, thread)).messages.find(m => m.id === fileOnly.id);
  assert.equal(fileMessage.attachment_only, true);
  assert.equal(fileMessage.author_name, 'Relo');
  assert.equal(fileMessage.attachments[0].name, attachment.name);

  const membership = schema + '.channel_members';
  await admin.query('update ' + membership + ' set can_post=false where channel_id=$1 and staff_id=$2', [room, ahn.id]);
  assert.equal(await canDelegate(manager, room), false);
  await json(manager, thread, delegated(), 403);
  await admin.query('update ' + membership + ' set can_post=true where channel_id=$1 and staff_id=$2', [room, ahn.id]);
  await admin.query('update ' + membership + ' set can_post=false where channel_id=$1 and staff_id=$2', [room, bot]);
  assert.equal(await canDelegate(manager, room), false);
  await json(manager, thread, delegated(), 403);
  await admin.query('delete from ' + membership + ' where channel_id=$1 and staff_id=$2', [room, bot]);
  await json(manager, thread, delegated(), 403);
  await admin.query('insert into ' + membership + '(channel_id,staff_id) values($1,$2)', [room, bot]);
  assert.equal(await canDelegate(manager, room), true);
  await admin.query('update ' + schema + '.staff set enabled=false where id=$1', [bot]);
  try {
    assert.equal(await canDelegate(manager, room), false);
    await json(manager, thread, delegated(), 403);
  } finally {
    await admin.query('update ' + schema + '.staff set enabled=true where id=$1', [bot]);
  }
  const lifecycle = 'channel-lifecycle?channel=' + room;
  const current = await json(manager, lifecycle);
  await json(manager, lifecycle, {action:'archive', version:current.version}, 200);
  assert.equal(await canDelegate(manager, room), false);
  await json(manager, thread, delegated(), 403);
  if (channelPosts) await json(manager, messages(room), delegated(), 403);
}
