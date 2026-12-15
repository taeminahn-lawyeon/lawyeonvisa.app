import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import pg from 'pg';
import { createHandler, openCookie, seal } from '../edge/core.mjs';

// This suite bootstraps its own blank cluster. Never consume a production connection string.
const localDb = { host: '127.0.0.1', port: Number(process.env.TEAM_TEST_PORT), database: 'messenger_ci' };
const schemaVersion = Number(process.env.TEAM_TEST_SCHEMA);
const origin = 'https://messenger.example.invalid';
const schema = 'lawyeon_messenger';
// The isolated Google verifier below supplies synthetic claims, including the designated admin principal.
const operator = { sub: '30001', email: 'taemin.ahn@lawyeon.com', name: 'Manager' };
const colleague = { sub: '30002', email: 'colleague@example.invalid', name: 'Colleague' };
const observer = { sub: '30003', email: 'observer@example.invalid', name: 'Observer' };

async function verifyAdministrationUpgrade(admin, migration) {
  const client = await admin.connect();
  try {
    await client.query('begin');
    const {rows:[manager]} = await client.query(`select id from ${schema}.staff where email=$1`,[operator.email]);
    const {rows:[former]} = await client.query(`insert into ${schema}.staff
      (google_subject,email,display_name,enabled,can_manage_staff) values ('39999','former@example.invalid','Earlier administrator',true,true) returning id`);
    const create = async name => (await client.query(`insert into ${schema}.channels(kind,name,created_by)
      values ('case',$1,$2) returning id`,[name,manager.id])).rows[0].id;
    const ordinary = await create('Pre-upgrade case');
    const center = await create('문의·수임');
    const other = await create('메신저 기능 확인');
    const root = await create('사건 관리');
    await client.query(migration);
    const {rows} = await client.query(`select id,sidebar_group,sidebar_order,parent_id from ${schema}.channels
      where id = any($1::uuid[])`,[[ordinary,center,other,root]]);
    const byId = new Map(rows.map(row => [row.id,row]));
    assert.equal(byId.get(root).sidebar_group,'case_root');
    assert.equal(byId.get(center).sidebar_group,'center');
    assert.equal(byId.get(center).sidebar_order,1);
    assert.equal(byId.get(other).sidebar_group,'other');
    assert.equal(byId.get(ordinary).sidebar_group,'case');
    assert.equal(byId.get(ordinary).parent_id,root);
    const flags = await client.query(`select id,can_manage_staff from ${schema}.staff where id=any($1::uuid[])`,[[manager.id,former.id]]);
    assert.deepEqual(new Map(flags.rows.map(row => [row.id,row.can_manage_staff])),new Map([[manager.id,true],[former.id,false]]));
  } finally {
    try { await client.query('rollback'); } finally { client.release(); }
  }
}

async function prepareDatabase(admin) {
  const initial = await admin.query("select to_regnamespace('lawyeon_messenger') is null as empty");
  assert.equal(initial.rows[0].empty, true, 'Use an empty CI database');
  await admin.query(`create role anon;
    create role authenticated;
    create role service_role;
    create role lawyeon_messenger_edge login password 'local-runtime-only';`);
  if (schemaVersion >= 32) {
    // Only the metadata that the disposable database would receive from the Storage service.
    await admin.query(`alter role lawyeon_messenger_edge noinherit;
      create schema storage;
      create table storage.buckets(id text primary key, public boolean, file_size_limit bigint);
      create table storage.objects(bucket_id text, name text, metadata jsonb, primary key(bucket_id,name));
      insert into storage.buckets values ('erp-attachments',false,10485760), ('other',false,null);
      insert into storage.objects values ('other','unrelated','{"size":137}');
      alter table storage.buckets enable row level security;
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon,authenticated;
      grant select,insert on storage.objects,storage.buckets to anon,authenticated;
      -- Deliberately broad legacy policies must not bypass the new restrictive policies.
      create policy legacy_files on storage.objects for all to anon,authenticated using(true) with check(true);
      create policy legacy_buckets on storage.buckets for all to anon,authenticated using(true) with check(true);`);
  }
  const directory = new URL('./', import.meta.url);
  const migrations = (await readdir(directory)).filter(name => /^\d{3}-.+\.sql$/.test(name)).sort();
  for (const name of migrations) {
    if (Number(name.slice(0,3)) > schemaVersion) continue;
    const migration = await readFile(new URL(name, directory), 'utf8');
    if (name.startsWith('011-')) await verifyAdministrationUpgrade(admin,migration);
    if (name.startsWith('025-')) {
      const {verifySharedNavigationUpgrade} = await import('./shared-navigation.http.mjs');
      await verifySharedNavigationUpgrade(admin,migration);
    } else {
      await admin.query(migration);
    }
    if (!name.startsWith('001-')) continue;
    // Reproduce an existing workspace before upgrading it from 001.
    await admin.query('grant lawyeon_messenger_runtime to lawyeon_messenger_edge');
    const staff = await admin.query(`insert into ${schema}.staff
      (google_subject, email, display_name, enabled, can_post_as_relo)
      values ($1,$2,$3,true,true) returning id`, [operator.sub,operator.email,operator.name]);
    const notice = await admin.query(`insert into ${schema}.channels (kind,name)
      values ('announcement','Shared announcements') returning id`);
    await admin.query(`insert into ${schema}.channel_members (channel_id,staff_id)
      values($1,$2)`, [notice.rows[0].id,staff.rows[0].id]);
  }
}

test('private workspace requests on PostgreSQL', async t => {
  assert.ok(localDb.port > 0 && localDb.port <= 65535, 'Set TEAM_TEST_PORT to the disposable service port');
  assert.ok(Number.isInteger(schemaVersion) && schemaVersion >= 6 && schemaVersion <= 42 && schemaVersion !== 14, 'Choose a supported messenger schema');
  const admin = new pg.Pool({ ...localDb, user: 'postgres', password: 'local-ci-only' });
  t.after(() => admin.end());
  await prepareDatabase(admin);
  async function runSqlFixture(filename) {
    const client = await admin.connect();
    try {
      await client.query(await readFile(new URL(filename, import.meta.url), 'utf8'));
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
  await t.test('private draft RLS, versions, thread scope and tombstones', {skip:schemaVersion < 9},
    () => runSqlFixture('./private-message-drafts.test.sql'));
  await t.test('shared canvas and task database permissions and versions', {skip:schemaVersion < 10},
    () => runSqlFixture('./channel-canvas-tasks.test.sql'));
  const featureFixtures = [[12,"./delivery.test.sql","예약 발송 및 개인 알림"],[13,"./team-sharing.test.sql","그룹 DM과 안전한 전달"],[15,"./channel-lifecycle.test.sql","보관·복원과 참여자 변경"],[16,"./work-items.test.sql","캔버스·업무 목록 공동 편집"],[17,"./workflows.test.sql","워크플로 실행과 권한"],
    [18,"./matter-governance.test.sql","사건 기록 보존"],
    [19,"./reaction-library.test.sql","이모지 반응"],
    [20,"./personal-workspace.test.sql","개인 섹션과 북마크"],
    [34,"./hidden-message-threads.test.sql","삭제한 메시지와 스레드 숨김 및 관리자 영구 삭제"],
    [42,"./relo-message-edits.test.sql","운영자의 Relo 글·댓글 수정"],
    [41,"./delegated-relo-posts.test.sql","Relo 명의의 채널 게시글과 답글"],
    [40,"./human-direct.test.sql","개인 메시지에서 Relo 제외"],
    [39,"./self-relo-presence.test.sql","본인과 Relo 활동 상태",39],
    [38,"./personal-direct.test.sql","본인과 Relo 개인 메시지",39],
    [37,"./last-active.test.sql","개인 메시지의 마지막 접속 시간과 상태 공개 범위"],
    [36,"./channel-archive.test.sql","채널 보관 및 복원"],
    [35,"./case-order.test.sql","관리자 사건 목록 순서 변경"],
    [33,"./relo-channel-membership.test.sql","업무·사건 채널 Relo 자동 참여 및 DM 분리"],
    [31,"./notification-preferences.test.sql","계정별 메시지 알림 및 미리보기"],
    [21,"./web-notifications.test.sql","개인 알림과 기기 등록"],
    [22,"./advanced-search.test.sql","권한을 적용한 첨부 검색"],
    [23,schemaVersion >= 30 ? "./admin-team-profiles.test.sql" : "./team-directory.test.sql","팀 디렉터리와 상태"],
    [24,"./hierarchy-navigation.test.sql","채널 탐색 및 사건 단계"],
    [25,"./shared-navigation.test.sql","기본 채널 참여와 2단계 채널 탐색"],
    [26,"./editable-navigation.test.sql","관리자가 편집하는 공용 채널 메뉴"]];
  for (const [firstSchema,file,description,lastSchema=Infinity] of featureFixtures) {
    await t.test(description,{skip:schemaVersion < firstSchema || schemaVersion > lastSchema},() => runSqlFixture(file));
  }
  const pool = new pg.Pool({ ...localDb, user: 'lawyeon_messenger_edge', password: 'local-runtime-only' });
  t.after(() => pool.end());
  const tokens = new Map();
  const google = { async verifyIdToken({idToken, audience}) {
    assert.equal(audience, 'ci-client');
    const claims = tokens.get(idToken);
    if (!claims) throw new Error('Unrecognized fixture token');
    tokens.delete(idToken);
    return { getPayload: () => claims };
  }};
  const key = randomBytes(32);
  const objects = new Map(), reads = [], writes = [];
  let failedUpload;
  const storage = schemaVersion >= 32 ? {
    async putVerified(id,bytes,size,checksum) {
      writes.push(id);
      assert.equal(bytes.length,size);
      assert.deepEqual(createHash('sha256').update(bytes).digest(),checksum);
      if (id === failedUpload) throw Object.assign(new Error('Simulated outage'),{status:503});
      await admin.query(`insert into storage.objects values ('erp-attachments',$1,$2)`,['v1/'+id,{size}]);
      objects.set(id,Buffer.from(bytes));
      return true;
    },
    async readVerified(id,size,checksum) {
      reads.push(id);
      const bytes = objects.get(id);
      assert.equal(bytes.length,size);
      assert.deepEqual(createHash('sha256').update(bytes).digest(),checksum);
      return bytes;
    }
  } : undefined;
  const handler = createHandler({pool,google,origin,key,clientId:'ci-client',storage});
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/';

  function request(session, route, data) {
    const headers = {origin};
    if (session) headers.cookie = session;
    if (data === undefined) return fetch(endpoint + route, {headers});
    headers['content-type'] = 'application/json';
    return fetch(endpoint + route, {headers, method:'POST', body:JSON.stringify(data)});
  }

  async function json(session, route, data, expected = data === undefined ? 200 : 201) {
    const response = await request(session,route,data);
    const body = await response.json();
    assert.equal(response.status, expected, route.split('?')[0] + ' ' + JSON.stringify(body));
    return body;
  }

  async function login(person, approved = true, proofSeconds = 3600) {
    const challenge = await request(null, 'sign-in');
    const { nonce } = await challenge.json();
    const credential = randomUUID();
    tokens.set(credential, {...person, nonce, hd:'example.invalid', email_verified:true, exp:Date.now()/1000+proofSeconds});
    const nonceCookie = challenge.headers.getSetCookie()[0].split(';')[0];
    const response = await request(nonceCookie, 'sign-in', {credential});
    assert.equal(response.status, approved ? 200 : 403);
    if (approved) return response.headers.getSetCookie().find(c => c.startsWith('__Host-lawyeon_session=')).split(';')[0];
  }

  let manager, teammate, outsider, privateCase, direct, first, firstFile;
  const file = { name:'검토 자료.bin', data:Buffer.from([0,255,13,10,0,128,17]).toString('base64') };
  const another = { name:'일정.txt', data:Buffer.from('다음 접수일\n').toString('base64') };
  const messages = (channel, parent) => 'messages?channel=' + channel + (parent ? '&parent=' + parent : '');
  const download = (channel, id) => 'file?channel=' + channel + '&id=' + id;
  const rename = (session, channel, expectedName, name, status = 200) =>
    json(session,'channel-info?channel=' + channel,{action:'rename',expectedName,name},status);
  const deleteRoom = (session, channel, expectedName, status = 200) =>
    json(session,'channel-info?channel=' + channel,{action:'delete',expectedName},status);
  const rosterRoom = async (session, channel) => (await json(session,'channels')).channels.find(row => row.id === channel);

  await t.test('approved staff can create cases and a two-person DM', async () => {
    await json(null, 'channels', undefined, 401);
    manager = await login(operator);
    await login(observer, false);
    for (const person of [colleague,observer]) {
      const result = await json(manager,'staff',{email:person.email,name:person.name});
      person.id = result.id;
    }
    teammate = await login(colleague);
    outsider = await login(observer);
    const workspace = await json(manager,'channels');
    assert.equal(workspace.staff.canManageStaff,true);
    assert.equal(workspace.capabilities.attachments.max_files,4);
    assert.equal(Boolean(workspace.capabilities.messageActions),schemaVersion >= 7);
    assert.equal(Boolean(workspace.capabilities.channelWork),schemaVersion >= 10);
    assert.equal(Boolean(workspace.capabilities.channelRename),schemaVersion >= 11);
    assert.equal(Boolean(workspace.capabilities.channelDelete),schemaVersion >= 11);
    assert.equal(workspace.capabilities.editableNavigation,schemaVersion >= 26);
    assert.equal(workspace.capabilities.deletedMessages,schemaVersion >= 34);
    assert.equal(workspace.capabilities.caseOrder,schemaVersion >= 35);
    assert.equal(workspace.capabilities.channelInvites,schemaVersion >= 27);
    if (schemaVersion < 26) await json(manager,'navigation',undefined,404);
    if (schemaVersion < 25) assert.deepEqual(workspace.capabilities.defaultChannelMembers,[]);
    privateCase = (await json(manager,'channels',{kind:'case',name:'Case documents',members:[colleague.id]})).id;
    direct = (await json(manager,'channels',{kind:'direct',members:[colleague.id]})).id;
    if (schemaVersion < 11) {
      const route = 'channel-info?channel=' + privateCase;
      await json(manager,route,{action:'rename',name:'Unavailable',expectedName:'Case documents'},404);
      await json(manager,route,{action:'delete',expectedName:'Case documents'},404);
      assert.equal((await json(manager,'channels')).channels.find(c => c.id === privateCase).name,'Case documents');
    }
    if (schemaVersion < 10) {
      const route = 'channel-work?channel=' + privateCase;
      await json(manager,route + '&view=canvas',undefined,404);
      await json(manager,route,{action:'save-canvas',body:'Pending migration',version:0},404);
    }
    const otherRoster = await json(teammate,'channels');
    assert.ok(otherRoster.channels.find(c => c.id === privateCase));
    assert.equal(otherRoster.channels.find(c => c.id === direct).members.length,2);
    const partnerRoom = await json(teammate,'channels',{kind:'direct',members:[workspace.staff.id]});
    assert.equal(partnerRoom.id,direct);
    assert.ok((await json(outsider,'channels')).channels.every(c => c.id !== privateCase && c.id !== direct));
  });

  await t.test('per-user previews and independent thread receipts',{skip:schemaVersion<31},async()=>{
    const room=(await json(manager,'channels',{kind:'case',name:'Notification QA',members:[colleague.id]})).id;
    const set=(mode,preview)=>({action:'preferences',alert_mode:mode,show_preview:preview});
    const settings=()=>json(teammate,'delivery?view=settings');
    assert.equal((await settings()).show_preview,true);
    await json(teammate,'delivery',{...set('mute',false),staff_id:(await json(manager,'channels')).staff.id},400);
    await json(teammate,'delivery',set('mentions','false'),400);
    await json(teammate,'delivery',set('all',false),200);
    assert.equal((await settings()).alert_mode,'all');
    assert.equal((await json(manager,'delivery?view=settings')).show_preview,true);
    const override=mode=>json(teammate,'delivery',{action:'settings',channel:room,mode},200);
    await override('mentions');
    assert.deepEqual((await settings()).overrides.filter(r=>r.channel_id===room),[{channel_id:room,mode:'mentions'}]);
    assert.equal((await json(teammate,'delivery?view=settings&channel='+room)).mode,'mentions');
    const independent=await json(manager,'delivery?view=settings&channel='+room);
    assert.equal(independent.mode,'default');
    assert.ok(!independent.overrides.some(r=>r.channel_id===room));
    await override('default');
    assert.ok(!(await settings()).overrides.some(r=>r.channel_id===room));
    assert.equal((await settings()).alert_mode,'all');
    const feed=since=>json(teammate,'delivery?view=feed'+(since?'&since='+encodeURIComponent(since):''));
    const start=(await feed()).cursor;
    const root=await json(manager,messages(room),{request_id:randomUUID(),body:'Preview fixture'});
    const reply=await json(manager,messages(room,root.id),{request_id:randomUUID(),body:'Reply fixture'});
    const hidden=(await feed(start)).messages.find(m=>m.id===root.id);
    assert.equal(hidden.sender,null);assert.equal(hidden.label,null);
    await override('mute');
    assert.ok(!(await feed(start)).messages.some(m=>m.id===root.id));
    await override('default');
    assert.equal((await rosterRoom(teammate,room)).unread,2);
    assert.equal((await rosterRoom(manager,room)).unread,0);
    await json(teammate,'read?channel='+room,{messageId:root.id},200);
    const pending=await rosterRoom(teammate,room);
    assert.equal(pending.unread,1);assert.equal(pending.unread_root,root.id);assert.equal(pending.unread_reply,reply.id);
    assert.equal(pending.latest_unseen_reply,reply.id);
    const seen=(messageId,activityId,status=200)=>json(teammate,'read?channel='+room,{messageId,activityId},status);
    await seen(root.id,'invalid',400);
    await seen(root.id,root.id,404);
    const other=(await json(manager,'channels',{kind:'case',name:'Other receipt QA',members:[colleague.id]})).id;
    const otherRoot=await json(manager,messages(other),{request_id:randomUUID(),body:'Other conversation'});
    const otherReply=await json(manager,messages(other,otherRoot.id),{request_id:randomUUID(),body:'Other reply'});
    await seen(root.id,otherReply.id,404);
    await deleteRoom(manager,other,'Other receipt QA');
    assert.equal((await rosterRoom(teammate,room)).latest_unseen_reply,reply.id);

    // Opening the channel clears its dot without consuming replies in a closed thread.
    await seen(root.id,reply.id);
    const visited=await rosterRoom(teammate,room);
    assert.equal(visited.latest_unseen_reply,null);
    assert.equal(visited.unread_replies,1);
    assert.equal(visited.unread_reply,reply.id);

    // An older snapshot arriving late cannot hide newer channel or thread activity.
    const nextReply=await json(manager,messages(room,root.id),{request_id:randomUUID(),body:'New reply'});
    await seen(root.id,reply.id);
    assert.equal((await rosterRoom(teammate,room)).latest_unseen_reply,nextReply.id);
    await json(teammate,'read?channel='+room,{messageId:reply.id,parentId:root.id},200);
    assert.equal((await rosterRoom(teammate,room)).unread_reply,nextReply.id);
    const nextRoot=await json(manager,messages(room),{request_id:randomUUID(),body:'New channel message'});
    const latest=await json(manager,messages(room,root.id),{request_id:randomUUID(),body:'Reply after new channel message'});
    await seen(root.id,latest.id);
    const raced=await rosterRoom(teammate,room);
    assert.equal(raced.first_unread_id,nextRoot.id);
    assert.equal(raced.latest_unseen_reply,latest.id);
    await seen(nextRoot.id,latest.id);
    await seen(root.id,reply.id);
    const confirmed=await rosterRoom(teammate,room);
    assert.equal(confirmed.first_unread_id,null);
    assert.equal(confirmed.latest_unseen_reply,null);
    assert.equal(confirmed.unread_replies,2);
    await json(teammate,'read?channel='+room,{messageId:latest.id,parentId:root.id},200);
    assert.equal((await rosterRoom(teammate,room)).unread,0);
    await json(teammate,'delivery',set('default',true),200);
    const shown=(await json(teammate,'push-notifications?view=inbox')).items.find(m=>m.message_id===root.id);
    assert.equal(shown.label,'Preview fixture');assert.ok(shown.sender);
    await deleteRoom(manager,room,'Notification QA');
  });

  await t.test('device sessions outlive Google proof and sign-out revokes just one device',{skip:schemaVersion < 29},async () => {
    const day = 86400000, started = Date.now();
    const firstDevice = await login(colleague,true,60);
    const token = firstDevice.split('=')[1];
    const session = openCookie(key,token,'device-session',started+29*day);
    assert.ok(session, 'The device session must survive the original Google proof');
    assert.ok(session.exp >= started+30*day-1000 && session.exp <= Date.now()+30*day+1000);
    assert.equal(openCookie(key,token,'device-session',session.exp),null);
    assert.equal(openCookie(key,token,'session'),null, 'Older Edge versions must fail closed');
    await json(firstDevice,'channels');
    await json(firstDevice,'sign-out',{},200);
    await json(firstDevice,'channels',undefined,401);
    await json(firstDevice,'sign-out',{},200);
    await json(teammate,'channels');

    const device = await login(colleague);
    const {sid} = openCookie(key,device.split('=')[1],'device-session');
    await admin.query(`update ${schema}.device_sessions set expires_at=now()-interval '1 second' where session_key=$1`,['device:'+sid]);
    await json(device,'channels',undefined,401);
    const legacy = '__Host-lawyeon_session='+seal(key,{type:'session',sub:colleague.sub,email:colleague.email,exp:Date.now()+60000});
    await json(legacy,'channels');
    await json(legacy,'sign-out',{},200);
    await json(legacy,'channels',undefined,401);
    await json(teammate,'channels');
    const oldLegacy = '__Host-lawyeon_session='+seal(key,{type:'session',sub:colleague.sub,email:colleague.email,exp:Date.now()+120000});
    await admin.query(`update ${schema}.staff set enabled=false where id=$1`,[colleague.id]);
    await json(teammate,'channels',undefined,403);
    await admin.query(`update ${schema}.staff set enabled=true where id=$1`,[colleague.id]);
    await json(teammate,'channels',undefined,401);
    await json(oldLegacy,'channels',undefined,401);
    teammate = await login(colleague);
    await json(teammate,'channels');
    await json(manager,'channels');
  });

  await t.test('default staff membership, room navigation and DM privacy',{skip:schemaVersion < 25},async () => {
    const {verifySharedNavigation} = await import('./shared-navigation.http.mjs');
    await verifySharedNavigation({json,login,manager,teammate,outsider,privateCase,direct});
  });
  await t.test('channel navigation and case transitions', async () => {
    const {verifyChannelNavigation} = await import('./navigation.http.mjs');
    await verifyChannelNavigation({json,manager,teammate,outsider,colleague,admin,privateCase,direct,schemaVersion});
  });
  await t.test('workspace search returns only accessible documents and paginates', {skip:schemaVersion < 22}, async () => {
    const {verifyAdvancedSearch} = await import('./advanced-search-http.mjs');
    await verifyAdvancedSearch({json,manager,teammate,outsider,colleague,admin});
  });
  await t.test('work item HTTP permissions and multi-page results',{skip:schemaVersion < 16},async () => {
    const {verifyWorkItemsHttp} = await import('./work-items.http.mjs');
    const room = (await json(manager,'channels',{kind:'case',name:'Work items HTTP fixture',members:[colleague.id]})).id;
    await verifyWorkItemsHttp({json,manager,teammate,outsider,room,otherRoom:direct});
  });

  await t.test('the case hierarchy preserves room-specific membership', {skip:schemaVersion < 8}, async () => {
    const openCase = (session, name, members) => json(session, 'channels', {kind:'case', name, members});
    const parentId = async room => (await admin.query(
      'select parent_id from lawyeon_messenger.channels where id=$1', [room])).rows[0].parent_id;
    const rooms = async session => (await json(session,'channels')).channels;
    let root, operations, qa;
    if (schemaVersion >= 24) {
      const seeded = await rooms(manager);
      root = seeded.find(c => c.nav_id === 'cases').id;
      operations = seeded.find(c => c.nav_id === 'inquiries').id;
      qa = seeded.find(c => c.nav_id === 'hr').id;
      assert.equal(await parentId(privateCase),root);
      assert.ok(!(await rooms(outsider)).some(c => c.id === root));
      // Give the observer access to the structural room alone to verify it confers no child access.
      await admin.query('insert into lawyeon_messenger.channel_members(channel_id,staff_id) values($1,$2)',[root,observer.id]);
      const ordinary = schemaVersion >= 26
        ? await openCase(manager,'문의·수임',[colleague.id])
        : await openCase(teammate,'문의·수임',[]);
      const independent = await rosterRoom(teammate,ordinary.id);
      assert.equal(independent.nav_id,null);
      assert.equal(independent.case_phase,'active');
      assert.equal(await parentId(ordinary.id),root);
    } else {
      assert.equal(await parentId(privateCase), null, 'a workspace may start without a case group');
      await json(teammate,'channels',{kind:'case',name:'사건 관리',members:[]},403);
      root = (await openCase(manager,'사건 관리',[observer.id])).id;
      operations = (await openCase(manager,'문의·수임',[])).id;
      qa = (await openCase(manager,'메신저 기능 확인',[])).id;
    }
    const child = (await openCase(manager,'Synthetic following case',[colleague.id])).id;
    assert.equal(await parentId(privateCase),root);
    assert.equal(await parentId(child),root);
    for (const room of [operations,qa,direct,root]) assert.equal(await parentId(room),null);
    const parentView = await rooms(manager), memberView = await rooms(teammate), outsideView = await rooms(outsider);
    assert.equal(parentView.find(c => c.id === child).parent_id,root);
    assert.equal(memberView.find(c => c.id === child).parent_id,null);
    assert.ok(!memberView.some(c => c.id === root));
    assert.ok(outsideView.some(c => c.id === root));
    assert.ok(!outsideView.some(c => c.id === child || c.id === privateCase));
    if (schemaVersion < 11) {
      // 011 supersedes 008's name-based triggers. Replay 008 only on matching historical schemas.
      await admin.query('update lawyeon_messenger.channels set parent_id=null where id=$1',[child]);
      await admin.query(await readFile(new URL('./008-case-channel-parent.sql',import.meta.url),'utf8'));
      assert.equal(await parentId(child),root);
    }
  });

  await t.test('only the designated administrator can rename a joined room and manage its members', {skip:schemaVersion < 11}, async () => {
    const workspace = await json(manager,'channels');
    const roomName = 'Administration fixture';
    const createFixture = (name, legacyMembers) => schemaVersion >= 26
      ? json(manager,'channels',{kind:'case',name,members:[colleague.id]})
      : json(teammate,'channels',{kind:'case',name,members:legacyMembers});
    const {id:room} = await createFixture(roomName,[workspace.staff.id]);
    const originRoom = await rosterRoom(manager,room);
    const senderView = await rosterRoom(teammate,room);
    assert.equal(originRoom.can_rename,true);
    assert.equal(originRoom.can_delete,true);
    assert.equal(senderView.can_rename,false);
    assert.equal(senderView.can_delete,false);
    assert.equal(senderView.can_add_members,false);
    const firstMsg = await json(teammate,messages(room),{request_id:randomUUID(),body:'Rename preserves this message'});
    const reply = await json(manager,messages(room,firstMsg.id),{request_id:randomUUID(),body:'Thread stays in the same room'});
    await rename(null,room,roomName,'Signed out',401);
    await rename(outsider,room,roomName,'Inaccessible',404);
    await rename(teammate,room,roomName,'Created by me',403);
    await deleteRoom(teammate,room,roomName,403);
    await deleteRoom(outsider,room,roomName,404);
    const addMember = {status:'진행 중',next_action:'',add_members:[observer.id]};
    await json(teammate,'channel-info?channel=' + room,addMember,403);
    await json(teammate,'staff',{email:'unapproved@example.invalid',name:'Unapproved'},403);
    const hiddenName = 'Private isolated room';
    const {id:hiddenRoom} = await createFixture(hiddenName,[]);
    if (schemaVersion >= 25) {
      // The administrator joins new cases by default, then may deliberately leave an ordinary unheld case.
      const lifecycle = 'channel-lifecycle?channel=' + hiddenRoom;
      const {version} = await json(manager,lifecycle);
      await json(manager,lifecycle,{action:'leave',version},200);
    }
    assert.equal(await rosterRoom(manager,hiddenRoom),undefined);
    await rename(manager,hiddenRoom,hiddenName,'Manager outside room',404);
    await deleteRoom(manager,hiddenRoom,hiddenName,404);
    const duplicate = (await json(manager,'channels',{kind:'case',name:'Already Visible',members:[]})).id;
    assert.ok(duplicate);
    for (const invalidName of ['  ','Line\nbreak','Tab\tmiddle','가'.repeat(101)]) await rename(manager,room,roomName,invalidName,400);
    await rename(manager,room,roomName,'  already visible  ',409);
    const longName = '𠮷'.repeat(100);
    const renamed = await rename(manager,room,roomName,' ' + longName + ' ');
    assert.equal(renamed.id,room);
    assert.equal(renamed.name,longName);
    assert.equal(renamed.conflict,false);
    assert.equal((await rename(manager,room,roomName,longName)).conflict,false);
    const stale = await rename(manager,room,roomName,'An out-of-date choice');
    assert.equal(stale.conflict,true);
    assert.equal(stale.name,longName);
    // A hidden room's name must not be disclosed through duplicate-name validation.
    assert.equal((await rename(manager,room,longName,hiddenName)).name,hiddenName);
    const current = await rosterRoom(manager,room);
    assert.deepEqual(current.members,originRoom.members);
    assert.equal(current.parent_id,originRoom.parent_id);
    assert.equal((await rosterRoom(teammate,room)).name,hiddenName);
    assert.deepEqual((await json(manager,messages(room))).messages.map(m => m.id),[firstMsg.id]);
    assert.deepEqual((await json(teammate,messages(room,firstMsg.id))).messages.map(m => [m.id,m.parent_id]),[[reply.id,firstMsg.id]]);
    await json(manager,'channel-info?channel=' + room,addMember,200);
    assert.ok((await rosterRoom(outsider,room)).id);
    await rename(outsider,room,hiddenName,'New member',403);
    await admin.query(`update ${schema}.channel_members set can_post=false where channel_id=$1 and staff_id=$2`,[room,workspace.staff.id]);
    assert.equal((await rosterRoom(manager,room)).can_rename,true);
    assert.equal((await rename(manager,room,hiddenName,'Manager with read-only posting')).conflict,false);
    const dm = await rosterRoom(manager,direct);
    assert.equal(dm.can_rename,false);
    assert.equal(dm.can_delete,false);
    await rename(manager,direct,dm.name,'Not a channel',403);
    await deleteRoom(manager,direct,dm.name,403);
    const announcement = workspace.channels.find(c => c.kind === 'announcement');
    assert.equal(announcement.can_rename,true);
    assert.equal(announcement.can_delete,false);
    assert.equal((await rename(manager,announcement.id,announcement.name,'Renamed announcements')).id,announcement.id);
    await deleteRoom(manager,announcement.id,'Renamed announcements',403);

    const bot = await admin.connect();
    try {
      await bot.query('begin');
      const {rows:[relo]} = await bot.query(`select google_subject from ${schema}.staff where email='relo@lawyeon.invalid'`);
      await bot.query(`select set_config('lawyeon_messenger.google_subject',$1,true)`,[relo.google_subject]);
      await bot.query('set local role lawyeon_messenger_runtime');
      const permissions = await bot.query(`select ${schema}.can_rename_channel($1) as rename, ${schema}.can_delete_channel($1) as remove`,[room]);
      assert.deepEqual(permissions.rows[0],{rename:false,remove:false});
      for (const [sql,args] of [
        [`select ${schema}.rename_channel($1,$2,$3)`,[room,'Relo rename',hiddenName]],
        [`select ${schema}.delete_channel($1,$2)`,[room,hiddenName]],
        [`select ${schema}.add_case_members($1,$2::uuid[])`,[room,[colleague.id]]],
        [`select ${schema}.approve_staff($1,$2,null)`,['relo-approval@example.invalid','Unapproved']]
      ]) {
        await bot.query('savepoint permission_check');
        await assert.rejects(bot.query(sql,args),error => ['42501','P0002'].includes(error.code));
        await bot.query('rollback to savepoint permission_check');
      }
    } finally { try { await bot.query('rollback'); } finally { bot.release(); } }
  });

  await t.test('renaming a hierarchy or center room never reclassifies that channel or its children', {skip:schemaVersion < 11}, async () => {
    const workspace = await json(manager,'channels');
    const root = workspace.channels.find(c => schemaVersion >= 24 ? c.nav_id === 'cases' : c.sidebar_group === 'case_root');
    const center = workspace.channels.find(c => schemaVersion >= 24 ? c.nav_id === 'inquiries' : c.sidebar_group === 'center' && c.sidebar_order === 1);
    const quality = workspace.channels.find(c => schemaVersion >= 24 ? c.nav_id === 'hr' : c.sidebar_group === 'other');
    for (const [original, display] of [[root,'Matter management'],[center,'Intake desk'],[quality,'Quality checks']]) {
      assert.ok(original);
      const oldName = original.name;
      assert.equal((await rename(manager,original.id,oldName,display)).conflict,false);
      const room = await rosterRoom(manager,original.id);
      assert.equal(room.sidebar_group,original.sidebar_group);
      assert.equal(room.sidebar_order,original.sidebar_order);
      assert.equal(room.parent_id,null);
      if (schemaVersion >= 24) {
        assert.deepEqual([room.nav_id,room.nav_parent,room.nav_order],[original.nav_id,original.nav_parent,original.nav_order]);
        assert.equal(room.can_delete,false);
        await deleteRoom(manager,room.id,room.name,403);
      }
      const {id} = await json(manager,'channels',{kind:'case',name:oldName,members:[]});
      const reused = await rosterRoom(manager,id);
      assert.equal(reused.sidebar_group,'case');
      assert.equal(reused.parent_id,root.id);
      if (schemaVersion >= 24) assert.deepEqual([reused.nav_id,reused.case_phase],[null,'active']);
    }
    assert.equal((await rosterRoom(manager,privateCase)).parent_id,root.id);
    const {id:future} = await json(manager,'channels',{kind:'case',name:'Later ordinary case',members:[]});
    assert.equal((await rosterRoom(manager,future)).parent_id,root.id);
    assert.equal((await rosterRoom(manager,root.id)).can_delete,false);
    await deleteRoom(manager,root.id,'Matter management',403);
  });

  await t.test('HTTP drafts are private and an atomic send retry preserves newer work', {skip:schemaVersion < 9}, async () => {
    const room = (await json(manager,'channels',{kind:'case',name:'Draft HTTP fixture',members:[colleague.id]})).id;
    const draft = 'drafts?channel=' + room;
    const msg = messages(room);
    const body = 'Original unposted text';
    const firstDraft = await json(manager,draft,{body,version:0},200);
    assert.equal(firstDraft.version,1);
    assert.equal((await json(manager,draft)).body,body);
    assert.equal((await json(teammate,draft)).body,'');
    assert.ok(!(await json(teammate,'drafts?offset=0')).drafts.some(d => d.channel_id === room));
    await json(outsider,draft,undefined,404);
    await json(null,draft,undefined,401);
    const requestId = randomUUID();
    const post = {body,request_id:requestId,draft_version:firstDraft.version};
    // The invalid clear is detected after the message insert. Neither operation may survive.
    await json(manager,msg,{...post,draft_version:-1},400);
    assert.equal((await json(manager,msg)).messages.length,0);
    assert.equal((await json(manager,draft)).body,body);
    const sent = await json(manager,msg,post);
    assert.equal(sent.draft.body,'');
    assert.equal(sent.draft.version,2);
    const replacement = await json(manager,draft,{body:'New draft after send',version:2},200);
    const retry = await json(manager,msg,post);
    assert.equal(retry.id,sent.id);
    assert.equal((await json(manager,msg)).messages.length,1);
    assert.equal(retry.draft.body,replacement.body);
    assert.equal(retry.draft.version,replacement.version);
    const listed = (await json(manager,'drafts?offset=0')).drafts.find(d => d.channel_id === room);
    assert.equal(listed.body,replacement.body);
    assert.equal(listed.version,replacement.version);
    const thread = draft + '&parent=' + sent.id;
    await json(manager,thread,{body:'Thread draft',version:0},200);
    assert.equal((await json(manager,thread)).body,'Thread draft');
    assert.equal((await json(manager,draft)).body,replacement.body);
  });

  await t.test('canvas HTTP saves share a room revision and respect each room membership', {skip:schemaVersion < 10}, async () => {
    const room = (await json(manager,'channels',{kind:'case',name:'Canvas HTTP fixture',members:[colleague.id]})).id;
    const route = 'channel-work?channel=' + room;
    const read = (session, channel = room) => json(session,'channel-work?channel=' + channel + '&view=canvas');
    const save = (session, body, version, expected = 200) => json(session,route,{action:'save-canvas',body,version},expected);
    const original = '# Shared notes\n\n- 검토할 항목';
    assert.equal((await read(manager)).canvas.version,0);
    assert.equal((await read(teammate)).canvas.body,'');
    await json(null,route + '&view=canvas',undefined,401);
    await json(outsider,route + '&view=canvas',undefined,404);
    await save(outsider,'No access',0,404);
    const written = (await save(manager,original,0)).canvas;
    assert.equal(written.version,1);
    assert.equal(written.body,original);
    assert.ok(written.updated_at && written.updated_by);
    assert.equal((await read(teammate)).canvas.body,original);
    const stale = (await save(teammate,'Concurrent incompatible edit',0)).canvas;
    assert.equal(stale.conflict,true);
    assert.equal(stale.version,1);
    assert.equal(stale.body,original);
    const maxCanvas = '𠮷'.repeat(20000);
    assert.equal((await save(teammate,maxCanvas,1)).canvas.version,2);
    await save(manager,maxCanvas + '字',2,400);
    assert.equal((await read(manager)).canvas.body,maxCanvas);
    assert.equal((await read(manager,direct)).canvas.body,'');
    const dm = 'channel-work?channel=' + direct;
    await json(teammate,dm,{action:'save-canvas',body:'Only this DM',version:0},200);
    assert.equal((await read(manager,direct)).canvas.body,'Only this DM');
    await json(outsider,dm + '&view=canvas',undefined,404);
    await admin.query(`update ${schema}.channel_members set can_post=false where channel_id=$1 and staff_id=$2`,[room,colleague.id]);
    assert.equal((await read(teammate)).canvas.version,2);
    await save(teammate,'Read-only edit',2,403);
    assert.equal((await read(manager)).canvas.version,2);
  });

  await t.test('task HTTP requests validate assignments, isolate rooms, and preserve concurrent updates and deletions', {skip:schemaVersion < 10}, async () => {
    const room = (await json(manager,'channels',{kind:'case',name:'Task HTTP fixture',members:[colleague.id]})).id;
    const route = 'channel-work?channel=' + room, dmRoute = 'channel-work?channel=' + direct;
    const tasks = route + '&view=tasks';
    const create = {action:'create-task',request_id:randomUUID(),title:'  공유 일정  ',assignee_id:colleague.id,due_date:'2028-02-29'};
    assert.deepEqual((await json(manager,tasks)).tasks,[]);
    await json(null,tasks,undefined,401);
    await json(outsider,tasks,undefined,404);
    await json(outsider,route,create,404);
    await json(manager,route,{...create,due_date:'2026-02-29'},400);
    await json(manager,route,{...create,assignee_id:observer.id},400);
    await json(manager,route,{...create,title:'가'.repeat(241)},400);
    const [left,right] = await Promise.all([1,2].map(() => json(manager,route,create,200)));
    const task = left.task;
    assert.equal(right.task.id,task.id);
    assert.equal(task.channel_id,room);
    assert.equal(task.title,'공유 일정');
    assert.equal(task.assignee_id,colleague.id);
    assert.equal(task.due_date,'2028-02-29');
    assert.equal(task.version,1);
    assert.equal(task.completed,false);
    await json(manager,route,{...create,title:'Changed payload with same request ID'},409);
    assert.deepEqual((await json(teammate,tasks)).tasks.map(t => t.id),[task.id]);
    assert.deepEqual((await json(teammate,dmRoute + '&view=tasks')).tasks,[]);
    const change = {action:'update-task',id:task.id,version:1,title:'Partner revision',assignee_id:null,due_date:null,completed:true};
    await json(manager,dmRoute,change,404);
    await json(manager,dmRoute,{action:'delete-task',id:task.id,version:1},404);
    const first = (await json(teammate,route,change,200)).task;
    assert.equal(first.version,2);
    assert.equal(first.completed,true);
    assert.equal(first.assignee_id,null);
    assert.equal(first.due_date,null);
    await json(manager,route,{...change,version:2,assignee_id:observer.id},400);
    const stale = (await json(manager,route,{...change,title:'Stale revision',completed:false},200)).task;
    assert.equal(stale.conflict,true);
    assert.equal(stale.title,first.title);
    assert.equal(stale.version,first.version);
    const remove = {action:'delete-task',id:task.id,version:1};
    assert.equal((await json(manager,route,remove,200)).task.conflict,true);
    assert.equal((await json(manager,tasks)).tasks.length,1);
    await admin.query(`update ${schema}.channel_members set can_post=false where channel_id=$1 and staff_id=$2`,[room,colleague.id]);
    assert.equal((await json(teammate,tasks)).tasks[0].id,task.id);
    await json(teammate,route,{...create,request_id:randomUUID()},403);
    await json(teammate,route,{...change,version:2,title:'Read only'},403);
    await json(teammate,route,{...remove,version:2},403);
    remove.version = 2;
    const deleted = (await json(manager,route,remove,200)).task;
    assert.equal(deleted.deleted,true);
    assert.equal(deleted.version,3);
    assert.equal((await json(manager,route,remove,200)).task.version,3);
    const afterDeletion = (await json(manager,route,{...change,version:2},200)).task;
    assert.equal(afterDeletion.deleted,true);
    assert.equal(afterDeletion.conflict,true);
    assert.deepEqual((await json(manager,tasks)).tasks,[]);
    const dmTask = (await json(manager,dmRoute,{...create,request_id:randomUUID(),title:'DM only'},200)).task;
    assert.deepEqual((await json(teammate,dmRoute + '&view=tasks')).tasks.map(t => t.id),[dmTask.id]);
    await json(outsider,dmRoute + '&view=tasks',undefined,404);
    assert.deepEqual((await json(manager,tasks)).tasks,[]);
  });

  await t.test('task list paging returns each visible task once', {skip:schemaVersion < 10}, async () => {
    const room = (await json(manager,'channels',{kind:'case',name:'Task paging fixture',members:[]})).id;
    const route = 'channel-work?channel=' + room;
    const created = [];
    for (let i = 0; i < 51; i++) {
      const {task} = await json(manager,route,{action:'create-task',request_id:randomUUID(),title:'Task ' + i,assignee_id:null,due_date:null},200);
      created.push(task.id);
    }
    const list = route + '&view=tasks';
    const firstPage = await json(manager,list);
    assert.equal(firstPage.tasks.length,50);
    assert.ok(firstPage.next.before && firstPage.next.before_id);
    const lastPage = await json(manager,list + '&' + new URLSearchParams(firstPage.next));
    assert.equal(lastPage.tasks.length,1);
    assert.equal(lastPage.next,null);
    assert.deepEqual([...firstPage.tasks,...lastPage.tasks].map(task => task.id).sort(),created.sort());
    await json(manager,list + '&before_id=' + randomUUID(),undefined,400);
  });

  await t.test('file-only send, concurrent retry and byte-identical private download', async () => {
    const post = {body:'',request_id:randomUUID(),attachments:[file,another]};
    const [a,b] = await Promise.all([json(manager,messages(privateCase),post),json(manager,messages(privateCase),post)]);
    assert.equal(a.id,b.id);
    first = a.id;
    const page = await json(teammate,messages(privateCase));
    assert.equal(page.messages.length,1);
    const row = page.messages[0];
    assert.equal(row.body,'');
    assert.deepEqual(row.attachments.map(f => [f.name,f.size]),[file,another].map(f => [f.name,Buffer.from(f.data,'base64').length]));
    firstFile = row.attachments[0].id;
    const response = await request(teammate,download(privateCase,firstFile));
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'application/octet-stream');
    assert.match(response.headers.get('content-disposition'),/attachment;.*filename\*=/);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(file.data,'base64'));
    await json(manager,messages(privateCase),{...post,attachments:[another,file]},409);
    await json(manager,messages(direct),post,409);
    assert.equal((await request(outsider,download(privateCase,firstFile))).status,404);
    assert.equal((await request(null,download(privateCase,firstFile))).status,401);
    assert.equal((await request(manager,download(direct,firstFile))).status,404);
  });

  await t.test('DMs and thread replies preserve their own attachment memberships', async () => {
    const dmPost = await json(teammate,messages(direct),{body:'Private file',request_id:randomUUID(),attachments:[another]});
    const reply = await json(teammate,messages(privateCase,first),{body:'Thread file',request_id:randomUUID(),attachments:[another]});
    const conversation = await json(manager,messages(privateCase,first));
    assert.equal(conversation.messages[0].id,reply.id);
    assert.equal(conversation.messages[0].attachments[0].name,another.name);
    assert.equal(conversation.root.id,first);
    assert.equal(conversation.root.attachments.length,2);
    assert.equal((await json(manager,messages(privateCase))).messages.length,1);
    const dm = (await json(manager,messages(direct))).messages[0];
    assert.equal(dm.id,dmPost.id);
    assert.equal((await request(manager,download(direct,dm.attachments[0].id))).status,200);
    assert.equal((await request(outsider,download(direct,dm.attachments[0].id))).status,404);
    await json(outsider,messages(direct),undefined,404);
    await json(manager,messages(privateCase,dm.id),{body:'Outside thread',request_id:randomUUID(),attachments:[file]},404);
  });

  await t.test('file search, inboxes and reactions work without optional message actions', async () => {
    const results = await json(manager,'search?q=' + encodeURIComponent(file.name));
    assert.ok(results.messages.some(item => item.id === first && item.attachments[0].name === file.name));
    const outside = await json(outsider,'search?q=' + encodeURIComponent(file.name));
    assert.equal(outside.messages.length,0);
    const threads = await json(manager,'inbox?view=threads');
    assert.ok(threads.messages.some(item => item.root_id === first));
    await json(teammate,messages(privateCase),{body:'@Manager Review', request_id:randomUUID()});
    const mentions = await json(manager,'inbox?view=mentions');
    assert.ok(mentions.messages.some(item => item.body === '@Manager Review'));
    const result = await json(manager,'reaction?channel=' + privateCase,
      {messageId:first,emoji:'👍',active:true},200);
    assert.equal(result.reactions[0].mine,true);
    await json(manager,'read?channel=' + privateCase,{messageId:first},200);
    if (schemaVersion === 6) {
      const response = await request(manager,'message-list?view=saved');
      assert.ok([403,404,405,501].includes(response.status),'Optional list availability was reported incorrectly');
    }
  });

  await t.test('search combines channel, displayed author, links, files and Seoul calendar dates', async () => {
    const search = async (session, q) => (await json(session, 'search?q=' + encodeURIComponent(q))).messages;
    const threadLink = await json(teammate, messages(privateCase, first), {
      body: 'Shared review https://example.invalid/reference', request_id: randomUUID(), attachments: [another]
    });
    const earlier = await json(teammate, messages(privateCase, first), {
      body: 'Shared review https://example.invalid/earlier', request_id: randomUUID(), attachments: [another]
    });
    await admin.query(`update ${schema}.messages set created_at = '2026-01-31T15:00:00Z' where id = $1`, [threadLink.id]);
    await admin.query(`update ${schema}.messages set created_at = '2026-01-31T14:59:59Z' where id = $1`, [earlier.id]);
    const base = 'Shared review in:"Case documents" from:@Colleague has:link has:file';
    const hits = await search(manager, base + ' after:2026-02-01 before:2026-02-02');
    assert.deepEqual(hits.map(m => [m.id, m.parent_id]), [[threadLink.id, first]]);
    assert.deepEqual((await search(manager, base + ' before:2026-02-01')).map(m => m.id), [earlier.id]);
    assert.equal((await search(outsider, base)).length, 0);
    assert.ok((await search(manager, 'in:Colleague from:Colleague has:file')).every(m => m.channel_id === direct));
    assert.ok((await search(manager, 'in:Colleague has:file')).some(m => m.channel_id === direct));
    assert.equal((await search(manager, base + ' after:2026-02-02')).length, 0);
    await json(manager, 'search?q=before:2026-02-30', undefined, 400);
  });

  await t.test('invalid batches are atomic and read-only participants cannot upload', async () => {
    const route = messages(privateCase);
    const before = (await json(manager,route)).messages.length;
    for (const [attachments,status] of [[[file,{...another,data:'!'}],400],[Array(5).fill(file),413]]) {
      await json(manager,route,{body:'Rejected',request_id:randomUUID(),attachments},status);
    }
    assert.equal((await json(manager,route)).messages.length,before);
    await admin.query(`update ${schema}.channel_members set can_post=false where channel_id=$1 and staff_id=$2`, [privateCase,colleague.id]);
    assert.equal((await request(teammate,download(privateCase,firstFile))).status,200);
    await json(teammate,route,{body:'Read only',request_id:randomUUID(),attachments:[file]},403);
    await admin.query(`delete from ${schema}.channel_members where channel_id=$1 and staff_id=$2`, [privateCase,colleague.id]);
    assert.equal((await request(teammate,download(privateCase,firstFile))).status,404);
  });

  await t.test('pins, private saves, revisions and removal follow the message', {skip:schemaVersion < 7}, async () => {
    const route = 'message-action?channel=' + direct;
    const message = (await json(manager,messages(direct))).messages[0];
    const action = (session, data, expected = 200) =>
      json(session,route,{messageId:message.id,...data},expected);
    await action(manager,{action:'pin',active:true});
    await action(manager,{action:'save',active:true});
    assert.equal((await json(teammate,'message-list?view=pins&channel=' + direct)).messages[0].id,message.id);
    assert.equal((await json(manager,'message-list?view=saved')).messages[0].id,message.id);
    assert.equal((await json(teammate,'message-list?view=saved')).messages.length,0);
    await action(manager,{action:'edit',body:'Not the author',revision:message.revision},403);
    await action(teammate,{action:'edit',body:'Updated attachment caption',revision:message.revision});
    await action(teammate,{action:'edit',body:'Stale caption',revision:message.revision},409);
    const updated = (await json(manager,messages(direct))).messages[0];
    assert.equal(updated.body,'Updated attachment caption');
    await action(teammate,{action:'delete',revision:updated.revision});
    const remaining = (await json(manager,messages(direct))).messages;
    if (schemaVersion >= 34) {
      assert.ok(!remaining.some(m=>m.id===message.id));
      assert.ok((await json(manager,'message-list?view=deleted&channel='+direct)).items.some(m=>m.id===message.id));
    } else {
      assert.ok(remaining[0].deleted_at);
      assert.deepEqual(remaining[0].attachments,[]);
    }
    assert.equal((await request(manager,download(direct,message.attachments[0].id))).status,404);
    assert.equal((await json(manager,'message-list?view=saved')).messages.length,0);
  });

  await t.test('deleted threads leave no stub or accessible replies and only a joined administrator can purge',
    {skip:schemaVersion < 34},async()=>{
    const name='Thread cleanup QA';
    const {id:room}=await json(manager,'channels',{kind:'case',name,members:[colleague.id]});
    const route='message-action?channel='+room, bin='message-list?view=deleted&channel='+room;
    const marker='threadremoved'+randomBytes(5).toString('hex');
    const post=await json(teammate,messages(room),{body:marker,request_id:randomUUID()});
    const reply=await json(manager,messages(room,post.id),{body:marker+' child',request_id:randomUUID(),attachments:[file]});
    const thread=await json(manager,messages(room,post.id));
    const fileId=thread.messages[0].attachments[0].id;
    await json(manager,route,{messageId:reply.id,action:'save',active:true},200);
    await json(manager,route,{messageId:post.id,action:'purge',revision:1},400);
    await json(teammate,route,{messageId:post.id,action:'delete',revision:thread.root.revision},200);
    assert.equal((await json(teammate,'channels')).capabilities.deletedMessages,false);
    await json(teammate,bin,undefined,403);
    await json(manager,bin+'&before_id='+post.id,undefined,400);
    for(const who of [manager,teammate]){
      assert.equal((await json(who,messages(room))).messages.length,0);
      await json(who,messages(room,post.id),undefined,404);
      assert.equal((await request(who,download(room,fileId))).status,404);
      assert.equal((await json(who,'search?q='+marker)).messages.length,0);
      assert.ok(!(await json(who,'message-list?view=saved')).messages.some(m=>m.id===reply.id));
      assert.equal((await rosterRoom(who,room)).unread,0);
    }
    const deleted=await json(manager,bin);
    assert.equal(deleted.items.length,1);
    const item=deleted.items[0];
    assert.equal(item.id,post.id);
    assert.equal(item.replies,1);assert.equal(item.files,1);
    assert.ok(!JSON.stringify(deleted).includes(marker));
    const purge={action:'purge',messageId:post.id,revision:item.revision};
    await json(teammate,route,purge,403);
    await json(manager,route,{...purge,revision:purge.revision+1},409);
    await json(manager,route,purge,200);
    assert.equal((await json(manager,bin)).items.length,0);
    await json(manager,route,purge,404);
    await deleteRoom(manager,room,name);
  });

  await t.test('admin can position matters and change phase without opening a conversation',
    {skip:schemaVersion < 35},async()=>{
    const create=async name=>(await json(manager,'channels',{kind:'case',name,members:[colleague.id],casePhase:'active'})).id;
    const a=await create('Sort alpha'), b=await create('Sort beta');
    const version=(await json(manager,'navigation')).version;
    const params={action:'move_case',channel:b,phase:'active',expectedPhase:'active',before:a,version};
    await json(teammate,'navigation',params,403);
    await json(manager,'navigation',{...params,phase:'other'},400);
    const result=await json(manager,'navigation',params,200);
    assert.equal(result.id,b);
    assert.ok((await rosterRoom(teammate,b)).case_order<(await rosterRoom(teammate,a)).case_order);
    await json(manager,'navigation',params,409);
    await json(manager,'navigation',{...params,version:result.version,phase:'closed',before:null},200);
    assert.equal((await rosterRoom(manager,b)).case_phase,'closed');
    await deleteRoom(manager,a,'Sort alpha');await deleteRoom(manager,b,'Sort beta');
  });

  await t.test('cloud author has an independent identity in member channels', async () => {
    const requestId = randomUUID();
    const sql = `select ${schema}.post_relo($1,$2,$3,$4) as id`;
    const values = [privateCase,'Cloud reply',first,requestId];
    const posted = (await admin.query(sql,values)).rows[0].id;
    assert.equal((await admin.query(sql,values)).rows[0].id,posted);
    const thread = await json(manager,messages(privateCase,first));
    assert.equal(thread.messages.find(message => message.id === posted).author_name,'Relo');
    await assert.rejects(admin.query(sql,[direct,'Private message',null,randomUUID()]),{code:'42501'});
    // Top-level delegation became available in 041 and requires a request ID.
    await json(manager,messages(privateCase),{author:'relo',body:'No request ID'},schemaVersion >= 41 ? 400 : 403);
  });

  await t.test('permanent channel deletion removes all room content and preserves neighboring rooms', {skip:schemaVersion < 11}, async () => {
    const name = 'Remove this channel';
    const {id:room} = await json(manager,'channels',{kind:'case',name,members:[colleague.id]});
    const neighbor = (await json(manager,'channels',{kind:'case',name:'Keep this channel',members:[colleague.id]})).id;
    const neighborPost = await json(teammate,messages(neighbor),{request_id:randomUUID(),body:'Neighbor is unchanged'});
    const dmPost = await json(manager,messages(direct),{request_id:randomUUID(),body:'DM is unchanged'});
    const marker = 'testedchannelremovalmarker';
    const post = await json(manager,messages(room),{request_id:randomUUID(),body:marker,attachments:[file]});
    const reply = await json(teammate,messages(room,post.id),{request_id:randomUUID(),body:marker + ' reply'});
    const item = (await json(teammate,messages(room))).messages.find(m => m.id === post.id);
    const fileRoute = download(room,item.attachments[0].id);
    assert.equal((await request(teammate,fileRoute)).status,200);
    const draft = 'drafts?channel=' + room + '&parent=' + post.id;
    await json(teammate,draft,{version:0,body:'Not yet sent'},200);
    const work = 'channel-work?channel=' + room;
    await json(manager,work,{action:'save-canvas',version:0,body:'Private case notes'},200);
    await json(manager,work,{action:'create-task',request_id:randomUUID(),title:'Private case task',assignee_id:colleague.id},200);
    for (const action of ['pin','save']) await json(manager,'message-action?channel=' + room,{messageId:post.id,action,active:true},200);
    await json(teammate,'reaction?channel=' + room,{messageId:post.id,emoji:'👍',active:true},200);
    await json(teammate,'read?channel=' + room,{messageId:post.id},200);
    const dependentTables = ['channel_members','messages','message_files','message_drafts','channel_canvases','channel_tasks',
      'channel_reads','reactions','message_pins','message_saves'];
    const counts = async () => {
      const query = dependentTables.map(table => `select '${table}' as kind,count(*)::int as n from ${schema}.${table} where channel_id=$1`).join(' union all ');
      return (await admin.query(query,[room])).rows;
    };
    const before = await counts();
    assert.ok(before.every(row => row.n > 0),JSON.stringify(before));
    const stale = await deleteRoom(manager,room,'Former display name');
    assert.equal(stale.conflict,true);
    assert.equal(stale.deleted,false);
    assert.equal(stale.name,name);
    assert.deepEqual(await counts(),before);
    await deleteRoom(teammate,room,name,403);
    await deleteRoom(outsider,room,name,404);
    const remove = await deleteRoom(manager,room,name);
    assert.equal(remove.deleted,true);
    assert.equal(remove.conflict,false);
    assert.equal(remove.id,room);
    const after = await counts();
    assert.ok(after.every(row => row.n === 0),JSON.stringify(after));
    assert.equal((await admin.query(`select id from ${schema}.channels where id=$1`,[room])).rowCount,0);
    for (const session of [manager,teammate]) {
      assert.equal(await rosterRoom(session,room),undefined);
      await json(session,messages(room),undefined,404);
      await json(session,messages(room,post.id),undefined,404);
      await json(session,draft,undefined,404);
      await json(session,work + '&view=tasks',undefined,404);
      await json(session,work + '&view=canvas',undefined,404);
      assert.equal((await request(session,fileRoute)).status,404);
      assert.ok(!(await json(session,'search?q=' + marker)).messages.some(m => m.id === post.id || m.id === reply.id));
    }
    await deleteRoom(manager,room,name,404);
    assert.ok((await json(manager,messages(neighbor))).messages.some(m => m.id === neighborPost.id));
    assert.ok((await json(teammate,messages(direct))).messages.some(m => m.id === dmPost.id));
    const reused = await json(manager,'channels',{kind:'case',name,members:[]});
    assert.notEqual(reused.id,room);
    assert.deepEqual((await json(manager,messages(reused.id))).messages,[]);
    const root = (await json(manager,'channels')).channels.find(c => schemaVersion >= 24 ? c.nav_id === 'cases' : c.sidebar_group === 'case_root');
    // Exercise the child guard independently of being the protected root.
    await admin.query(`update ${schema}.channels set parent_id=$1 where id=$2`,[neighbor,reused.id]);
    assert.equal((await rosterRoom(manager,neighbor)).can_delete,false);
    await deleteRoom(manager,neighbor,'Keep this channel',403);
    assert.ok((await json(manager,messages(neighbor))).messages.some(m => m.id === neighborPost.id));
    await admin.query(`update ${schema}.channels set parent_id=$1 where id=$2`,[root.id,reused.id]);
  });
  await t.test('workspace administrator can create, rename, reorder and move shared channel entries',{skip:schemaVersion < 26},async () => {
    const {verifyEditableNavigation} = await import('./editable-navigation.http.mjs');
    await verifyEditableNavigation({json,login,manager,teammate,outsider,direct,privateCase});
  });
  await t.test('invite approved participants without changing channel or case details',{skip:schemaVersion < 27},async () => {
    const {verifyChannelInvites} = await import('./channel-invitations.http.mjs');
    await verifyChannelInvites({admin,json,manager,teammate,outsider,direct});
  });
  await t.test('only Ahn may reply as Relo in an eligible shared thread', {skip:schemaVersion < 28}, async () => {
    const {verifyDelegatedReplies} = await import('./delegated-replies.http.mjs');
    await verifyDelegatedReplies({admin, json, request, manager, teammate, outsider, direct, schemaVersion});
  });
  await t.test('operator edits Relo channel posts and replies without owning them',{skip:schemaVersion < 42},async () => {
    const {verifyReloMessageEdits} = await import('./relo-message-edits.http.mjs');
    await verifyReloMessageEdits({admin,json,request,manager,teammate,direct});
  });
  await t.test('retired manual scheduling rejects new jobs and preserves pending delivery',{skip:schemaVersion < 12},async () => {
    const {verifyRetiredScheduling} = await import('./retired-scheduling.http.mjs');
    await verifyRetiredScheduling({json,admin,manager,privateCase});
  });
  await t.test('private storage moves verified files, preserves channel access and limits totals to admins',
    {skip:schemaVersion < 32}, async () => {
      const usage = () => json(manager,'storage-usage');
      await json(null,'storage-usage',undefined,401);
      await json(teammate,'storage-usage',undefined,403);
      const before = await usage();
      assert.equal(before.quota_bytes,100000000000);
      assert.equal(before.storage_bytes,137);
      const {id:room} = await json(manager,'channels',{kind:'case',name:'Private storage QA',members:[colleague.id]});
      const post = {body:'File transfer',request_id:randomUUID(),attachments:[file,another]};
      const sent = await json(manager,messages(room),post);
      const [row] = (await json(teammate,messages(room))).messages;
      const [target,fallback] = row.attachments;
      const bytes = Buffer.from(file.data,'base64'), other = Buffer.from(another.data,'base64');
      const verifyDownload = async (id,expected) => {
        const response = await request(teammate,download(room,id));
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control'),/no-store/);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
      };
      const original = async id => (await admin.query(`select bytes from ${schema}.message_files where id=$1`,[id])).rows[0].bytes;
      const issue = async id => {
        const ticket = randomBytes(32).toString('hex');
        const result = await admin.query(`update ${schema}.attachment_jobs set ticket_hash=sha256(convert_to($1,'UTF8')),
          expires=now()+interval '1 minute' where file_id=$2`,[ticket,id]);
        assert.equal(result.rowCount,1);
        return ticket;
      };
      const run = async (ticket,status) => {
        const response = await fetch(endpoint+'attachment-worker',{
          method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket})
        });
        assert.equal(response.status,status,await response.text());
      };
      await verifyDownload(target.id,bytes);
      assert.deepEqual(reads,[]);
      await run(randomBytes(32).toString('hex'),403);
      assert.deepEqual(writes,[]);
      failedUpload = fallback.id;
      await run(await issue(fallback.id),503);
      assert.deepEqual(await original(fallback.id),other);
      await verifyDownload(fallback.id,other);
      const ticket = await issue(target.id);
      await run(ticket,200);
      await run(ticket,403);
      assert.deepEqual(writes,[fallback.id,target.id]);
      assert.deepEqual(objects.get(target.id),bytes);
      assert.equal(await original(target.id),null);
      assert.equal((await json(manager,messages(room),post)).id,sent.id);
      await verifyDownload(target.id,bytes);
      assert.deepEqual(reads,[target.id]);
      await json(outsider,download(room,target.id),undefined,404);
      await json(null,download(room,target.id),undefined,401);
      await json(manager,download(direct,target.id),undefined,404);
      await admin.query(`delete from ${schema}.channel_members where channel_id=$1 and staff_id=$2`,[room,colleague.id]);
      await json(teammate,download(room,target.id),undefined,404);
      assert.deepEqual(reads,[target.id], 'Unauthorized reads must not contact Storage');
      assert.deepEqual(await usage(),{
        erp_files:before.erp_files+2,erp_bytes:before.erp_bytes+bytes.length+other.length,
        stored_files:1,stored_bytes:bytes.length,storage_bytes:137+bytes.length,quota_bytes:100000000000
      });
      for (const role of ['anon','authenticated']) {
        const client = await admin.connect();
        try {
          await client.query('begin');
          await client.query('set local role ' + role);
          assert.deepEqual((await client.query('select id from storage.buckets')).rows,[{id:'other'}]);
          assert.deepEqual((await client.query('select name from storage.objects')).rows,[{name:'unrelated'}]);
          await assert.rejects(client.query(`insert into storage.objects values ('erp-attachments','forbidden','{}')`),
            {code:'42501'});
        } finally {
          try { await client.query('rollback'); } finally { client.release(); }
        }
      }
      await json(manager,'message-action?channel='+room,{messageId:sent.id,action:'delete',revision:row.revision},200);
      await json(manager,download(room,target.id),undefined,404);
      assert.deepEqual(reads,[target.id], 'Deleted messages must not expose stored files to the author');
    });
});
