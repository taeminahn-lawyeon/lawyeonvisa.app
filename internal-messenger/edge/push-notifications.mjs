import {Buffer} from 'node:buffer';
import {webcrypto} from 'node:crypto';
const subtle=webcrypto.subtle, schema='lawyeon_messenger';
const text = s => Buffer.from(s,'utf8');
const b64 = b => Buffer.from(b).toString('base64url');
const decode = s => Buffer.from(s,'base64url');
const join = (...parts) => Buffer.concat(parts.map(p=>Buffer.from(p)));
const random = size => webcrypto.getRandomValues(new Uint8Array(size));
const id=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bad=(status=400)=>Object.assign(new Error('Invalid notification request'),{status});
function providerEndpoint(value) {
  if(typeof value!=='string'||value.length>2048 || /[\u0000-\u0020\\#]/.test(value))return null;
  let url;try{url=new URL(value);}catch{return null;}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash||url.pathname.length<2)return null;
  const h=url.hostname;
  if(h!=='fcm.googleapis.com' && h!=='updates.push.services.mozilla.com' &&
    h!=='web.push.apple.com' && !h.endsWith('.push.apple.com') && !h.endsWith('.notify.windows.com'))return null;
  return url.href.replace(/%([a-fA-F0-9]{2})/g,(match,hex)=>{
    const ch=String.fromCharCode(parseInt(hex,16));return /[A-Za-z0-9._~-]/.test(ch)?ch:match.toUpperCase();
  });
}
async function derive(input,salt,info,len) {
  const material=await subtle.importKey('raw',input,'HKDF',false,['deriveBits']);
  const bits=await subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},material,len*8);
  return Buffer.from(bits);
}
async function wrappingKey(pool) {
  const {rows}=await pool.query(`select ${schema}.push_wrapping_seed() as seed`);
  if(!/^[0-9a-f]{64}$/.test(rows[0]?.seed))throw Error('Notification key unavailable');
  const raw=await derive(Buffer.from(rows[0].seed,'hex'),text('lawyeon-messenger'),text('vapid-private-v1'),32);
  return subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
}
async function keyRecord(pool) {
  const sql=`select public_key,wrapped_private from ${schema}.push_key_material($1,$2)`;
  const existing=(await pool.query(sql,[null,null])).rows[0];
  if(existing)return existing;
  const pair=await subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const pub=b64(await subtle.exportKey('raw',pair.publicKey));
  const raw=text(JSON.stringify(await subtle.exportKey('jwk',pair.privateKey)));
  const iv=random(12);
  const encrypted=await subtle.encrypt({name:'AES-GCM',iv,additionalData:text(pub)},await wrappingKey(pool),raw);
  return (await pool.query(sql,[pub,b64(join(iv,encrypted))])).rows[0];
}
export async function pushPublicKey(pool) {
  return (await keyRecord(pool)).public_key;
}
async function signingKey(record,pool) {
  const wrapped=decode(record.wrapped_private);
  const raw=await subtle.decrypt({name:'AES-GCM',iv:wrapped.subarray(0,12),additionalData:text(record.public_key)},
    await wrappingKey(pool),wrapped.subarray(12));
  return subtle.importKey('jwk',JSON.parse(Buffer.from(raw).toString('utf8')),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
}
function previewText(value,limit) {
  if(typeof value!=='string') return '';
  const line=value.replace(/[\p{Bidi_Control}\u200B\uFEFF]/gu,'').replace(/[\p{Cc}\s]+/gu,' ').trim();
  return Array.from(line).slice(0,limit).join('');
}
function notificationPayload(job) {
  // Only the leased, preference-filtered fields may enter a provider payload.
  const sender=previewText(job.preview_sender,80),body=previewText(job.preview_body,140);
  if(!sender||!body)return {type:'notification'};
  return {type:'notification',preview:{sender,body}};
}
// RFC 8291 ECDH, auth-secret HKDF, and RFC 8188 single final aes128gcm record.
async function envelope(point,auth,payload) {
  const subscriber=decode(point);
  const receiver=await subtle.importKey('raw',subscriber,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const pair=await subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const ephemeral=await subtle.exportKey('raw',pair.publicKey);
  const shared=await subtle.deriveBits({name:'ECDH',public:receiver},pair.privateKey,256);
  const ikm=await derive(shared,decode(auth),join(text('WebPush: info\0'),subscriber,ephemeral),32);
  const salt=random(16);
  const contentKey=await derive(ikm,salt,text('Content-Encoding: aes128gcm\0'),16);
  const nonce=await derive(ikm,salt,text('Content-Encoding: nonce\0'),12);
  const aes=await subtle.importKey('raw',contentKey,'AES-GCM',false,['encrypt']);
  const ciphertext=await subtle.encrypt({name:'AES-GCM',iv:nonce},aes,join(text(JSON.stringify(payload)),[2]));
  return join(salt,[0,0,16,0,65],ephemeral,ciphertext);
}
async function sendWebPush(job,key,pub,send) {
  const endpoint=providerEndpoint(job.endpoint);
  if(!endpoint)return 'gone';
  const audience=new URL(endpoint).origin;
  const header=b64(text('{"typ":"JWT","alg":"ES256"}'));
  const claims=b64(text(JSON.stringify({aud:audience,exp:Math.floor(Date.now()/1000)+21600,sub:'https://www.lawyeon-immigration.com/'})));
  const input=header+'.'+claims;
  const signature=b64(await subtle.sign({name:'ECDSA',hash:'SHA-256'},key,text(input)));
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5500);
  try {
    const res=await send(endpoint,{method:'POST',body:await envelope(job.p256dh,job.auth,notificationPayload(job)),redirect:'error',
      credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,
      headers:{Authorization:'vapid t='+input+'.'+signature+', k='+pub,TTL:'300',Urgency:'normal',
        'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream'}});
    await res.body?.cancel().catch(()=>{});
    return res.status===404||res.status===410?'gone':res.ok?'ok':'retry';
  }finally{clearTimeout(timer);}
}
export async function dispatchWebPush(pool,ticket,send=fetch) {
  if(typeof ticket!=='string'||!/^[0-9a-f]{64}$/.test(ticket))throw bad(403);
  const accepted=await pool.query(`select ${schema}.start_push_dispatch($1) as ok`,[ticket]);
  if(!accepted.rows[0]?.ok)throw bad(403);
  const {rows}=await pool.query(`select * from ${schema}.take_push_jobs()`);
  if(!rows.length)return {ok:true};
  const record=await keyRecord(pool), key=await signingKey(record,pool);
  for(let start=0;start<rows.length;start+=8){
    await Promise.all(rows.slice(start,start+8).map(async job=>{
      let outcome='retry';
      try{outcome=await sendWebPush(job,key,record.public_key,send);}catch{/* No endpoint, key, or payload is logged. */}
      await pool.query(`select ${schema}.finish_push_job($1,$2,$3,$4)`,[job.event_id,job.device_id,job.lease,outcome]);
    }));
  }
  return {ok:true};
}
export async function pushRequest(client,staff,{method,url,payload}) {
  if(method==='GET') {
    const view=url.searchParams.get('view')||'inbox';
    if(view==='config'){
      const {rows}=await client.query(`select ${schema}.push_worker_ready() as ready`);
      // The HTTP adapter fills the public key after releasing this authenticated transaction.
      return {ready:rows[0].ready,publicKey:null};
    }
    if(view!=='inbox'&&view!=='count')throw bad();
    await client.query(`select ${schema}.refresh_own_reminders()`);
    const unread=(await client.query(`select count(*)::int as count from ${schema}.notification_inbox where read_at is null`)).rows[0].count;
    if(view==='count')return {unread};
    const before=url.searchParams.get('before'),beforeId=url.searchParams.get('id');
    if((before||beforeId)&&(!id.test(beforeId)||!before||!Number.isFinite(Date.parse(before))))throw bad();
    const configurable=staff.notification_preferences===true;
    const previewColumns=configurable ? `
      case when n.reminder_id is null and coalesce(p.show_preview,true)
        then ${schema}.visible_author(n.channel_id,n.message_id) end as sender,
      case when n.reminder_id is not null then coalesce(nullif(q.body,''),nullif(m.body,''),'메시지')
        when not coalesce(p.show_preview,true) then '새 메시지가 있습니다.'
        when m.attachment_only then '첨부파일'
        else coalesce(nullif(m.body,''),'메시지') end as label`
      : "coalesce(nullif(q.body,''),nullif(m.body,''),'메시지') as label";
    const {rows}=await client.query(`select n.id,n.channel_id,n.message_id,m.parent_id,n.read_at,
      n.reminder_id is not null as reminder, ${previewColumns},
      to_char(n.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
      from ${schema}.notification_inbox n left join ${schema}.messages m on m.id=n.message_id and m.channel_id=n.channel_id
      left join ${schema}.delivery_queue q on q.id=n.reminder_id
      ${configurable ? `left join ${schema}.delivery_preferences p on p.staff_id=n.staff_id` : ''}
      where ($1::timestamptz is null or (n.created_at,n.id)<($1,$2::uuid))
      order by n.created_at desc,n.id desc limit 41`,[before||null,beforeId||null]);
    const more=rows.length>40;if(more)rows.pop();
    const items=rows.map(row=>({...row,label:previewText(row.label,240)||'메시지',
      ...(configurable ? {sender:previewText(row.sender,80)||null} : {})}));
    return {unread,items,next:more?{before:rows.at(-1).created_at,id:rows.at(-1).id}:null};
  }
  if(method!=='POST')throw bad(405);
  if(payload?.action==='read') {
    if(payload.id!==null&&!id.test(payload.id))throw bad();
    await client.query(`select ${schema}.read_notifications($1)`,[payload.id]);return {ok:true};
  }
  const op=payload?.action;
  const endpoint=providerEndpoint(payload?.endpoint);
  if(!['status','remove','register'].includes(op)||!endpoint)throw bad();
  if(op==='register') {
    if(typeof payload.p256dh!=='string'||!/^[a-zA-Z0-9_-]{87}$/.test(payload.p256dh)||
      typeof payload.auth!=='string'||!/^[a-zA-Z0-9_-]{22}$/.test(payload.auth)||decode(payload.p256dh)[0]!==4)throw bad();
    try{await subtle.importKey('raw',decode(payload.p256dh),{name:'ECDH',namedCurve:'P-256'},false,[]);}catch{throw bad();}
    if(!(await client.query(`select ${schema}.push_worker_ready() as ok`)).rows[0].ok)throw bad(503);
  }
  const {rows}=await client.query(`select ${schema}.push_device($1,$2,$3,$4) as subscribed`,
    [op,endpoint,payload.p256dh||null,payload.auth||null]);
  return rows[0];
}
