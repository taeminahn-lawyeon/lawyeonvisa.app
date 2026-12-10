import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function verifyRetiredScheduling({json,admin,manager}) {
  const {staff,channels}=await json(manager,'channels');
  const room=channels.find(c=>c.kind==='announcement');
  assert.ok(room);
  const channel=room.id, future=new Date(Date.now()+86400000).toISOString();
  const route='delivery', prefs=route+'?view=settings&channel='+channel;
  const settings=await json(manager,prefs);
  assert.equal(settings.scheduled,false);

  // Seed an existing scheduled item in the isolated test database as if created before removal.
  const {rows:[job]}=await admin.query(`insert into lawyeon_messenger.delivery_queue
    (staff_id,request_id,kind,channel_id,body,due_at) values($1,$2,'schedule',$3,$4,$5) returning id`,
    [staff.id,randomUUID(),channel,'Already scheduled',future]);
  const issued=[];
  try {
    for(const kind of ['schedule','reminder']) {
      const request_id=randomUUID();
      issued.push(request_id);
      await json(manager,route,{action:'plan',kind,request_id,channel,body:'New item',due_at:future},410);
    }
    await json(manager,route,{action:'reschedule',id:job.id,revision:1,due_at:future,body:'Edited'},410);
    const result=await admin.query('select id from lawyeon_messenger.delivery_queue where request_id=any($1::uuid[])',[issued]);
    assert.equal(result.rowCount,0);
    const found=(await json(manager,route+'?view=items')).items.find(x=>x.id===job.id);
    assert.equal(found?.state,'pending');
    assert.equal(found.body,'Already scheduled');
    assert.equal(found.revision,1);
    assert.equal(new Date(found.due_at).toISOString(),future);
    await json(manager,route,{action:'settings',channel,mode:settings.mode},200);
    await json(manager,route,{action:'cancel',id:job.id,revision:1},200);
    assert.ok(!(await json(manager,route+'?view=items')).items.some(x=>x.id===job.id));
  } finally {
    await admin.query('delete from lawyeon_messenger.delivery_queue where id=$1 or request_id=any($2::uuid[])',[job.id,issued]);
  }
}
