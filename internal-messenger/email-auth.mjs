// Messenger-only wrapper around Supabase Auth. No admin key or project setting changes.
const staffEmail=/^[^@\s]+@lawyeon[.]com$/i;
const userId=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reject=(status)=>Object.assign(new Error('Sign-in could not be completed'),{status});

export function createEmailAuth({projectUrl,publishableKey,isApproved,transport=globalThis.fetch}) {
  const base=new URL(projectUrl);
  if(base.protocol!=='https:' || !/^[a-z0-9-]+[.]supabase[.]co$/.test(base.hostname) ||
    base.port || base.username || base.password || base.pathname!=='/' || base.search || base.hash ||
    !publishableKey || typeof isApproved!=='function') throw new Error('Messenger email authentication is not configured');

  function normalize(value) {
    if(typeof value!=='string'||value.length>254||!staffEmail.test(value.trim())) throw reject(400);
    return value.trim().toLowerCase();
  }
  async function auth(path,body) {
    let response;
    try{
      response=await transport(new URL('/auth/v1/'+path,base),{
        method:'POST',redirect:'error',headers:{'Content-Type':'application/json',apikey:publishableKey},
        body:JSON.stringify(body),signal:AbortSignal.timeout(8000)
      });
    }catch{throw reject(503);}
    return response;
  }
  return {
    async request(emailInput){
      const email=normalize(emailInput);
      if(!await isApproved(email)) return null;
      const response=await auth('otp',{email,create_user:false});
      if(response.status===429) throw reject(429);
      if(response.status>=500) throw reject(503);
      // Rest of responses stay generic, including Supabase user missing/disabled.
      return null;
    },
    async verify(emailInput,code){
      const email=normalize(emailInput);
      if(typeof code!=='string'||!/^\d{6,10}$/.test(code)||!await isApproved(email)) throw reject(401);
      const response=await auth('verify',{email,token:code,type:'email'});
      if(!response.ok) throw reject(response.status===429?429:response.status>=500?503:401);
      const data=await response.json().catch(()=>null), user=data?.user;
      if(!user?.email_confirmed_at||user?.is_anonymous||user?.email?.toLowerCase()!==email||
        !userId.test(user?.id??'')) throw reject(401);
      const expiresAt=Number(data.expires_at??(Math.floor(Date.now()/1000)+Math.min(3600,Number(data.expires_in))));
      if(!Number.isFinite(expiresAt)||expiresAt<=Date.now()/1000) throw reject(401);
      return {email,sub:user.id,exp:expiresAt};
    }
  };
}
