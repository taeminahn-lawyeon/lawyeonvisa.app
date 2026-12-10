import http from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createEmailAuth } from './email-auth.mjs';

const COOKIE = '__Host-lawyeon_session';
const NONCE = '__Host-lawyeon_nonce';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (status) => Object.assign(new Error('Request rejected'), { status });
const headers = {
  'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY', 'Referrer-Policy':'no-referrer',
  'Cross-Origin-Opener-Policy':'same-origin-allow-popups',
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data:;"
};
const cookie = (name,value,seconds) => name+'='+value+'; Path=/; Max-Age='+seconds+'; Secure; HttpOnly; SameSite=Lax';
function cookies(request) {
  return Object.fromEntries(String(request.headers.cookie??'').split(';').map(s=>s.trim().split(/=(.*)/s,2)).filter(x=>x.length===2));
}
function signature(key, encoded) { return createHmac('sha256',key).update(encoded).digest(); }
export function seal(key,value) {
  const serialized=Buffer.from(JSON.stringify(value)).toString('base64url');
  return serialized+'.'+signature(key,serialized).toString('base64url');
}
export function openCookie(key,value,type,now=Date.now()) {
  if(typeof value!=='string'||value.length>2048) return null;
  const parts=value.split('.');
  if(parts.length!==2||!parts.every(x=>/^[A-Za-z0-9_-]+$/.test(x))) return null;
  const [encoded,digest]=parts;
  const actual=Buffer.from(digest,'base64url'), expected=signature(key,encoded);
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected)) return null;
  try {
    const record=JSON.parse(Buffer.from(encoded,'base64url').toString());
    return record?.type===type&&Number.isFinite(record.exp)&&record.exp>now ? record : null;
  } catch { return null; }
}
export function isWorkspaceIdentity(claims, nonce) {
  return !!claims && typeof nonce==='string' && nonce.length>20 &&
    claims.hd==='lawyeon.com' && claims.email_verified===true &&
    typeof claims.email==='string' && /^[^@\s]+@lawyeon\.com$/i.test(claims.email) &&
    typeof claims.sub==='string' && /^[0-9]{1,255}$/.test(claims.sub) && claims.nonce===nonce;
}
async function body(request) {
  if(!/^application\/json(?:;|$)/i.test(request.headers['content-type']??'')) throw bad(415);
  let size=0; const chunks=[];
  for await (const data of request) {
    size+=data.length;
    if(size>64*1024) throw bad(413);
    chunks.push(data);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString());}
  catch {throw bad(400);}
}
function json(response,status,value,extra={}) {
  response.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8',...extra});
  response.end(JSON.stringify(value));
}
function requireUuid(value) { if(!uuid.test(value??'')) throw bad(400); return value; }

export function createApp({pool,google,origin,key,clientId,staffAuth,index,appScript,style}) {
  if(!origin?.startsWith('https://') || new URL(origin).origin!==origin || !(key?.length>=32) || (!staffAuth && !clientId)) {
    throw new Error('HTTPS origin, authentication and 32-byte session key required');
  }
  async function db(identity,fn) {
    const client=await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role lawyeon_messenger_runtime');
      await client.query("set local statement_timeout='4s'");
      await client.query("select set_config('lawyeon_messenger.google_subject',$1,true)",[identity.sub]);
      const staff=(await client.query("select display_name,can_post_as_relo from lawyeon_messenger.staff where email=$1",[identity.email])).rows[0];
      if(!staff) throw bad(403);
      const result=await fn(client,staff);
      await client.query('commit');
      return result;
    } catch(error) {
      await client.query('rollback').catch(()=>{});
      throw error;
    } finally {client.release();}
  }
  const assets=new Map([['/',['text/html',index]],['/app.js',['application/javascript',appScript]],['/app.css',['text/css',style]]]);
  return http.createServer(async (req,res)=>{
    try {
      const u=new URL(req.url,origin);
      const method=req.method;
      if(u.origin!==origin) throw bad(400);
      if(method==='GET' && assets.has(u.pathname)) {
        const [mime,bytes]=assets.get(u.pathname);
        res.writeHead(200,{...headers,'Content-Type':mime+'; charset=utf-8'});
        return res.end(bytes);
      }
      if(method==='POST'&&req.headers.origin!==origin) throw bad(403);
      const jar=cookies(req);
      if(staffAuth && method==='POST'&&u.pathname==='/api/sign-in/request') {
        const data=await body(req);
        const email=typeof data?.email==='string'?data.email.trim().toLowerCase():'';
        await staffAuth.request(email);
        const challenge=seal(key,{type:'email-challenge',email,exp:Date.now()+300000});
        return json(res,200,{ok:true},{'Set-Cookie':cookie(NONCE,challenge,300)});
      }
      if(staffAuth && method==='POST'&&u.pathname==='/api/sign-in/verify') {
        const challenge=openCookie(key,jar[NONCE],'email-challenge');
        if(!challenge) throw bad(401);
        const data=await body(req);
        const confirmed=await staffAuth.verify(challenge.email,data?.code);
        const identity={type:'session',sub:confirmed.sub,email:confirmed.email};
        await db(identity,()=>null);
        const lifetime=Math.max(0,Math.min(3600,Math.floor(confirmed.exp-Date.now()/1000)));
        if(lifetime<=0) throw bad(401);
        return json(res,200,{ok:true},{'Set-Cookie':[cookie(NONCE,'',0),cookie(COOKIE,seal(key,{...identity,exp:Date.now()+lifetime*1000}),lifetime)]});
      }
      if(!staffAuth && method==='GET'&&u.pathname==='/api/sign-in') {
        const nonce=randomBytes(32).toString('base64url');
        return json(res,200,{clientId,nonce},{'Set-Cookie':cookie(NONCE,seal(key,{type:'nonce',nonce,exp:Date.now()+300000}),300)});
      }
      if(!staffAuth && method==='POST'&&u.pathname==='/api/sign-in') {
        const nonce=openCookie(key,jar[NONCE],'nonce');
        const data=await body(req);
        if(!nonce||typeof data?.credential!=='string'||data.credential.length>10000) throw bad(401);
        let claims;
        try {claims=(await google.verifyIdToken({idToken:data.credential,audience:clientId})).getPayload();}
        catch {throw bad(401);}
        if(!isWorkspaceIdentity(claims,nonce.nonce)) throw bad(403);
        const identity={type:'session',sub:claims.sub,email:claims.email.toLowerCase()};
        await db(identity,()=>null);
        const lifetime=Math.max(0,Math.min(28800,Math.floor(claims.exp-Date.now()/1000)));
        if(lifetime<=0) throw bad(401);
        return json(res,200,{ok:true},{'Set-Cookie':[cookie(NONCE,'',0),cookie(COOKIE,seal(key,{...identity,exp:Date.now()+lifetime*1000}),lifetime)]});
      }
      if(method==='POST'&&u.pathname==='/api/sign-out') {
        return json(res,200,{ok:true},{'Set-Cookie':[cookie(COOKIE,'',0),cookie(NONCE,'',0)]});
      }
      if(!u.pathname.startsWith('/api/')) throw bad(404);
      const identity=openCookie(key,jar[COOKIE],'session');
      if(!identity) throw bad(401);
      if(method==='GET'&&u.pathname==='/api/channels') {
        const result=await db(identity,async(client,staff)=>({
          staff:{name:staff.display_name,canPostAsRelo:staff.can_post_as_relo,sessionMarker:signature(key,'workspace-session:'+jar[COOKIE]).subarray(0,16).toString('base64url')},
          channels:(await client.query('select id,kind,name from lawyeon_messenger.channels order by kind,name,id')).rows
        }));
        return json(res,200,result);
      }
      if(u.pathname==='/api/messages'&&['GET','POST'].includes(method)) {
        const channel=requireUuid(u.searchParams.get('channel'));
        const value=u.searchParams.get('parent');
        const parent=value===null?null:requireUuid(value);
        const payload=method==='POST'?await body(req):null;
        if(method==='POST' && (typeof payload?.body!=='string'||!payload.body.trim()||payload.body.length>12000||!['staff','relo'].includes(payload.author))) throw bad(400);
        const result=await db(identity,async(client)=>{
          if(!(await client.query('select id from lawyeon_messenger.channels where id=$1',[channel])).rows.length) throw bad(404);
          let root=null;
          if(parent) {
            root=(await client.query(`select id,created_at,body,display_author,lawyeon_messenger.visible_author(channel_id,id) as author_name
              from lawyeon_messenger.messages where id=$1 and channel_id=$2 and parent_id is null`,[parent,channel])).rows[0];
            if(!root) throw bad(404);
          }
          if(method==='POST') {
            const {rows}=await client.query('insert into lawyeon_messenger.messages(channel_id,parent_id,actor_id,display_author,body) values ($1,$2,lawyeon_messenger.actor(),$3,$4) returning id',[channel,parent,payload.author,payload.body.trim()]);
            return {id:rows[0].id};
          }
          const rowset=await client.query(`select m.id,m.created_at,m.body,m.display_author, 
            lawyeon_messenger.visible_author(m.channel_id,m.id) as author_name,
            (select count(*)::int from lawyeon_messenger.messages r where r.channel_id=m.channel_id and r.parent_id=m.id) as replies
            from lawyeon_messenger.messages m where m.channel_id=$1 and m.parent_id is not distinct from $2::uuid
            order by m.created_at desc,m.id desc limit 100`,[channel,parent]);
          return {messages:rowset.rows.reverse(),root};
        });
        return json(res,method==='POST'?201:200,result);
      }
      throw bad(404);
    } catch(error) {
      const status=error.status??(error.code==='42501'?403:500);
      return json(res,status,{error:({400:'입력값을 확인해 주세요.',401:req.url?.startsWith('/api/sign-in/verify')?'인증번호를 확인하거나 새로 받아 주세요.':'로그인이 필요합니다.',429:'요청이 많습니다. 잠시 후 다시 시도해 주세요.',403:'접근 권한이 없습니다.',404:'이 대화에 접근할 수 없습니다.',413:'내용이 너무 깁니다.',415:'지원하지 않는 요청 형식입니다.'})[status]??'서버에서 요청을 처리하지 못했습니다.'});
    }
  });
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const origin=process.env.MESSENGER_ORIGIN;
  const key=Buffer.from(process.env.MESSENGER_SESSION_SECRET??'','base64url');
  const connectionString=process.env.MESSENGER_DATABASE_URL;
  if(!connectionString) throw new Error('Restricted messenger database role is required');
  const pool=new pg.Pool({connectionString,max:8,connectionTimeoutMillis:4000});
  const read=(name)=>readFile(new URL(name,import.meta.url));
  const [index,appScript,style]=await Promise.all(['index.html','app.js','app.css'].map(read));
  const staffAuth=createEmailAuth({
    projectUrl:process.env.MESSENGER_SUPABASE_URL,
    publishableKey:process.env.MESSENGER_SUPABASE_PUBLISHABLE_KEY,
    async isApproved(email) {
      const client=await pool.connect();
      try {
        await client.query('begin');
        await client.query('set local role lawyeon_messenger_runtime');
        await client.query("set local statement_timeout='4s'");
        const {rows}=await client.query('select lawyeon_messenger.email_admitted($1) as allowed',[email]);
        await client.query('commit');
        return rows[0]?.allowed===true;
      } catch(error) {
        await client.query('rollback').catch(()=>{});
        throw error;
      } finally { client.release(); }
    }
  });
  const server=createApp({pool,staffAuth,origin,key,index,appScript,style});
  server.requestTimeout=12000;
  server.listen(Number(process.env.PORT??8080),'0.0.0.0');
  process.once('SIGTERM',()=>server.close(()=>pool.end()));
}
