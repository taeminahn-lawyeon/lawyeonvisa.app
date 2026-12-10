import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function verifyEditableNavigation({json,login,manager,teammate,outsider,direct,privateCase}) {
  const sessions = [manager];
  for (const [email,sub,name] of [
    ['schkim@lawyeon.com','32501','Shared fixture B'],
    ['jwmin@lawyeon.com','32502','Shared fixture C'],
    ['dhnam@lawyeon.com','32503','Shared fixture D']
  ]) sessions.push(await login({email,sub,name}));
  const roster = async session => (await json(session,'channels')).channels;
  const state = await json(manager,'navigation');
  let version = state.version;
  assert.equal(state.can_manage,true);
  assert.ok(Number.isSafeInteger(version) && version >= 0);
  const initial = await roster(manager);
  const operations = initial.find(row => row.nav_id === 'operations');
  const business = initial.find(row => row.nav_id === 'business');
  const history = initial.find(row => row.nav_id === 'cases');
  const create = (name,parent,before,revision=version) => ({action:'create',name,parent,before,version:revision,requestId:randomUUID()});
  const move = (channel,parent,before,revision=version) => ({action:'move',channel,parent,before,version:revision});
  const call = (session,payload,status=200) => json(session,'navigation',payload,status);
  const apply = async payload => {
    const next = await call(manager,payload);
    assert.equal(next.conflict,false);
    assert.equal(next.changed,true);
    assert.ok(Number.isSafeInteger(next.version) && next.version > version);
    version = next.version;
    return next;
  };
  const children = async (session,parentKey) => (await roster(session))
    .filter(row => row.nav_visible && row.nav_parent === parentKey)
    .sort((a,b) => a.nav_order - b.nav_order).map(row => row.id);
  await json(null,'navigation',undefined,401);
  for (const session of [...sessions.slice(1),teammate,outsider]) {
    assert.deepEqual(await json(session,'navigation'),{can_manage:false,version:null});
    await call(session,create('Unauthorized room',null,null),403);
    await call(session,move(operations.id,null,null),403);
  }
  for (const name of ['  ','Bad\nname','가'.repeat(101)]) await call(manager,create(name,null,null),400);
  await call(manager,{...create('Missing version',null,null),version:null},400);
  await call(manager,{...create('Bad identifier',null,null),requestId:'x'},400);
  const topRequest = create('Fixture department',null,business.id);
  const top = await apply(topRequest);
  assert.ok(top.nav_id);
  const replay = await call(manager,topRequest);
  assert.equal(replay.id,top.id);
  assert.equal((await json(manager,'navigation')).version,version);
  await call(manager,{...topRequest,name:'Reused request for a different room'},409);
  const rootOrder = await children(manager,null);
  assert.equal(rootOrder[rootOrder.indexOf(business.id)-1],top.id);
  const first = await apply(create('Opening desk',top.id,null));
  const second = await apply(create('Second desk',top.id,first.id));
  assert.deepEqual(await children(manager,top.nav_id),[second.id,first.id]);
  const detail = await apply(create('Desk procedures',first.id,null));
  const post = await json(sessions[1],'messages?channel=' + first.id,{body:'Desk procedures preserved across menu edits',request_id:randomUUID()});
  const thread = 'messages?channel=' + first.id + '&parent=' + post.id;
  const reply = await json(sessions[2],thread,{body:'Confirmed',request_id:randomUUID()});
  const original = (await roster(manager)).find(row => row.id === first.id);
  await call(manager,move(top.id,first.id,null),400);
  await call(manager,create('Fourth level',detail.id,null),400);
  await call(manager,move(top.id,business.id,null),400);
  await call(manager,move(first.id,top.id,business.id),400);
  await call(manager,create('Opening desk',top.id,null),409);
  await call(manager,move(direct,null,null),400);
  await call(manager,move(privateCase,null,null),400);
  await call(manager,create('Hidden old case root',history.id,null),400);
  await call(manager,create('Unknown room',randomUUID(),null),404);
  await call(manager,move(first.id,operations.id,null,topRequest.version),409);
  assert.equal((await json(manager,'navigation')).version,version);

  const rename = 'channel-info?channel=' + first.id;
  await json(sessions[2],rename,{action:'rename',name:'Review desk',expectedName:original.name},403);
  assert.equal((await json(manager,rename,{action:'rename',name:'Review desk',expectedName:original.name},200)).name,'Review desk');
  const reordered = await apply(move(first.id,top.id,second.id));
  assert.equal(reordered.id,first.id);
  assert.deepEqual(await children(manager,top.nav_id),[first.id,second.id]);
  const unchanged = await call(manager,move(first.id,top.id,second.id));
  assert.equal(unchanged.changed,false);
  assert.equal(unchanged.version,version);
  const moved = await apply(move(first.id,operations.id,null));
  assert.equal(moved.id,first.id);
  for (const session of sessions) {
    const all = await roster(session);
    const row = all.find(item => item.id === first.id);
    assert.deepEqual([row.name,row.nav_id,row.nav_parent,row.nav_visible],['Review desk',original.nav_id,operations.nav_id,true]);
    assert.deepEqual(row.members,original.members);
    assert.equal(all.find(item => item.id === detail.id).nav_parent,original.nav_id);
    assert.ok(!all.some(item => item.kind === 'direct' && item.nav_visible));
    assert.deepEqual((await json(session,thread)).messages.map(item => item.id),[reply.id]);
    assert.equal((await json(session,'messages?channel=' + first.id)).messages[0].id,post.id);
  }
  await json(outsider,'messages?channel=' + first.id,undefined,404);
  const singleInvite = (await json(teammate,'channels')).staff.id;
  await json(manager,'channel-info?channel=' + detail.id,{status:'진행 중',next_action:'',add_members:[singleInvite]},200);
  const limited = await roster(teammate);
  assert.ok(!limited.some(row => row.id === first.id));
  assert.equal(limited.find(row => row.id === detail.id).nav_parent,null);
  await json(manager,'channel-info?channel=' + first.id,{action:'delete',expectedName:'Review desk'},403);
  const removed = await json(manager,'channel-info?channel=' + second.id,{action:'delete',expectedName:'Second desk'},200);
  assert.equal(removed.deleted,true);
  assert.ok((await json(manager,'navigation')).version > version);
  assert.ok(!(await roster(sessions[3])).some(row => row.id === second.id));
}
