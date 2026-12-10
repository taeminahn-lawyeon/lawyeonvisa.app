import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Called by the shared HTTP harness with its already authenticated synthetic members.
export async function verifyWorkItemsHttp({json,manager,teammate,outsider,room,otherRoom}) {
  const get=(who,channel,params,code=200)=>json(who,'work-items?'+new URLSearchParams({channel,...params}),undefined,code);
  const post=(who,channel,data,code=200)=>json(who,'work-items?channel='+channel,data,code);
  const save=(kind,id,title,extra={})=>({action:'save',kind,id,title,version:0,...extra});
  const doc=randomUUID(),list=randomUUID(),field=randomUUID(),view=randomUUID(),comment=randomUUID();
  const task=(await json(manager,'channel-work?channel='+room,{action:'create-task',request_id:randomUUID(),title:'HTTP work table',assignee_id:null,due_date:'2028-01-01'},200)).task;
  const original=await post(manager,room,save('document',doc,'Document',{body:'Notes'}));
  assert.equal(original.item.version,1);
  const shared=await get(teammate,room,{view:'document',id:doc});
  assert.equal(shared.item.body,'Notes');
  const amended=await post(teammate,room,save('document',doc,'Document',{version:shared.item.version,body:'Revised notes'}));
  assert.equal(amended.item.version,2);
  const stale=await post(teammate,room,save('document',doc,'Stale',{body:'Copy'}));
  assert.equal(stale.item.conflict,true);
  assert.equal(stale.item.body,'Revised notes');
  await get(outsider,room,{view:'documents'},404);
  await get(null,room,{view:'documents'},401);
  await get(manager,otherRoom,{view:'document',id:doc},404);
  await post(manager,room,save('list',list,'Preparation'));
  await post(manager,room,save('field',field,'Progress',{list_id:list,settings:{type:'number'}}));
  await post(manager,room,save('view',view,'Open items',{list_id:list,settings:{status:'open',sort:'due',assignee:'unassigned'}}));
  const setup=await get(teammate,room,{view:'setup'});
  assert.deepEqual(setup.items.filter(item=>[list,field,view].includes(item.id)).map(item=>item.id).sort(),[list,field,view].sort());
  await post(manager,room,{action:'membership',task_id:task.id,list_id:list,active:true});
  await post(teammate,room,{action:'value',task_id:task.id,field_id:field,value:'15',version:0});
  await post(teammate,room,{action:'value',task_id:task.id,field_id:field,value:'not numeric',version:1},400);
  const table=await get(manager,room,{view:'rows',list,saved:view});
  assert.equal(table.items.find(row=>row.id===task.id).cells[field].value,'15');
  assert.deepEqual((await get(manager,room,{view:'task',task:task.id})).item.lists,[list]);
  await get(manager,room,{view:'rows',saved:view},404);
  await post(teammate,room,save('comment',comment,'',{task_id:task.id,body:'Task-specific comment'}));
  assert.equal((await get(manager,room,{view:'comments',task:task.id})).items.find(item=>item.id===comment).is_own,false);
  await post(manager,room,{action:'remove',kind:'comment',id:comment,version:1},403);
  assert.equal((await post(teammate,room,{action:'remove',kind:'comment',id:comment,version:1})).item.deleted,true);
  for(let i=0;i<42;i++)await post(manager,room,save('document',randomUUID(),'Page '+i));
  const first=await get(manager,room,{view:'documents'}),second=await get(manager,room,{view:'documents',...first.next});
  assert.equal(first.items.length,40); assert.ok(second.items.length>0);
  const ids=[...first.items,...second.items].map(item=>item.id);
  assert.equal(new Set(ids).size,ids.length);
  assert.equal((await post(manager,room,{action:'remove',kind:'list',id:list,version:1})).item.deleted,true);
  const remaining=(await get(teammate,room,{view:'task',task:task.id})).item;
  assert.equal(remaining.id,task.id);assert.deepEqual(remaining.cells,{});assert.deepEqual(remaining.lists,[]);
}

