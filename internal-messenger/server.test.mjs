import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { createApp, isWorkspaceIdentity, openCookie, seal } from './server.mjs';
import { createEmailAuth } from './email-auth.mjs';
const origin='https://messenger.example.test', key=Buffer.alloc(32,7);
const oneId='30000000-0000-4000-8000-000000000001',twoId='30000000-0000-4000-8000-000000000002';
const valid={hd:'lawyeon.com',email_verified:true,email:'one@lawyeon.com',sub:'123',nonce:'12345678901234567890123456789'};
test('workspace requires hosted-domain, verified address, nonce and account subject',()=>{
  assert.equal(isWorkspaceIdentity(valid,valid.nonce),true);
  for(const extra of [{hd:undefined},{hd:'elsewhere.test'},{sub:'bad'},{email_verified:false},{email:'one@elsewhere.test'},{nonce:'other'}])
    assert.equal(isWorkspaceIdentity({...valid,...extra},valid.nonce),false);
  assert.equal(isWorkspaceIdentity({...valid,nonce:undefined},undefined),false);
});
test('signed cookie cannot be forged, used as a different type or accepted after expiry',()=>{
  const value=seal(key,{type:'session',sub:'123',exp:200});
  assert.equal(openCookie(key,value,'session',100).sub,'123');
  assert.equal(openCookie(key,value+'.x','session',100),null);
  assert.equal(openCookie(key,value,'nonce',100),null);
  assert.equal(openCookie(key,value,'session',201),null);
});
test('server checks membership and serves separate cases with audited Relo display',async(t)=>{
  const db=new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role;');
  for(const name of ['001-isolated-messenger.sql','002-visible-author.sql','003-email-admission.sql'])await db.exec(await fs.readFile(new URL('./db/'+name,import.meta.url),'utf8'));
  await db.exec(`
  insert into lawyeon_messenger.staff(id,google_subject,email,display_name,enabled,can_post_as_relo) values
   ('10000000-0000-4000-8000-000000000001','${oneId}','one@lawyeon.com','One',true,true),
   ('10000000-0000-4000-8000-000000000002','${twoId}','two@lawyeon.com','Two',true,false);
  insert into lawyeon_messenger.channels(id,kind,name) values
   ('20000000-0000-4000-8000-000000000001','case','Alpha');
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
  values('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');
  `);
  const channel='20000000-0000-4000-8000-000000000001';
  const delivered=[];
  const users={'one@lawyeon.com':oneId,'two@lawyeon.com':twoId};
  const staffAuth=createEmailAuth({
    projectUrl:'https://example.supabase.co',publishableKey:'test-only',
    async isApproved(email) {
      const r=await db.query('select lawyeon_messenger.email_admitted($1) as ok',[email]);
      return r.rows[0].ok;
    },
    async transport(url,options) {
      const data=JSON.parse(options.body);
      if(url.pathname.endsWith('/otp')){
        assert.equal(data.create_user,false);delivered.push(data.email);
        return new Response('{}',{status:200});
      }
      if(data.token!=='123456' || data.type!=='email' || !users[data.email]) return new Response('{}',{status:400});
      return Response.json({user:{id:users[data.email],email:data.email,email_confirmed_at:'2026-01-01'},expires_in:3600});
    }
  });
  let tail=Promise.resolve();
  const pool={async connect(){let release;const prev=tail;tail=new Promise(r=>{release=r});await prev;return {query:(...args)=>db.query(...args),release};}};
  const server=createApp({pool,staffAuth,origin,key,index:'Sign-in shell',appScript:'',style:''});
  t.after(async()=>{server.close();await db.close()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const firstCookie=(r,name)=>r.headers.getSetCookie().find(c=>c.startsWith(name+'=')).split(';')[0];
  function signInPost(path,body,{host=origin,challenge=''}={}) {
    return fetch(base+'/api/sign-in/'+path,{method:'POST',headers:{Origin:host,'Content-Type':'application/json',Cookie:challenge},body:JSON.stringify(body)});
  }
  async function signIn(email,code='123456'){
    const pre=await signInPost('request',{email});
    assert.equal(pre.status,200);
    return signInPost('verify',{code},{challenge:firstCookie(pre,'__Host-lawyeon_nonce')});
  }
  assert.equal((await fetch(base+'/api/channels')).status,401);
  assert.equal((await signInPost('request',{email:'one@lawyeon.com'},{host:'https://elsewhere.test'})).status,403);
  assert.equal((await signInPost('verify',{code:'123456'})).status,401);
  assert.equal((await signInPost('request',{email:'one@elsewhere.test'})).status,400);
  assert.equal((await signIn('unregistered@lawyeon.com')).status,401);
  assert.equal(delivered.length,0);
  assert.equal((await signIn('one@lawyeon.com','000000')).status,401);
  const one=await signIn('one@lawyeon.com'),two=await signIn('two@lawyeon.com');
  assert.equal(one.status,200);assert.equal(two.status,200);
  const oneCookie=firstCookie(one,'__Host-lawyeon_session'),twoCookie=firstCookie(two,'__Host-lawyeon_session');
  const endpoint='/api/messages?channel='+channel;
  const get=(route,Cookie)=>fetch(base+route,{headers:{Cookie}});
  const post=(route,Cookie,data)=>fetch(base+route,{method:'POST',headers:{Cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await get(endpoint,twoCookie)).status,404);
  const root=await (await post(endpoint,oneCookie,{body:'one',author:'relo'})).json();
  assert.ok(root.id);
  const replies=endpoint+'&parent='+root.id;
  assert.equal((await post(replies,oneCookie,{body:'two',author:'staff'})).status,201);
  const data=await (await get(replies,oneCookie)).json();
  assert.equal(data.root.author_name,'Relo');
  assert.equal(data.messages[0].author_name,'One');
  assert.equal('actor_id' in data.root,false);
  const audit=(await db.query('select actor_id from lawyeon_messenger.messages where id=$1',[root.id])).rows[0];
  assert.equal(audit.actor_id,'10000000-0000-4000-8000-000000000001');
  await db.query("update lawyeon_messenger.staff set enabled=false where google_subject=$1",[oneId]);
  assert.equal((await get(endpoint,oneCookie)).status,403);
});