import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function verifyChannelNavigation({json, manager, teammate, outsider, colleague, admin, privateCase, direct, schemaVersion}) {
  const roster = session => json(session, 'channels');
  const room = async (session, id) => (await roster(session)).channels.find(item => item.id === id);
  const change = (session, id, phase, expectedPhase, status = 200) =>
    json(session, 'channel-info?channel=' + id, {action:'phase', phase, expectedPhase}, status);
  const create = (name, casePhase, status = 201) => json(manager, 'channels', {
    kind:'case', name, members:[colleague.id], casePhase
  }, status);
  const initial = await roster(manager);
  assert.equal(initial.capabilities.channelNavigation, schemaVersion >= 24);
  const metadata = item => [item.nav_id, item.nav_parent, item.nav_order, item.case_phase];
  if (schemaVersion < 24) {
    assert.ok(initial.channels.length > 0);
    for (const item of initial.channels) assert.deepEqual(metadata(item), [null,null,null,null]);
    await create('Case phase unavailable', 'inquiry', 404);
    await change(manager, privateCase, 'inquiry', 'active', 404);
    return;
  }

  const branches = schemaVersion >= 25 ? [
    [null, ['operations','business']],
    ['operations', ['finance','hr','infrastructure','general_affairs','assembly']],
    ['business', ['inquiries','active_cases','closed_cases','sales','new_business']]
  ] : [
    [null, ['operations','business','assembly']],
    ['operations', ['finance','hr','infrastructure','general_affairs']],
    ['business', ['cases','sales','new_business']],
    ['cases', ['inquiries','active_cases','closed_cases']]
  ];
  for (const [parent, keys] of branches) {
    const items = keys.map(key => initial.channels.find(c => c.nav_id === key));
    assert.ok(items.every(Boolean), 'Preconfigured organizational rooms are accessible to the fixture administrator');
    assert.deepEqual(items.map(c => c.nav_parent), keys.map(() => parent));
    assert.ok(items.every(c => c.case_phase === null && Number.isInteger(c.nav_order) && !c.can_delete));
    assert.deepEqual([...items].sort((a,b) => a.nav_order - b.nav_order).map(c => c.nav_id), keys);
    assert.equal(new Set(items.map(c => c.nav_order)).size, items.length);
  }
  const root = initial.channels.find(c => c.nav_id === 'cases');
  assert.deepEqual(metadata(await room(manager, direct)), [null,null,null,null]);
  assert.equal((await room(manager, privateCase)).case_phase, 'active');
  assert.equal((await room(teammate, privateCase)).parent_id, null);
  assert.ok(!(await roster(teammate)).channels.some(c => c.nav_id === 'cases'));
  await create('Invalid phase', 'pending', 400);
  await json(manager, 'channels', {kind:'direct',members:[colleague.id],casePhase:'active'}, 400);

  const managed = schemaVersion >= 26;
  if (managed) {
    for (const extra of [{}, {casePhase:'inquiry'}]) {
      await json(teammate,'channels',{kind:'case',name:'Restricted new case',members:[],...extra},403);
    }
    assert.ok(!(await roster(manager)).channels.some(c => c.name === 'Restricted new case'));
  }
  const phaseEditor = managed ? manager : teammate;
  const {id} = await create('Navigation phase test', 'inquiry');
  const first = await room(manager,id);
  assert.deepEqual(metadata(first), [null,null,null,'inquiry']);
  assert.equal(first.parent_id,root.id);
  assert.equal(await room(outsider,id),undefined);
  const post = await json(manager, 'messages?channel=' + id, {request_id:randomUUID(),body:'Phase history fixture'});
  const thread = 'messages?channel=' + id + '&parent=' + post.id;
  const reply = await json(teammate, thread, {request_id:randomUUID(),body:'Participant reply'});
  await change(outsider, id, 'active', 'inquiry', 404);
  await change(manager, direct, 'inquiry', 'active', 400);
  await change(manager, root.id, 'inquiry', 'active', 400);
  await change(manager, id, 'later', 'inquiry', 400);
  await change(manager, id, 'active', 'unknown', 400);
  if (managed) {
    await change(teammate,id,'active','inquiry',403);
    await change(teammate,id,'inquiry','inquiry',403);
    await json(teammate,'channel-info?channel='+id,{status:'종결',next_action:'Blocked indirect transition'},403);
    assert.equal((await room(teammate,id)).case_phase,'inquiry');
    await json(teammate,'channel-info?channel='+id,{status:'자료 대기',next_action:'Allowed within the inquiry list'},200);
    assert.equal((await room(teammate,id)).case_phase,'inquiry');
  }
  const changed = await change(phaseEditor, id, 'active', 'inquiry');
  assert.deepEqual([changed.id,changed.case_phase,changed.conflict], [id,'active',false]);
  assert.equal((await change(phaseEditor,id,'active','inquiry')).conflict,false);
  await change(phaseEditor, id, 'closed', 'inquiry', 409);
  assert.equal((await room(manager,id)).case_phase,'active');
  const status = async (value, next) => json(manager,'channel-info?channel=' + id,{status:value,next_action:next},200);
  await status('자료 대기','Waiting on documents');
  await change(manager,id,'inquiry','active');
  assert.equal((await room(manager,id)).status,'자료 대기');
  await change(phaseEditor,id,'closed','inquiry');
  const closed = await room(manager,id);
  assert.deepEqual([closed.case_phase,closed.status,closed.next_action],['closed','종결','Waiting on documents']);
  if (managed) {
    await json(teammate,'channel-info?channel='+id,{status:'진행 중',next_action:'Blocked reopen'},403);
    assert.equal((await room(teammate,id)).next_action,'Waiting on documents');
    await json(teammate,'channel-info?channel='+id,{status:'종결',next_action:'Allowed note on closed case'},200);
    assert.equal((await room(teammate,id)).case_phase,'closed');
  }
  await status('제출 완료','Receipt on file');
  assert.equal((await room(manager,id)).case_phase,'active');
  await status('종결','Finished');
  assert.equal((await room(manager,id)).case_phase,'closed');
  await change(manager,id,'inquiry','closed');
  const reopened = await room(teammate,id);
  assert.deepEqual([reopened.case_phase,reopened.status,reopened.next_action],['inquiry','진행 중','Finished']);
  assert.deepEqual(reopened.members,first.members);
  assert.deepEqual((await json(teammate,'messages?channel=' + id)).messages.map(m => m.id),[post.id]);
  assert.deepEqual((await json(manager,thread)).messages.map(m => m.id),[reply.id]);
  await admin.query('update lawyeon_messenger.channel_members set can_post=false where channel_id=$1 and staff_id=$2',[id,colleague.id]);
  await change(teammate,id,'closed','inquiry',403);
  assert.equal((await room(teammate,id)).case_phase,'inquiry');
  const finished = await create('Already completed fixture','closed');
  const imported = await room(manager,finished.id);
  assert.deepEqual([imported.status,imported.case_phase],['종결','closed']);
}
