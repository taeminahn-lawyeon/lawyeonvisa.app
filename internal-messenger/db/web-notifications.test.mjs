import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hkdfSync, webcrypto, randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {dispatchWebPush,pushRequest,pushPublicKey} from '../edge/push-notifications.mjs';
const {subtle}=webcrypto, b=x=>Buffer.from(x),un64=x=>Buffer.from(x,'base64url');

test('closed-browser push uses a one-time worker ticket, a verified VAPID signature and an encrypted generic payload',async()=>{
  const receiver=await subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const rawPoint=b(await subtle.exportKey('raw',receiver.publicKey)), auth=randomBytes(16),wrapSeed=randomBytes(32).toString('hex');
  const ticket='a'.repeat(64), calls=[];
  let used=false,record,outcome;
  const pool={async query(sql,args){
    if(sql.includes('start_push_dispatch')){const ok=args[0]===ticket&&!used;used||=ok;return {rows:[{ok}]};}
    if(sql.includes('push_key_material')){if(!record&&args[0])record={public_key:args[0],wrapped_private:args[1]};return {rows:record?[record]:[]};}
    if(sql.includes('push_wrapping_seed'))return {rows:[{seed:wrapSeed}]};
    if(sql.includes('take_push_jobs'))return {rows:[{event_id:'event',device_id:'device',lease:'lease',
      endpoint:'https://fcm.googleapis.com/fcm/send/fixture',p256dh:rawPoint.toString('base64url'),auth:auth.toString('base64url')}]};
    if(sql.includes('finish_push_job')){outcome=args[3];return {rows:[]};}
    throw Error('Unexpected query');
  }};
  const pub=await pushPublicKey(pool);
  assert.equal(pub,await pushPublicKey(pool));assert.equal(un64(pub).length,65);
  await assert.rejects(dispatchWebPush(pool,'b'.repeat(64),()=>{throw Error('No network expected');}),e=>e.status===403);
  await dispatchWebPush(pool,ticket,async(url,opts)=>{
    calls.push(url);assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
    const token=opts.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
    assert.equal(token[2],pub);
    const [head,claims,sig]=token[1].split('.');
    assert.equal(JSON.parse(un64(claims)).aud,new URL(url).origin);
    const verify=await subtle.importKey('raw',un64(pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    assert.ok(await subtle.verify({name:'ECDSA',hash:'SHA-256'},verify,un64(sig),b(head+'.'+claims)));
    const body=b(opts.body),salt=body.subarray(0,16);
    assert.equal(body.readUInt32BE(16),4096);assert.equal(body[20],65);
    const ephemeral=body.subarray(21,86),peer=await subtle.importKey('raw',ephemeral,{name:'ECDH',namedCurve:'P-256'},false,[]);
    const shared=await subtle.deriveBits({name:'ECDH',public:peer},receiver.privateKey,256);
    const ikm=hkdfSync('sha256',shared,auth,Buffer.concat([b('WebPush: info\0'),rawPoint,ephemeral]),32);
    const cek=hkdfSync('sha256',ikm,salt,b('Content-Encoding: aes128gcm\0'),16);
    const nonce=hkdfSync('sha256',ikm,salt,b('Content-Encoding: nonce\0'),12);
    const aes=await subtle.importKey('raw',cek,'AES-GCM',false,['decrypt']);
    const plain=b(await subtle.decrypt({name:'AES-GCM',iv:nonce},aes,body.subarray(86)));
    assert.equal(plain.at(-1),2);assert.deepEqual(JSON.parse(plain.subarray(0,-1)),{type:'notification'});
    return new Response(null,{status:201});
  });
  assert.equal(outcome,'ok');assert.equal(calls.length,1);
  await assert.rejects(dispatchWebPush(pool,ticket),e=>e.status===403);
});

test('subscription lookup requires a recognized HTTPS provider and canonicalizes its URL',async()=>{
  let endpoint;
  const client={async query(sql,args){endpoint=args[1];return {rows:[{subscribed:false}]};}};
  const lookup=value=>pushRequest(client,{}, {method:'POST',url:new URL('https://example.invalid/'),
    payload:{action:'status',endpoint:value}});
  for(const url of ['https://example.invalid/sub','https://localhost/path','https://fcm.googleapis.com.example.invalid/sub',
    'https://user:password@fcm.googleapis.com/sub','https://fcm.googleapis.com:8443/sub','https://fcm.googleapis.com/sub#ignored']){
    await assert.rejects(lookup(url),e=>e.status===400);
  }
  await lookup('https://FCM.GOOGLEAPIS.COM:443/fcm/send/%61');assert.equal(endpoint,'https://fcm.googleapis.com/fcm/send/a');
});

test('device worker never displays payload details or follows a URL from the payload',async()=>{
  const source=await readFile(new URL('../../team/notification-worker.js',import.meta.url),'utf8');
  const handlers={},shown=[],opened=[],origin='https://messenger.example.invalid';
  const self={location:{origin},registration:{showNotification:(...args)=>{shown.push(args);}},
    clients:{matchAll:async()=>[{url:origin+'/other/'}],openWindow:async url=>{opened.push(url);}},
    addEventListener:(name,fn)=>{handlers[name]=fn;}};
  runInNewContext(source,{self,URL});
  assert.deepEqual(Object.keys(handlers).sort(),['notificationclick','push']);
  let done;
  handlers.push({data:{json:()=>({type:'notification',body:'private fixture',url:'https://example.invalid/untrusted'})},waitUntil:x=>{done=x;}});
  await done;
  assert.equal(shown.length,1);
  const manifest=JSON.parse(await readFile(new URL('../../team/manifest.webmanifest',import.meta.url),'utf8'));
  assert.equal(manifest.name,'로연 ERP');
  assert.equal(manifest.short_name,manifest.name);
  assert.equal(shown[0][0],manifest.name);
  assert.ok(!JSON.stringify(shown[0]).includes('private fixture'));assert.ok(!JSON.stringify(shown[0]).includes('example.invalid'));
  handlers.notificationclick({notification:{close(){},data:{url:'https://example.invalid/untrusted'}},waitUntil:x=>{done=x;}});
  await done;assert.deepEqual(opened,[origin+'/team/?notifications=1']);
});

test('restore and explicit sign-out cannot read or unsubscribe another application service worker',async()=>{
  const source=await readFile(new URL('../../team/push-notifications.js',import.meta.url),'utf8');
  const origin='https://messenger.example.invalid',fakeNode=()=>({addEventListener(){},append(){},setAttribute(){}});
  let queried=0,apiCalls=0;
  const other={scope:origin+'/',active:{scriptURL:origin+'/main-worker.js'},pushManager:{getSubscription:async()=>{queried++;}}};
  const navigator={serviceWorker:{getRegistration:async()=>other,addEventListener(){}}};
  const window={PushManager:{},Notification:{},addEventListener(){}};
  runInNewContext(source,{window,URL,navigator,location:new URL(origin+'/team/'),isSecureContext:true,setInterval(){},
    MutationObserver:class{observe(){}},document:{hidden:true,createElement:fakeNode,querySelector:fakeNode,getElementById:fakeNode}});
  window.MessengerPush.init({getContext:()=>({session:'test-scope',enabled:true}),api:async()=>{apiCalls++;}});
  await window.MessengerPush.signOut();assert.equal(queried,0);assert.equal(apiCalls,0);
});
