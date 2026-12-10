import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const schema = 'lawyeon_messenger';
const employees = [
  {email:'schkim@lawyeon.com', sub:'32501', name:'Shared fixture B'},
  {email:'jwmin@lawyeon.com', sub:'32502', name:'Shared fixture C'},
  {email:'dhnam@lawyeon.com', sub:'32503', name:'Shared fixture D'}
];

// Exercise the real migration of a populated 024 database inside the disposable cluster.
export async function verifySharedNavigationUpgrade(admin, migration) {
  const client = await admin.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('lawyeon_messenger.google_subject','30001',true)");
    const {rows:[manager]} = await client.query(`select id from ${schema}.staff where google_subject='30001'`);
    const {rows:[unbound]} = await client.query(`insert into ${schema}.staff(email,display_name,enabled)
      values($1,$2,true) returning id`,[employees[0].email,employees[0].name]);
    const {rows:[invitee]} = await client.query(`insert into ${schema}.staff(email,display_name,enabled)
      values('existing-pair@example.invalid','Existing pair member',true) returning id`);
    const {rows:[matter]} = await client.query(`select ${schema}.open_case_channel('Before the shared navigation upgrade','{}','inquiry') as id`);
    const {rows:[dm]} = await client.query(`select ${schema}.open_channel('direct',null,$1::uuid[]) as id`,[[invitee.id]]);
    const {rows:[message]} = await client.query(`insert into ${schema}.messages(channel_id,actor_id,body)
      values($1,$2,'Existing message') returning id`,[matter.id,manager.id]);
    const {rows:[reply]} = await client.query(`insert into ${schema}.messages(channel_id,parent_id,actor_id,body)
      values($1,$2,$3,'Existing reply') returning id`,[matter.id,message.id,manager.id]);
    const {rows:[file]} = await client.query(`insert into ${schema}.message_files(channel_id,message_id,position,name,bytes)
      values($1,$2,0,'sample.txt',decode('414243','hex')) returning id`,[matter.id,message.id]);
    await client.query(`update ${schema}.channel_members set can_post=false where channel_id=$1 and staff_id=$2`,[matter.id,manager.id]);
    const channels = () => client.query(`select id from ${schema}.channels order by id`);
    const membership = id => client.query(`select staff_id,can_post from ${schema}.channel_members
      where channel_id=$1 order by staff_id`,[id]);
    const before = (await channels()).rows;
    const beforeDm = (await membership(dm.id)).rows;
    const previous = (await membership(matter.id)).rows;
    assert.equal(previous.find(row => row.staff_id === manager.id).can_post,false);
    assert.ok(!previous.some(row => row.staff_id === unbound.id));
    await client.query(migration);
    assert.deepEqual((await channels()).rows,before,'All previously created channel UUIDs remain stable');
    assert.deepEqual((await membership(dm.id)).rows,beforeDm);
    assert.equal((await client.query(`select google_subject from ${schema}.staff where id=$1`,[unbound.id])).rows[0].google_subject,null);
    const now = (await membership(matter.id)).rows.filter(row => row.can_post);
    for (const person of [manager,unbound]) assert.ok(now.some(row => row.staff_id === person.id));
    assert.equal((await client.query(`select case_phase from ${schema}.channels where id=$1`,[matter.id])).rows[0].case_phase,'inquiry');
    assert.deepEqual((await client.query(`select parent_id,body from ${schema}.messages where id=$1 and channel_id=$2`,
      [reply.id,matter.id])).rows,[{parent_id:message.id,body:'Existing reply'}]);
    assert.deepEqual((await client.query(`select message_id,name,bytes from ${schema}.message_files where id=$1 and channel_id=$2`,
      [file.id,matter.id])).rows,[{message_id:message.id,name:'sample.txt',bytes:Buffer.from('ABC')}]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

export async function verifySharedNavigation({json,login,manager,teammate,outsider,privateCase,direct}) {
  const roster = session => json(session,'channels');
  const participants = (await roster(manager)).staff;
  const staff = [{id:participants.id,session:manager}];
  for (const [i,person] of employees.entries()) {
    // B was explicitly approved before migration. C and D are approved after existing rooms already exist.
    if (i > 0) await json(manager,'staff',{email:person.email,name:person.name});
    const session = await login(person);
    const {staff:identity} = await roster(session);
    assert.equal(identity.canManageStaff,false);
    staff.push({id:identity.id,session});
  }
  const sharedIds = staff.map(person => person.id).sort();
  const base = await roster(manager);
  assert.deepEqual([...base.capabilities.defaultChannelMembers].sort(),sharedIds);
  const allRooms = base.channels.filter(c => c.kind !== 'direct').map(c => c.id).sort();
  const visible = base.channels.filter(c => c.nav_visible);
  const children = parent => visible.filter(c => c.nav_parent === parent).sort((a,b) => a.nav_order-b.nav_order).map(c => c.nav_id);
  assert.equal(visible.length,12);
  assert.deepEqual(children(null),['operations','business']);
  assert.deepEqual(children('operations'),['finance','hr','infrastructure','general_affairs','assembly']);
  assert.deepEqual(children('business'),['inquiries','active_cases','closed_cases','sales','new_business']);
  for (const slot of ['cases','center_meeting']) {
    const hidden = base.channels.find(c => c.nav_id === slot);
    assert.equal(hidden.nav_visible,false);
    await json(manager,'messages?channel=' + hidden.id);
  }
  assert.ok(base.channels.some(c => c.id === privateCase && !c.nav_visible && c.case_phase === 'active'));
  for (const person of staff) {
    const result = await roster(person.session);
    assert.deepEqual([...result.capabilities.defaultChannelMembers].sort(), sharedIds);
    const shared = result.channels.filter(c => c.kind !== 'direct');
    assert.deepEqual(shared.map(c => c.id).sort(),allRooms);
    assert.ok(shared.every(c => c.can_post && sharedIds.every(id => c.members.some(member => member.id === id))));
  }

  // Empty invites exercise the shared-channel defaults for both historical and admin-managed layouts.
  const creator = base.capabilities.editableNavigation ? manager : teammate;
  const {id:newCase} = await json(creator,'channels',{kind:'case',name:'Default audience fixture',casePhase:'inquiry',members:[]});
  const thread = 'messages?channel=' + newCase;
  const posted = [];
  for (const person of staff) {
    const result = await json(person.session,thread,{body:'Staff participation fixture',request_id:randomUUID()});
    posted.push(result.id);
  }
  assert.deepEqual((await json(staff[1].session,thread)).messages.map(m => m.id).sort(),posted.sort());
  await json(outsider,thread,undefined,404);
  await json(staff[1].session,'channel-info?channel=' + newCase,{action:'rename',expectedName:'Default audience fixture',name:'Changed'},403);
  await json(staff[1].session,'channel-info?channel=' + newCase,{action:'delete',expectedName:'Default audience fixture'},403);
  await json(staff[1].session,'staff',{email:'unapproved-navigation@example.invalid',name:'Blocked'},403);

  const pair = (await json(staff[1].session,'channels',{kind:'direct',members:[staff[2].id]})).id;
  const group = (await json(staff[1].session,'sharing',{action:'direct',recipients:[staff[2].id,staff[3].id]},200)).id;
  const checkDm = async (id, allowed, forbidden) => {
    for (const person of allowed) {
      const conversation = (await roster(person.session)).channels.find(c => c.id === id);
      assert.deepEqual(conversation.members.map(member => member.id).sort(),allowed.map(p => p.id).sort());
      assert.equal(conversation.nav_visible,false);
      await json(person.session,'messages?channel=' + id);
    }
    for (const session of forbidden) {
      assert.ok(!(await roster(session)).channels.some(c => c.id === id));
      await json(session,'messages?channel=' + id,undefined,404);
    }
  };
  await checkDm(pair,[staff[1],staff[2]],[manager,staff[3].session,outsider]);
  await checkDm(group,staff.slice(1),[manager,teammate,outsider]);
  for (const person of staff.slice(1)) await json(person.session,'messages?channel=' + direct,undefined,404);
}
