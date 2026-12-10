"use strict";
const byId=(id)=>document.getElementById(id);
let staff=null,channels=[],active=null,parent=null,selection=0,pending=false;
const list=byId('messages'),replies=byId('replies'),thread=byId('thread'),forms=[byId('channel-form'),byId('reply-form')];
async function api(route,data) {
  const response=await fetch('/api/'+route,{cache:'no-store',credentials:'same-origin',...(data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
  const payload=await response.json();
  if(!response.ok) throw Object.assign(new Error(payload.error),{status:response.status});
  return payload;
}
function showLogin(message='') {
  staff=null;channels=[];active=null;parent=null;selection++;
  list.replaceChildren();replies.replaceChildren();byId('channels').replaceChildren();byId('direct').replaceChildren();
  byId('workspace').hidden=true;byId('login').hidden=false;byId('login-error').textContent=message;
}
async function loginForm(message='') {
  showLogin(message);
  const root=byId('google-button');root.replaceChildren();
  try {
    const {clientId,nonce}=await api('sign-in');
    if(!window.google?.accounts?.id) throw new Error('Google 로그인 화면을 불러오지 못했습니다.');
    google.accounts.id.initialize({client_id:clientId,nonce,hd:'lawyeon.com',auto_select:false,callback:async({credential})=>{
      try{await api('sign-in',{credential});await loadWorkspace();}
      catch(error){await loginForm(error.message);}
    }});
    google.accounts.id.renderButton(root,{theme:'outline',size:'large',text:'signin_with'});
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
  if(!staff||!active||pending)return;
  pending=true;
  const current=selection,c=active.id,p=parent;
  try{
    const data=await api(route(c));
    if(current!==selection)return;
    paint(list,data.messages,{withReplies:true});
    if(link&&!p){const root=data.messages.find(m=>m.id===link);if(root)queueMicrotask(()=>openThread(root));else {try{const linked=await api(route(c,link));if(linked.root&&current===selection)queueMicrotask(()=>openThread(linked.root));}catch{if(current===selection)list.prepend(textNode('p','이 스레드를 열 수 없습니다.','local-error'));}}}
    if(p){const data=await api(route(c,p.id));if(current===selection)paint(replies,data.messages,{root:p});}
  } catch(error) {
    if(current!==selection)return;
    if(error.status===401||error.status===403){await loginForm(error.message);return;}
    if(error.status===404){ active=null;parent=null;thread.hidden=true;resetList();await loadWorkspace();return; }
    list.prepend(textNode('p',error.message,'local-error'));
  } finally {
    pending=false;
    if(staff&&active&&current!==selection)void refresh();
  }
}
function resetList(){delete list.dataset.signature;delete replies.dataset.signature;list.replaceChildren();replies.replaceChildren();}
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
async function loadWorkspace() {
  const data=await api('channels');
  staff=data.staff;channels=data.channels;
  byId('staff').textContent=staff.name;byId('login').hidden=true;byId('workspace').hidden=false;
  document.querySelectorAll('.relo-option').forEach(n=>{n.hidden=!staff.canPostAsRelo;});
  const query=new URL(location.href).searchParams;
  const desired=channels.find(x=>x.id===query.get('channel'))??channels[0];
  if(desired)select(desired,{link:query.get('thread')});
  else {resetList();labels();byId('channel-title').textContent='대화';byId('channel-form').hidden=true;list.append(textNode('p','배정된 채널이 없습니다.','info'));}
}
for(const form of forms)form.addEventListener('submit',async(e)=>{
  e.preventDefault(); const c=active?.id; const p=form===forms[1]?parent?.id:null;
  if(!c||(form===forms[1]&&!p))return;
  const errorEl=form.querySelector('[role="alert"]'),button=form.querySelector('button[type="submit"]');
  errorEl.textContent='';button.disabled=true;
  try{
    await api(route(c,p),{body:form.elements.body.value,author:form.elements.relo.checked?'relo':'staff'});
    if(active?.id===c && (!p||parent?.id===p))form.reset();
    void refresh();
  }catch(error){errorEl.textContent=error.message;}
  finally{button.disabled=false;}
});
byId('thread-close').addEventListener('click',()=>{parent=null;selection++;thread.hidden=true;url();});
byId('thread-link').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(location.href);byId('thread-link').textContent='복사됨';setTimeout(()=>{byId('thread-link').textContent='링크 복사';},1500);}catch{byId('thread-link').textContent='주소창에서 복사';}});
byId('sign-out').addEventListener('click',async()=>{await api('sign-out',{});window.google?.accounts?.id?.disableAutoSelect();await loginForm();});
setInterval(()=>{if(!document.hidden)void refresh();},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
loadWorkspace().catch(e=>loginForm(e.status===401?'':e.message));
