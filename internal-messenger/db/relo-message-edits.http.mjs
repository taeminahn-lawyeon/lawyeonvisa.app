import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function verifyReloMessageEdits({admin,json,request,manager,teammate,direct}) {
  const {staff} = await json(teammate,'channels');
  const {id:room} = await json(manager,'channels',{kind:'case',name:'Relo editing fixture',members:[staff.id]});
  const timeline = 'messages?channel=' + room;
  const route = 'message-action?channel=' + room;
  const file = {name:'note.txt',data:Buffer.from('original attachment').toString('base64')};
  const root = await json(manager,timeline,{author:'relo',body:'Before editing',attachments:[file],request_id:randomUUID()});
  const {rows:[reply]} = await admin.query(
    'select lawyeon_messenger.post_relo($1,$2,$3,$4) as id',[room,'Cloud reply',root.id,randomUUID()]);
  const thread = timeline + '&parent=' + root.id;
  const staffRoot = await json(teammate,timeline,{body:'A colleague’s post',request_id:randomUUID()});
  const edit = (messageId,body,revision=0) => ({action:'edit',messageId,body,revision});

  const before = await json(manager,thread);
  for (const row of [before.root,before.messages.find(message=>message.id===reply.id)]) {
    assert.equal(row.can_edit_relo,true);
    assert.equal(row.is_own,false);
  }
  const {root:viewedByColleague} = await json(teammate,thread);
  assert.equal(viewedByColleague.can_edit_relo,false);
  await json(teammate,route,edit(root.id,'Denied'),403);
  await json(manager,route,edit(staffRoot.id,'Denied'),403);
  await json(manager,route,{action:'delete',messageId:root.id,revision:0},403);
  const dm = await json(teammate,'messages?channel='+direct,{body:'Private',request_id:randomUUID()});
  await json(manager,'message-action?channel='+direct,edit(dm.id,'Denied'),403);

  const newBody = 'Revised announcement ' + randomUUID();
  await json(manager,route,edit(root.id,newBody),200);
  await json(manager,route,edit(reply.id,'Revised cloud reply'),200);
  await json(manager,route,edit(root.id,'Stale edit'),409);
  const after = await json(teammate,thread);
  assert.equal(after.root.body,newBody);
  assert.equal(after.root.author_name,'Relo');
  assert.equal(after.root.revision,1);
  assert.ok(after.root.edited_at);
  assert.deepEqual(after.root.attachments,before.root.attachments);
  const download = await request(teammate,'file?channel='+room+'&id='+after.root.attachments[0].id);
  assert.equal(download.status,200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),Buffer.from(file.data,'base64'));
  const updatedReply = after.messages.find(message=>message.id===reply.id);
  assert.equal(updatedReply.body,'Revised cloud reply');
  assert.equal(updatedReply.display_author,'relo');
  assert.equal(updatedReply.revision,1);
  const search = await json(manager,'search?q='+encodeURIComponent(newBody));
  assert.equal(search.messages.find(message=>message.id===root.id)?.can_edit_relo,true);
  const channelWrites = await json(manager,'channel-lifecycle?channel='+room);
  await json(manager,'channel-lifecycle?channel='+room,{action:'archive',version:channelWrites.version},200);
  assert.equal((await json(manager,thread)).root.can_edit_relo,false);
  await json(manager,route,edit(root.id,'Archived',1),403);
}
