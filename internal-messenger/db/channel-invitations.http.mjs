import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const schema = 'lawyeon_messenger';
const relo = '626f7400-0000-4000-8000-000000000001';

export async function verifyChannelInvites({admin,json,manager,teammate,outsider,direct}) {
  const roster = session => json(session,'channels');
  const room = async (session,id) => (await roster(session)).channels.find(c => c.id === id);
  const endpoint = id => 'channel-info?channel=' + id;
  const invite = (session,id,members,status=200) => json(session,endpoint(id),{action:'invite',members},status);
  const {staff:operator,channels} = await roster(manager);
  const {staff:prospect} = await roster(teammate);
  const {staff:other} = await roster(outsider);
  const notice = channels.find(c => c.kind === 'announcement');
  const operations = channels.find(c => c.nav_id === 'operations');
  assert.ok(notice.can_add_members);
  assert.ok(operations.can_add_members);
  const {id} = await json(manager,'channels',{kind:'case',name:'Invitation regression',casePhase:'inquiry',members:[]});
  const status = '자료 대기', next_action = 'Review the unchanged case notes';
  await json(manager,endpoint(id),{status,next_action},200);
  assert.ok(!(await room(teammate,id)));
  await invite(null,id,[prospect.id],401);
  await invite(outsider,id,[other.id],404);
  await invite(manager,id,[],400);
  await invite(manager,id,['invalid'],400);
  await invite(manager,id,[prospect.id,randomUUID()],400);
  await invite(manager,id,[prospect.id,relo],400);
  const disabled = await admin.query('insert into '+schema+'.staff(email,display_name,enabled) values($1,$2,false) returning id',
    ['disabled-invite@example.invalid','Disabled invite fixture']);
  await invite(manager,id,[prospect.id,disabled.rows[0].id],400);
  assert.ok(!(await room(teammate,id)),'invalid batch does not admit anyone');

  const concurrent = await Promise.all([invite(manager,id,[prospect.id,prospect.id]),invite(manager,id,[prospect.id])]);
  assert.deepEqual(concurrent.map(result => result.added).sort(),[0,1]);
  assert.ok(concurrent.every(result => result.ok));
  const admitted = await room(teammate,id);
  assert.equal(admitted.can_add_members,false);
  assert.equal(admitted.can_post,true);
  assert.equal(admitted.status,status);
  assert.equal(admitted.next_action,next_action);
  assert.equal(admitted.case_phase,'inquiry');
  await invite(teammate,id,[other.id],403);

  const state = await json(teammate,'channel-lifecycle?channel='+id);
  await json(teammate,'channel-lifecycle?channel='+id,{action:'leave',version:state.version},200);
  await json(teammate,'messages?channel='+id,undefined,404);
  assert.equal((await invite(manager,id,[prospect.id])).added,1);
  await json(teammate,'messages?channel='+id);
  await admin.query('update '+schema+'.channel_members set can_post=false where channel_id=$1 and staff_id=$2',[id,prospect.id]);
  assert.equal((await invite(manager,id,[prospect.id])).added,0);
  assert.equal((await room(teammate,id)).can_post,false,'re-inviting an existing member preserves read-only access');
  const current = await json(manager,'channel-lifecycle?channel='+id);
  await json(manager,'channel-lifecycle?channel='+id,{action:'archive',version:current.version},200);
  assert.equal((await room(manager,id)).can_add_members,false);
  await invite(manager,id,[other.id],403);
  assert.ok(!(await room(outsider,id)));

  // Model a previously missing member in the disposable announcement.
  await admin.query('delete from '+schema+'.channel_members where channel_id=$1 and staff_id=$2',[notice.id,prospect.id]);
  assert.ok(!(await room(teammate,notice.id)));
  assert.equal((await invite(manager,notice.id,[prospect.id])).added,1);
  assert.ok(await room(teammate,notice.id));
  assert.equal((await invite(manager,notice.id,[prospect.id])).added,0);
  assert.equal((await room(teammate,notice.id)).can_add_members,false);
  await admin.query('delete from '+schema+'.channel_members where channel_id=$1 and staff_id=$2',[operations.id,other.id]);
  assert.equal((await invite(manager,operations.id,[other.id])).added,1);
  assert.ok(await room(outsider,operations.id));
  await invite(outsider,operations.id,[prospect.id],403);
  await invite(manager,direct,[other.id],403);
  assert.equal((await room(manager,direct)).can_add_members,false);
  const group = await json(manager,'sharing',{action:'direct',recipients:[prospect.id,other.id]},200);
  assert.equal((await room(manager,group.id)).can_add_members,false);
  await invite(manager,group.id,[operator.id],403);
}
