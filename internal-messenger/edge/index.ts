import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.1.3';
import pg from 'npm:pg@8.16.3';
import { Buffer } from 'node:buffer';
import { createHandler } from './core.mjs';
import { createPrivateStorage } from './private-storage.mjs';

const origin='https://www.lawyeon-immigration.com';
const clientId=Deno.env.get('LAWHO_MESSENGER_GOOGLE_ID')??'';
const key=Buffer.from(Deno.env.get('LAWHO_MESSENGER_SESSION_KEY')??'', 'base64url');
const dsn=Deno.env.get('LAWHO_MESSENGER_DB_URL');
const routes=new Set(['sign-in','sign-out','messages','channels','navigation','staff','channel-info','search','read','reaction','inbox','file','message-action','message-list','conversation-files','drafts','channel-work','delivery','sharing','channel-lifecycle','work-items','workflows','governance','personal-workspace','team-directory','push-notifications','push-worker']);
const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'authorization, content-type, x-messenger-challenge','Access-Control-Expose-Headers':'x-messenger-challenge, x-messenger-session','Vary':'Origin','Cache-Control':'no-store'};
const googleKeys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const google={async verifyIdToken({idToken,audience}:{idToken:string,audience:string}){
  const {payload}=await jwtVerify(idToken,googleKeys,{issuer:['https://accounts.google.com','accounts.google.com'],audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub','nonce','email','email_verified'],maxTokenAge:'1h'});
  return {getPayload:()=>payload};
}};
routes.add('storage-usage');
routes.add('attachment-worker');
const storage=createPrivateStorage({url:Deno.env.get('SUPABASE_URL'),key:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')});
const handler=dsn && clientId && key.length>=32 ? createHandler({pool:new pg.Pool({connectionString:dsn,max:2,connectionTimeoutMillis:4000,idleTimeoutMillis:10000}),google,origin,key,clientId,storage,index:'',appScript:'',style:''}) : null;
const signed=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const decode=(s:string)=>s.length<2048 && signed.test(s)?s:'';
const resp=(status:number,error:string)=>Response.json({error},{status,headers:cors});
Deno.serve(async(request:Request)=>{
    const url=new URL(request.url);
  const match=url.pathname.match(/^\/(?:(?:functions\/v1\/)?lawyeon-messenger\/)?([^/]+)$/);
  const route=match?.[1]??'';
  // Scheduled delivery uses a short-lived, single-use database ticket.
  const worker = route==='push-worker' || route==='attachment-worker';
  if (worker ? request.method!=='POST' || request.headers.has('origin') : request.headers.get('origin')!==origin) return new Response(null,{status:403});
  if(!routes.has(route))return resp(404,'요청 경로가 올바르지 않습니다.');
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(!['GET','POST'].includes(request.method))return resp(405,'지원하지 않는 요청입니다.');
  if(!handler)return resp(503,'로연 ERP의 운영 설정을 확인하고 있습니다.');
  const session=decode((request.headers.get('authorization')??'').match(/^Bearer (.+)$/i)?.[1]??'');
  const nonce=decode(request.headers.get('x-messenger-challenge')??'');
  const req={method:request.method,url:'/api/'+route+url.search,headers:{origin,'content-type':request.headers.get('content-type')??'',cookie:`__Host-lawyeon_session=${session}; __Host-lawyeon_nonce=${nonce}`},async *[Symbol.asyncIterator](){if(request.body)for await(const part of request.body)yield part;}};
  let status=500;
  let data:BodyInit='{"error":"서버 오류"}';
  let output=new Headers({...cors,'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'});
  await handler(req,{writeHead(code:number,h:Record<string,string|string[]>){
    status=code;
    if (typeof h['Content-Disposition'] === 'string' && h['Content-Type'] === 'application/octet-stream') {
      output.set('Content-Disposition', h['Content-Disposition']);
      output.set('Content-Type', 'application/octet-stream');
    }
    for(const value of [h['Set-Cookie']??[]].flat()){
       const pair=value.split(';',1)[0];const pos=pair.indexOf('=');
       const name=pair.slice(0,pos), token=decode(pair.slice(pos+1));
       if(token && name==='__Host-lawyeon_session')output.set('x-messenger-session',token);
       if(token && name==='__Host-lawyeon_nonce')output.set('x-messenger-challenge',token);
    }
  },end(body:BodyInit){data=body;}});
  return new Response(data,{status,headers:output});
});
