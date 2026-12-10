"use strict";
const byId=(id)=>document.getElementById(id);
let staff=null,channels=[],active=null,parent=null,selection=0,pending=false;
const list=byId('messages'),replies=byId('replies'),thread=byId('thread'),forms=[byId('channel-form'),byId('reply-form')];
const backend='https://gqistzsergddnpcvuzba.supabase.co/functions/v1/lawyeon-messenger/';
let authToken='',challenge='';
async function api(route,data) {
  const headers={};
  if(authToken)headers.Authorization='Bearer '+authToken;
  if(data!==undefined)headers['Content-Type']='application/json';
  if(route==='sign-in'&&data!==undefined&&challenge)headers['x-messenger-challenge']=challenge;
  const response=await fetch(backend+route,{cache:'no-store',credentials:'omit',headers,...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)})});
  if(response.ok && route==='sign-in' && data===undefined)challenge=response.headers.get('x-messenger-challenge')??'';
  if(response.ok && route==='sign-in' && data!==undefined){authToken=response.headers.get('x-messenger-session')??'';challenge='';}
  if(route==='sign-out'||response.status===401){authToken='';challenge='';}
  const payload=await response.json();
  if(!response.ok) throw Object.assign(new Error(payload.error),{status:response.status});
  return payload;
}
function showLogin(message='') {
  staff=null;channels=[];clearConversation();
  byId('channels').replaceChildren();byId('direct').replaceChildren();byId('staff').textContent='';
  document.querySelectorAll('.relo-option').forEach(n=>{n.hidden=true;});
  byId('workspace').hidden=true;byId('login').hidden=false;byId('login-error').textContent=message;
}
async function loginForm(message='') {
  showLogin(message);
  const root=byId('google-button');root.replaceChildren();
  try {
    const {clientId,nonce}=await api('sign-in');
    if(!window.google?.accounts?.id) throw new Error('Google 로그인 화면을 불러오지 못했습니다.');
    let skipAuto=Boolean(message);
    try {skipAuto ||= sessionStorage.getItem('lawyeon-signed-out')==='1';}catch{}
    let processing=false;
    google.accounts.id.initialize({client_id:clientId,nonce,use_fedcm_for_prompt:true,use_fedcm_for_button:true,auto_select:!skipAuto,callback:async({credential})=>{
      if(processing)return;
      processing=true;
      try{await api('sign-in',{credential});try{sessionStorage.removeItem('lawyeon-signed-out');}catch{} await loadWorkspace();}
      catch(error){await loginForm(error.message);}
    }});
    google.accounts.id.renderButton(root,{theme:'outline',size:'large',text:'signin_with'});
    if(!skipAuto) google.accounts.id.prompt();
  }catch(error){byId('login-error').textContent=error.message;}
}
function textNode(tag,text,className) {
  const node=document.createElement(tag);if(className)node.className=className;node.textContent=text;return node;
}
function labels() {
  byId('channels').replaceChildren();byId('direct').replaceChildren();
  for(const c of channels){
    const item=document.createElement('li'),button=textNode('button',(c.kind==='direct'?'':'#  ')+c.name);
    button.type='button';
    if(c.id===active?.id)button.setAttribute('aria-current','true');
    button.addEventListener('click',()=>select(c));
    item.append(button);byId(c.kind==='direct'?'direct':'channels').append(item);
  }
}
function url() {
  const current=new URL(location.href);
  if(active)current.searchParams.set('channel',active.id);else current.searchParams.delete('channel');
  if(parent)current.searchParams.set('thread',parent.id);else current.searchParams.delete('thread');
  history.replaceState(null,'',current);
}
function drawMessage(msg,{withReplies=false,root=false}={}) {
  const el=textNode('article','',root?'message root-message':'message');
  if(msg.display_author==='relo'){
    const avatar=textNode('span','R','relo-avatar');avatar.setAttribute('aria-hidden','true');el.append(avatar);
  }
  el.append(textNode('strong',msg.author_name??'팀원'));
  const time=textNode('time',new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(msg.created_at)));
  time.dateTime=msg.created_at; el.append(time,textNode('p',msg.body));
  if(withReplies){const open=textNode('button',msg.replies?'답글 '+msg.replies+'개':'스레드에 답글','reply-link');open.type='button';open.addEventListener('click',()=>openThread(msg));el.append(open);}
  return el;
}
function paint(holder, rows, options) {
  const before=holder.scrollHeight-holder.scrollTop-holder.clientHeight;
  const key=JSON.stringify([options.root?.id??'',...rows.map(m=>[m.id,m.replies,m.author_name,m.display_author])]);
  if(holder.dataset.signature===key)return;
  holder.dataset.signature=key;
  holder.replaceChildren(...(options.root?[drawMessage(options.root,{root:true})]:[]),...rows.map(row=>drawMessage(row,options)));
  if(!rows.length&&!options.root)holder.append(textNode('p','아직 메시지가 없습니다.','info'));
  if(before<60)holder.scrollTop=holder.scrollHeight;
}
const route=(channel,p)=>'messages?channel='+encodeURIComponent(channel)+(p?'&parent='+encodeURIComponent(p):'');
async function refresh({link=null}={}) {
  if(!staff||pending)return;
  pending=true;
  const current=selection;
  try{
    const roster=await api('channels');
    if(current!==selection)return;
    const previouslyActive=active;
    if(staff.sessionMarker!==roster.staff.sessionMarker){
      await loadWorkspace(roster);
      return;
    }
    applyRoster(roster);
    const authorized=channels.find(item=>item.id===previouslyActive?.id);
    if(!authorized){
      if(channels[0])select(channels[0]);
      else emptyWorkspace();
      return;
    }
    active=authorized;
    byId('channel-title').textContent=active.name;
    const c=active.id,p=parent;
    const data=await api(route(c));
    if(current!==selection)return;
    paint(list,data.messages,{withReplies:true});
    if(link&&!p){const root=data.messages.find(m=>m.id===link);if(root)queueMicrotask(()=>openThread(root));else {try{const linked=await api(route(c,link));if(linked.root&&current===selection)queueMicrotask(()=>openThread(linked.root));}catch{if(current===selection)list.prepend(textNode('p','이 스레드를 열 수 없습니다.','local-error'));}}}
    if(p){const data=await api(route(c,p.id));if(current===selection)paint(replies,data.messages,{root:p});}
  } catch(error) {
    if(current!==selection)return;
    if(error.status===401||error.status===403){await loginForm(error.message);return;}
    if(error.status===404){ clearConversation();await loadWorkspace();return; }
    list.prepend(textNode('p',error.message,'local-error'));
  } finally {
    pending=false;
    if(staff&&active&&current!==selection)void refresh();
  }
}
function resetList(){delete list.dataset.signature;delete replies.dataset.signature;list.replaceChildren();replies.replaceChildren();}
function clearConversation(){
  active=null;parent=null;selection++;
  thread.hidden=true;byId('channel-form').hidden=true;
  byId('channel-title').textContent='대화';byId('thread-link').textContent='링크 복사';
  resetList();
  for(const form of forms){form.reset();form.querySelector('[role="alert"]').textContent='';}
}
function emptyWorkspace(){
  clearConversation();labels();url();
  list.append(textNode('p','배정된 채널이 없습니다.','info'));
}
function applyRoster(data){
  const changed=JSON.stringify(channels)!==JSON.stringify(data.channels);
  staff=data.staff;channels=data.channels;
  byId('staff').textContent=staff.name;
  document.querySelectorAll('.relo-option').forEach(n=>{n.hidden=!staff.canPostAsRelo;});
  if(!staff.canPostAsRelo)for(const form of forms){form.elements.relo.checked=false;}
  if(changed)labels();
}
function select(channel,{link=null}={}) {
  active=channel;parent=null;selection++;thread.hidden=true;resetList();
  for(const form of forms){form.reset();form.querySelector('[role="alert"]').textContent='';}
  byId('channel-title').textContent=channel.name;byId('channel-form').hidden=false;
  labels();url();void refresh({link});
}
function openThread(message){
  if(!active)return;
  parent=message;selection++;thread.hidden=false;byId('reply-form').reset();url();void refresh();
}
async function loadWorkspace(initial=null) {
  const data=initial??await api('channels');
  clearConversation();
  applyRoster(data);
  byId('login').hidden=true;byId('workspace').hidden=false;
  const query=new URL(location.href).searchParams;
  const desired=channels.find(x=>x.id===query.get('channel'))??channels[0];
  if(desired)select(desired,{link:query.get('thread')});
  else emptyWorkspace();
}
for(const form of forms)form.addEventListener('submit',async(e)=>{
  e.preventDefault(); const c=active?.id; const p=form===forms[1]?parent?.id:null;
  if(!c||(form===forms[1]&&!p))return;
  const submittedUnder=selection;
  const errorEl=form.querySelector('[role="alert"]'),button=form.querySelector('button[type="submit"]');
  errorEl.textContent='';button.disabled=true;
  try{
    await api(route(c,p),{body:form.elements.body.value,author:form.elements.relo.checked?'relo':'staff'});
    if(selection===submittedUnder)form.reset();
    void refresh();
  }catch(error){if(selection===submittedUnder)errorEl.textContent=error.message;}
  finally{button.disabled=false;}
});
byId('thread-close').addEventListener('click',()=>{parent=null;selection++;thread.hidden=true;url();});
byId('thread-link').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(location.href);byId('thread-link').textContent='복사됨';setTimeout(()=>{byId('thread-link').textContent='링크 복사';},1500);}catch{byId('thread-link').textContent='주소창에서 복사';}});
byId('sign-out').addEventListener('click',async()=>{
  try{sessionStorage.setItem('lawyeon-signed-out','1');}catch{}
  window.google?.accounts?.id?.disableAutoSelect();await api('sign-out',{});window.google?.accounts?.id?.disableAutoSelect();await loginForm();});
setInterval(()=>{if(!document.hidden)void refresh();},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
loadWorkspace().catch(e=>loginForm(e.status===401?'':e.message));
