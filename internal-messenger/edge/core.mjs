import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { workspaceRequest } from './workspace.mjs';
import { fileDisposition, messageRequestLimit, processAttachment } from './files.mjs';
import { pushPublicKey, dispatchWebPush } from './push-notifications.mjs';
import { workflowsRequestLimit } from './workflows.mjs';
import { channelWorkRequestLimit } from './channel-work.mjs';

const COOKIE = '__Host-lawyeon_session';
const NONCE = '__Host-lawyeon_nonce';
const SESSION_TYPES = ['session','device-session'];
const bad = (status) => Object.assign(new Error('Request rejected'), { status });
const headers = {
  'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY', 'Referrer-Policy':'strict-origin-when-cross-origin',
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
  if(actual.length!==expected.length||actual.toString('base64url')!==digest||!timingSafeEqual(actual,expected)) return null;
  try {
    const record=JSON.parse(Buffer.from(encoded,'base64url').toString());
    const matches=Array.isArray(type) ? type.includes(record?.type) : record?.type===type;
    return matches&&Number.isFinite(record?.exp)&&record.exp>now ? record : null;
  } catch { return null; }
}
export function isGoogleIdentity(claims, nonce) {
  return !!claims && typeof nonce==='string' && nonce.length>20 &&
    claims.email_verified===true &&
    typeof claims.email==='string' && claims.email.length<=254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(claims.email) &&
    typeof claims.sub==='string' && /^[0-9]{1,255}$/.test(claims.sub) && claims.nonce===nonce;
}
async function body(request, limit = 64 * 1024) {
  if(!/^application\/json(?:;|$)/i.test(request.headers['content-type']??'')) throw bad(415);
  let size=0; const chunks=[];
  for await (const data of request) {
    size+=data.length;
    if(size>limit) throw bad(413);
    chunks.push(data);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString());}
  catch {throw bad(400);}
}
function json(response,status,value,extra={}) {
  response.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8',...extra});
  response.end(JSON.stringify(value));
}

export function createHandler({pool,google,origin,key,clientId,index,appScript,style,storage}) {
  if(!origin?.startsWith('https://') || new URL(origin).origin!==origin || !(key?.length>=32) || !clientId) {
    throw new Error('HTTPS origin, OAuth client and 32-byte session key required');
  }
  async function db(identity,fn,{bind = false} = {}) {
    const client=await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role lawyeon_messenger_runtime');
      await client.query("set local statement_timeout='4s'");
      await client.query("select set_config('lawyeon_messenger.google_subject',$1,true)",[identity.sub]);
      await client.query("select set_config('lawyeon_messenger.google_email',$1,true)",[identity.email]);
      if (bind) await client.query('select lawyeon_messenger.bind_identity($1)', [identity.email]);
      const staff=(await client.query(`select id,display_name,can_manage_staff,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.storage_usage()'),'EXECUTE'),false) as private_storage,
        to_regclass('lawyeon_messenger.device_sessions') is not null as device_sessions,
        to_jsonb(staff)->>'device_session_epoch' as device_epoch,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.post_delegated_relo_reply(uuid,uuid,text,uuid,boolean,text[],bytea[])'), 'EXECUTE'), false) as relo_replies,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.post_delegated_relo_message(uuid,uuid,text,uuid,boolean,text[],bytea[])'), 'EXECUTE'), false) as relo_channel_posts,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.can_edit_relo(uuid)'), 'EXECUTE') and has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)'), 'EXECUTE'), false) as relo_message_edits,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.change_message(uuid,uuid,text,text,integer,boolean)'), 'EXECUTE'), false) as message_actions,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.purge_deleted_message(uuid,uuid,integer)'),'EXECUTE'),false) as deleted_messages,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.move_case_channel(uuid,text,text,uuid,bigint)'),'EXECUTE'),false) as case_order,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.save_draft(uuid,uuid,text,bigint)'), 'EXECUTE'), false) as private_drafts,
        coalesce(has_function_privilege(current_user,
          to_regprocedure('lawyeon_messenger.delete_channel_task(uuid,uuid,bigint)'), 'EXECUTE'), false) as channel_work,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.notification_settings(text,boolean)'),'EXECUTE'),false) as notification_preferences,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.delivery_settings(uuid,text,timestamptz,boolean)'),'EXECUTE'),false) as delivery,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.forward_message(uuid,uuid,uuid,text,uuid)'),'EXECUTE'),false) as sharing,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint)'),'EXECUTE'),false) as channel_lifecycle,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.mutate_work_entry(uuid,text,uuid,bigint,jsonb)'),'EXECUTE'),false) as work_items,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.workflow_action(uuid,jsonb)'),'EXECUTE'),false) as workflows,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.matter_governance(uuid)'),'EXECUTE'),false) as governance,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.get_personal_workspace()'),'EXECUTE'),false) as personal_workspace,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.search_attachment_text(text,bytea)'),'EXECUTE'),false) as advanced_search,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.open_case_channel(text,uuid[],text)'),'EXECUTE'),false) as channel_navigation,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.default_channel_members()'),'EXECUTE'),false) as team_enrollment,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.create_navigation_channel(text,uuid,uuid,bigint,uuid)'),'EXECUTE'),false) as editable_navigation,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.invite_channel_members(uuid,uuid[])'),'EXECUTE'),false) as channel_invites,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.team_directory_profiles()'),'EXECUTE'),false) as team_directory,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.team_profile_save(uuid,text,text,text,integer,boolean,integer)'),'EXECUTE'),false) as profile_admin_api,
        coalesce(has_function_privilege(current_user,to_regprocedure('lawyeon_messenger.read_notifications(uuid)'),'EXECUTE'),false) as push_notifications
        from lawyeon_messenger.staff where email=$1 and id=lawyeon_messenger.actor()`,[identity.email])).rows[0];
      if(!staff) throw bad(403);
      const result=await fn(client,staff);
      await client.query('commit');
      return result;
    } catch(error) {
      await client.query('rollback').catch(()=>{});
      throw error;
    } finally {client.release();}
  }
  function sessionKey(identity, token) {
    return identity.type==='device-session' ? 'device:'+identity.sid :
      'legacy:'+signature(key,'legacy-session-revocation:'+token.split('.',1)[0]).toString('base64url');
  }
  const assets=new Map([['/',['text/html',index]],['/app.js',['application/javascript',appScript]],['/app.css',['text/css',style]]]);
  return async (req,res)=>{
    try {
      const u=new URL(req.url,origin);
      const method=req.method;
      if(u.origin!==origin) throw bad(400);
      if(method==='GET' && assets.has(u.pathname)) {
        const [mime,bytes]=assets.get(u.pathname);
        res.writeHead(200,{...headers,'Content-Type':mime+'; charset=utf-8'});
        return res.end(bytes);
      }
      if (u.pathname==='/api/attachment-worker') {
        if (method!=='POST') throw bad(405);
        const payload=await body(req,1024);
        return json(res,200,await processAttachment(pool,storage,payload?.ticket));
      }
      if (u.pathname==='/api/push-worker') {
        if (method!=='POST') throw bad(405);
        const payload = await body(req,1024);
        return json(res,200,await dispatchWebPush(pool,payload?.ticket));
      }
      if(method==='POST'&&req.headers.origin!==origin) throw bad(403);
      const jar=cookies(req);
      if(method==='GET'&&u.pathname==='/api/sign-in') {
        const nonce=randomBytes(32).toString('base64url');
        return json(res,200,{clientId,nonce},{'Set-Cookie':cookie(NONCE,seal(key,{type:'nonce',nonce,exp:Date.now()+300000}),300)});
      }
      if(method==='POST'&&u.pathname==='/api/sign-in') {
        const nonce=openCookie(key,jar[NONCE],'nonce');
        const data=await body(req);
        if(!nonce||typeof data?.credential!=='string'||data.credential.length>10000) throw bad(401);
        let claims;
        try {claims=(await google.verifyIdToken({idToken:data.credential,audience:clientId})).getPayload();}
        catch {throw bad(401);}
        if(!isGoogleIdentity(claims,nonce.nonce)) throw bad(403);
        const verifiedAt=Date.now();
        if(!Number.isFinite(claims.exp)||claims.exp*1000<=verifiedAt) throw bad(401);
        const identity={type:'session',sub:claims.sub,email:claims.email.toLowerCase()};
        // Google is authoritative for Gmail or a Workspace email with a signed hosted-domain claim.
        // Other Google accounts can be admitted by a manager with a pre-bound Google subject.
        const authoritative = identity.email.endsWith('@gmail.com') || (typeof claims.hd === 'string' && claims.hd.length > 0);
        let session;
        try {
          session=await db(identity,async(client,staff)=>{
            // Keep older schemas on their original short session until the ledger is installed.
            if(!staff.device_sessions) return {...identity,exp:Math.min(verifiedAt+28800000,Math.floor(claims.exp*1000))};
            const sid=randomBytes(32).toString('base64url');
            await client.query('delete from lawyeon_messenger.device_sessions where staff_id=$1 and expires_at<=now()',[staff.id]);
            const {rows}=await client.query(`insert into lawyeon_messenger.device_sessions(session_key,staff_id)
              values($1,$2) returning expires_at`,['device:'+sid,staff.id]);
            return {...identity,type:'device-session',sid,epoch:staff.device_epoch,exp:rows[0].expires_at.getTime()};
          },{bind:authoritative});
        } catch (error) {
          if (!authoritative && error.status === 403) {
            return json(res,403,{error:'이 Google 계정은 관리자의 확인이 필요합니다. 관리자에게 본인의 Google 계정 식별자 ' + identity.sub + '를 알려주세요.'});
          }
          throw error;
        }
        const lifetime=Math.ceil((session.exp-Date.now())/1000);
        if(lifetime<=0) throw bad(401);
        return json(res,200,{ok:true},{'Set-Cookie':[cookie(NONCE,'',0),cookie(COOKIE,seal(key,session),lifetime)]});
      }
      if(method==='POST'&&u.pathname==='/api/sign-out') {
        const session=openCookie(key,jar[COOKIE],SESSION_TYPES);
        if(session) await db(session,async(client,staff)=>{
          if(!staff.device_sessions) return;
          const id=sessionKey(session,jar[COOKIE]);
          if(session.type==='device-session') {
            await client.query('delete from lawyeon_messenger.device_sessions where session_key=$1 and staff_id=$2',[id,staff.id]);
          } else {
            await client.query(`insert into lawyeon_messenger.device_sessions(session_key,staff_id,expires_at)
              values($1,$2,$3) on conflict do nothing`,[id,staff.id,new Date(session.exp)]);
          }
        });
        return json(res,200,{ok:true},{'Set-Cookie':[cookie(COOKIE,'',0),cookie(NONCE,'',0)]});
      }
      if(!u.pathname.startsWith('/api/')) throw bad(404);
      const identity=openCookie(key,jar[COOKIE],SESSION_TYPES);
      if(!identity) throw bad(401);
      const route = u.pathname.slice('/api/'.length);
      const limit = ['messages','delivery'].includes(route) ? messageRequestLimit :
        ['channel-work','work-items'].includes(route) ? channelWorkRequestLimit : 
        route === 'workflows' ? workflowsRequestLimit : undefined;
      const payload = method === 'POST' ? await body(req, limit) : null;
      const result = await db(identity,async(client,staff)=>{
        const device=identity.type==='device-session';
        if(staff.device_sessions) {
          if((identity.epoch??null)!==staff.device_epoch) throw bad(401);
          const {rowCount}=await client.query(`select 1 from lawyeon_messenger.device_sessions
            where session_key=$1 and staff_id=$2 and expires_at>now()`,[sessionKey(identity,jar[COOKIE]),staff.id]);
          if(Boolean(rowCount)!==device) throw bad(401);
        } else if(device) throw bad(401);
        if (route==='storage-usage') {
          if (!staff.can_manage_staff) throw bad(403);
          if (method!=='GET') throw bad(405);
          if (!staff.private_storage) throw bad(404);
          const usage=await client.query('select lawyeon_messenger.storage_usage() as stats');
          return usage.rows[0].stats;
        }
        return workspaceRequest(client,staff,{
          method,route,url:u,payload,
          sessionMarker:signature(key,'workspace-session:'+jar[COOKIE]).subarray(0,16).toString('base64url')
        });
      });
      if (route==='push-notifications' && method==='GET' && u.searchParams.get('view')==='config' && result.ready) {
        result.publicKey=await pushPublicKey(pool);
      }
      const created = method === 'POST' && ['channels','messages','staff'].includes(route);
      if (method === 'GET' && route === 'file') {
        // The session, channel membership, file RLS and live message were checked
        // together. Release the DB connection before waiting for private Storage.
        const bytes=result.bytes ?? await storage.readVerified(result.id,result.size,result.checksum);
        res.writeHead(200,{...headers,'Content-Type':'application/octet-stream','Content-Disposition':fileDisposition(result.name)});
        return res.end(bytes);
      }
      return json(res,created ? 201 : 200,result);
    } catch(error) {
      const dbErrors = {'42501':403,'22023':400,'23514':400,'23505':409,'23503':404,'P0002':404,'P0001':400};
      const status=error.status??dbErrors[error.code]??500;
      return json(res,status,{error:({400:'입력값을 확인해 주세요.',401:'로그인이 필요합니다.',403:'접근 권한이 없습니다.',404:'이 대화에 접근할 수 없습니다.',405:'지원하지 않는 요청입니다.',409:'이미 등록되었거나 기존 정보와 일치하지 않습니다.',410:'예약 기능이 종료되었습니다.',413:'내용이 너무 깁니다.',415:'지원하지 않는 요청 형식입니다.'})[status]??'서버에서 요청을 처리하지 못했습니다.'});
    }
  };
}
