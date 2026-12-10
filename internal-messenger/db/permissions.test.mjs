import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec('create role anon; create role authenticated; create role service_role;');
await db.exec(await fs.readFile(new URL('./001-isolated-messenger.sql', import.meta.url),'utf8'));
await db.exec(`
insert into lawyeon_messenger.staff (id, google_subject, email, display_name, enabled, can_post_as_relo) values
('10000000-0000-4000-8000-000000000001','s1','one@lawyeon.com','One',true,true),
('10000000-0000-4000-8000-000000000002','s2','two@lawyeon.com','Two',true,false),
('10000000-0000-4000-8000-000000000003','s3','three@lawyeon.com','Three',false,false);
insert into lawyeon_messenger.channels(id,kind,name) values 
('20000000-0000-4000-8000-000000000001','case','Alpha'),
('20000000-0000-4000-8000-000000000002','case','Beta');
insert into lawyeon_messenger.channel_members(channel_id,staff_id) values 
('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001'),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002'),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003');
`);
const a='20000000-0000-4000-8000-000000000001', b='20000000-0000-4000-8000-000000000002';
const one='10000000-0000-4000-8000-000000000001';
async function as(subject,run,role='lawyeon_messenger_runtime'){
  await db.exec('begin; set local role '+role);
  try {
    await db.query("select set_config('lawyeon_messenger.google_subject',$1,true)",[subject]);
    const rows=await run();
    await db.exec('commit;');
    return rows;
  } catch(e){await db.exec('rollback;');throw e;}
}
const list=async()=> (await db.query('select name from lawyeon_messenger.channels order by name')).rows.map(r=>r.name);
const write=async(channel,author='staff',parent=null,actor=null)=>(await db.query(
    "insert into lawyeon_messenger.messages(channel_id,parent_id,actor_id,display_author,body) values($1,$2,coalesce($3::uuid,lawyeon_messenger.actor()),$4,'message') returning id",
    [channel,parent,actor,author])).rows[0].id;
const messages=async()=> (await db.query('select display_author from lawyeon_messenger.messages')).rows.map(r=>r.display_author);
assert.deepEqual(await as('s2',list), ['Beta']);
assert.deepEqual(await as('s3',list), []);
assert.deepEqual(await as('not-approved',list), []);
await assert.rejects(()=>as('s1',list,'authenticated'),/permission denied/);
await assert.rejects(()=>as('s1',list,'anon'),/permission denied/);
const original=await as('s1',()=>write(a,'relo'));
assert.deepEqual(await as('s2',messages), []);
assert.deepEqual(await as('s1',messages), ['relo']);
await as('s1',()=>write(a,'staff',original));
await assert.rejects(()=>as('s2',()=>write(a)),/row-level security/);
await assert.rejects(()=>as('s2',()=>write(b,'relo')),/row-level security/);
await assert.rejects(()=>as('s2',()=>write(b,'staff',null,one)),/row-level security/);
await assert.rejects(()=>as('s2',()=>write(b,'staff',original)),/foreign key/);
await as('s2',()=>write(b));
await db.exec("update lawyeon_messenger.staff set enabled=false where google_subject='s2';");
assert.deepEqual(await as('s2',list), []);
assert.deepEqual(await as('s2',messages), []);
console.log('Messenger RLS checks passed');
await db.close();