import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function verifyAdvancedSearch({json,manager,teammate,outsider,colleague,admin}) {
  const {id:room} = await json(manager,'channels',{kind:'case',name:'Search archive fixture',members:[colleague.id]});
  const {id:privateRoom} = await json(manager,'channels',{kind:'case',name:'Isolated search fixture',members:[]});
  const search=(session,q,extra={})=>json(session,'search?'+new URLSearchParams({q,...extra}));
  const ids = async (q,session=manager) => (await search(session,q,{channel:room})).messages.map(m=>m.id).sort();
  const post=(channel,body,attachments=[],parent)=>json(manager,'messages?'+new URLSearchParams({channel,...(parent?{parent}:{})}),
    {request_id:randomUUID(),body,attachments});
  const file=(name,bytes)=>({name,data:Buffer.from(bytes).toString('base64')});
  const root=await post(room,'ArchiveWord Alpha apart from beta',[
    file('검토 자료.TXT','The attached UTF8 phrase contains 접수 확인 and DocMatchOnly.'),
    file('contents.pdf','NeverIndexPdfBody'),file('invalid.txt',Buffer.concat([Buffer.from([255]),Buffer.from('NeverIndexInvalid')]))
  ]);
  const reply=await post(room,'thread archiveword',[],root.id);
  const second=await post(room,'ArchiveWord alpha beta',[
    file('too large.log','NeverIndexLarge'+'.'.repeat(262145))
  ]);
  await post(privateRoom,'Other room',[file('private.csv','ScopedPrivateDocumentToken')]);
  assert.deepEqual(await ids('bEta ALPHA'),[root.id,second.id].sort());
  assert.deepEqual(await ids('"ALPHA beta"'),[second.id]);
  assert.deepEqual(await ids('Alpha "접수 확인"'),[root.id]);
  assert.deepEqual(await ids('filename:"검토 자료"'),[root.id]);
  assert.deepEqual(await ids('filename:large.log'),[second.id]);
  assert.deepEqual(await ids('NeverIndexPdfBody'),[]);
  assert.deepEqual(await ids('NeverIndexInvalid'),[]);
  assert.deepEqual(await ids('NeverIndexLarge'),[]);
  const hit=(await search(teammate,'in:"Search archive fixture" from:Manager filename:검토 DocMatchOnly')).messages[0];
  assert.equal(hit.id,root.id);
  assert.equal(hit.matched_file.name,'검토 자료.TXT');
  assert.ok(hit.matched_file.excerpt.includes('DocMatchOnly'));
  assert.equal((await search(outsider,'DocMatchOnly')).messages.length,0);
  assert.equal((await search(teammate,'ScopedPrivateDocumentToken')).messages.length,0);
  assert.equal((await search(manager,'ScopedPrivateDocumentToken')).messages[0].channel_id,privateRoom);
  assert.deepEqual(await ids('is:thread'),[root.id,reply.id].sort());
  await json(teammate,'reaction?channel='+room,{messageId:reply.id,emoji:'👍',active:true},200);
  await json(manager,'message-action?channel='+room,{messageId:root.id,action:'pin',active:true},200);
  await json(manager,'message-action?channel='+room,{messageId:reply.id,action:'save',active:true},200);
  try {
    assert.deepEqual(await ids('has:reaction is:thread'),[reply.id]);
    assert.deepEqual(await ids('has:pin filename:검토'),[root.id]);
    assert.deepEqual(await ids('is:saved'),[reply.id]);
    assert.deepEqual(await ids('is:saved',teammate),[]);
  } finally {
    await json(manager,'message-action?channel='+room,{messageId:reply.id,action:'save',active:false},200);
    await json(manager,'message-action?channel='+room,{messageId:root.id,action:'pin',active:false},200);
  }
  assert.deepEqual(await ids('is:saved'),[]);
  assert.deepEqual(await ids('has:pin'),[]);

  const marker='searchpaging'+randomUUID().replaceAll('-','');
  const expected=[];
  for(let i=0;i<51;i++)expected.push((await post(room,marker+' '+i)).id);
  // Identical timestamps exercise the UUID keyset tiebreaker; one additional microsecond cannot round to milliseconds.
  await admin.query('update lawyeon_messenger.messages set created_at=$1::timestamptz where id=any($2::uuid[])',
    ['2026-03-01T14:59:59.123456Z',expected]);
  const page=await search(manager,marker+' after:2026-03-01 before:2026-03-02');
  assert.equal(page.messages.length,50);
  assert.equal(page.next.before,'2026-03-01T14:59:59.123456Z');
  const last=await search(manager,marker+' after:2026-03-01 before:2026-03-02',page.next);
  assert.equal(last.next,null);
  assert.deepEqual([...page.messages,...last.messages].map(m=>m.id).sort(),expected.sort());
  assert.deepEqual(await ids(marker+' after:2026-03-02'),[]);
  await json(manager,'search?'+new URLSearchParams({q:marker,before_id:expected[0]}),undefined,400);

  const revision=(await json(manager,'messages?channel='+room+'&parent='+root.id)).root.revision;
  await json(manager,'message-action?channel='+room,{messageId:root.id,action:'delete',revision},200);
  assert.deepEqual(await ids('DocMatchOnly'),[]);
  assert.deepEqual(await ids('filename:"검토 자료"'),[]);
}
