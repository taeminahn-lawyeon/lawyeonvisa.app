import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { createApp, isGoogleIdentity, openCookie, seal } from './server.mjs';
const origin='https://messenger.example.test', clientId='isolated-test-client', key=Buffer.alloc(32,7);
const valid={hd:'lawyeon.com',email_verified:true,email:'one@lawyeon.com',sub:'123',nonce:'12345678901234567890123456789'};
test('Google sign-in requires verified email, matching nonce and account subject',()=>{
  assert.equal(isGoogleIdentity(valid,valid.nonce),true);
  assert.equal(isGoogleIdentity({...valid,hd:undefined,email:'approved@gmail.com'},valid.nonce),true);
  for(const extra of [{sub:'bad'},{email_verified:false},{email:'not-an-address'},{nonce:'other'}])
    assert.equal(isGoogleIdentity({...valid,...extra},valid.nonce),false);
  assert.equal(isGoogleIdentity({...valid,nonce:undefined},undefined),false);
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
  for(const name of ['001-isolated-messenger.sql','002-visible-author.sql'])await db.exec(await fs.readFile(new URL('./db/'+name,import.meta.url),'utf8'));
  await db.exec(`
  insert into lawyeon_messenger.staff(id,google_subject,email,display_name,enabled,can_post_as_relo) values
   ('10000000-0000-4000-8000-000000000001','123','one@lawyeon.com','One',true,true),
   ('10000000-0000-4000-8000-000000000002','456','two@gmail.com','Two',true,false);
  insert into lawyeon_messenger.channels(id,kind,name) values
   ('20000000-0000-4000-8000-000000000001','case','Alpha');
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
  values('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');
  `);
  const channel='20000000-0000-4000-8000-000000000001';
  let verifiedClaims;
  // The Google library interface is stubbed; browser login against Google is a separate release gate.
  const google={async verifyIdToken(options){assert.equal(options.audience,clientId);if(options.idToken!=='valid-signed-by-test-provider')throw Error('Rejected token');return {getPayload:()=>verifiedClaims};}};
  let tail=Promise.resolve();
  const pool={async connect(){let release;const prev=tail;tail=new Promise(r=>{release=r});await prev;return {query:(...args)=>db.query(...args),release};}};
  const server=createApp({pool,google,origin,key,clientId,index:'Sign-in shell',appScript:'',style:''});
  t.after(async()=>{server.close();await db.close()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const firstCookie=(r,name)=>r.headers.getSetCookie().find(c=>c.startsWith(name+'=')).split(';')[0];
  async function signIn(claims,{host=origin,credential='valid-signed-by-test-provider'}={}) {
    const pre=await fetch(base+'/api/sign-in');
    const data=await pre.json();
    verifiedClaims={...valid,...claims,nonce:data.nonce,exp:Math.floor(Date.now()/1000)+3600};
    return fetch(base+'/api/sign-in',{method:'POST',headers:{Origin:host,'Content-Type':'application/json',Cookie:firstCookie(pre,'__Host-lawyeon_nonce')},body:JSON.stringify({credential})});
  }
  assert.equal((await fetch(base+'/api/channels')).status,401);
  assert.equal((await signIn({}, {host:'https://elsewhere.test'})).status,403);
  assert.equal((await signIn({hd:undefined,email:'unlisted@gmail.com'})).status,403);
  assert.equal((await signIn({sub:'999'})).status,403);
  assert.equal((await signIn({}, {credential:'invalid'})).status,401);
  const one=await signIn({}),two=await signIn({sub:'456',email:'two@gmail.com',hd:undefined});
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
  await db.exec("update lawyeon_messenger.staff set enabled=false where google_subject='123';");
  assert.equal((await get(endpoint,oneCookie)).status,403);
});