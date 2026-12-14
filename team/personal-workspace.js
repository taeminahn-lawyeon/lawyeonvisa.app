(() => {
  'use strict';
  const empty=()=>({sections:[],rooms:[],following:[]});
  const date=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  const seen=new Map();
  let app,session=null,profile=empty(),snapshot=0,book=null;
  function el(tag,cls,text) {
    const n=document.createElement(tag); if (cls) n.className=cls;
    if (text!==undefined) n.textContent=text; return n;
  }
  function button(text,click,cls='secondary') {
    const n=el('button',cls,text); n.type='button'; n.addEventListener('click',click); return n;
  }
  function labelled(text,element) {
    const n=el('label','field'); n.append(el('span','field-label',text),element); return n;
  }
  function textInput(value,max,type='text') {
    const n=el('input'); n.type=type; n.value=value; n.maxLength=max; n.required=true; return n;
  }
  function endpoint(view,params={}) {return app.path('personal-workspace',{view,...params});}
  function mutate(payload) {return app.api('personal-workspace',payload);}
  const channelById=id=>app.getChannels().find(c=>c.id===id);
  function configure(enabled,marker) {
    const next=enabled ? marker || null : null;
    if (next===session) return;
    session=next; snapshot++; profile=empty(); seen.clear(); clearBookmarks();
    if (session) void refresh().catch(()=>{});
  }
  async function refresh() {
    const version=++snapshot, marker=session;
    if (!marker) return;
    const result=await app.api(endpoint('personal'));
    if (marker===session && version===snapshot) profile=result;
  }
  function dialog(title) {
    const marker=session, modal=app.beginDialog(title);
    const error=el('p','dialog-error'); error.setAttribute('role','alert'); modal.body.append(error);
    return {body:modal.body,error,valid:()=>!!marker && marker===session && modal.current()};
  }
  function fail(ctx,e) {
    if (ctx.valid() && !app.authError(e)) ctx.error.textContent=e.status===409 ?
      '다른 곳에서 내용이 바뀌었습니다. 최신 내용을 다시 열어 확인해 주세요.' : e.message;
  }
  function submitForm(ctx,label,save,danger=false) {
    const form=el('form','message-change-form'), actions=el('div','dialog-actions');
    const submit=el('button',danger?'message-delete-confirm':'primary',label); submit.type='submit';
    actions.append(button('취소',()=>app.closeDialog()),submit); form.append(actions); ctx.body.prepend(form);
    form.addEventListener('submit',async event=>{
      event.preventDefault(); if (!ctx.valid() || submit.disabled) return;
      submit.disabled=true; ctx.error.textContent='';
      try {await save();} catch(e) {fail(ctx,e);} finally {submit.disabled=false;}
    });
    return form;
  }
  function sectionDialog(section,remove=false) {
    const ctx=dialog(remove?'개인 섹션 삭제':section?'개인 섹션 이름 변경':'개인 섹션 만들기');
    const name=textInput(section?.name || '',72), id=section?.id || crypto.randomUUID();
    const form=submitForm(ctx,remove?'삭제':'저장',async()=>{
      const action=remove?'section-delete':section?'section-rename':'section-create';
      await mutate({action,id,name:name.value,expectedName:section?.name});
      if (ctx.valid()) void show();
    },remove);
    if (remove) form.prepend(el('p','','‘'+section.name+'’ 섹션을 삭제합니다. 이 섹션에 넣은 대화는 계속 열 수 있습니다.'));
    else {form.prepend(labelled('섹션 이름',name));name.focus();}
  }
  async function show() {
    if (!session) return;
    const ctx=dialog('내 업무공간');
    try {
      await refresh(); if (!ctx.valid()) return;
      const tools=el('div','message-action-footer');
      tools.append(button('새 섹션',()=>sectionDialog(null)),button('팔로우한 스레드',()=>void followed()));
      ctx.body.prepend(tools);
      function group(name,preference,section) {
        const group=el('section','field'),header=el('div','message-action-footer');
        header.append(el('h3','field-label',name));
        if (section) header.append(button('이름 변경',()=>sectionDialog(section)),button('삭제',()=>sectionDialog(section,true)));
        const rooms=profile.rooms.filter(preference).map(r=>channelById(r.channel_id)).filter(Boolean);
        rooms.sort((a,b)=>a.name.localeCompare(b.name,'ko'));
        const list=el('div','picker-list');
        for (const c of rooms) list.append(button((c.kind==='direct'?'':'# ')+c.name,()=>{
          app.closeDialog(); app.openKey(c.id,null);
        },'picker-item'));
        if (!rooms.length) list.append(el('p','search-status','추가한 대화가 없습니다.'));
        group.append(header,list); ctx.body.append(group);
      }
      group('즐겨찾기',r=>r.starred);
      for (const section of profile.sections) group(section.name,r=>r.section_id===section.id,section);
    } catch(e) {fail(ctx,e);}
  }
  async function room(channel) {
    if (!session || !channel) return;
    const ctx=dialog('내 업무공간에 정리');
    try {
      await refresh(); if (!ctx.valid()) return;
      const pref=profile.rooms.find(row=>row.channel_id===channel.id);
      const favorite=el('input');favorite.type='checkbox';favorite.checked=!!pref?.starred;
      const favoriteLabel=el('label','member-choice');favoriteLabel.append(favorite,el('span','','즐겨찾기'));
      const choose=el('select'),none=el('option','','선택 안 함');none.value='';choose.append(none);
      for (const s of profile.sections) {const o=el('option','',s.name);o.value=s.id;choose.append(o);}
      choose.value=pref?.section_id || '';
      const form=submitForm(ctx,'저장',async()=>{
        await mutate({action:'room-preference',channel:channel.id,starred:favorite.checked,section:choose.value||null});
        await refresh();if (ctx.valid()) {app.closeDialog();app.notify('내 업무공간에 저장했습니다.');}
      });
      form.prepend(el('strong','',channel.name),favoriteLabel,labelled('개인 섹션',choose));
    } catch(e) {fail(ctx,e);}
  }
  const follows=root=>profile.following.some(row=>row.root_id===root);
  function followLabel(row) {return follows(row.parent_id || row.id)?'스레드 팔로우 해제':'스레드 팔로우';}
  async function toggleFollow(row,channel) {
    if (!session || !channel) return;
    const marker=session, root=row.parent_id || row.id, desired=!follows(root);
    try {
      await mutate({action:'follow',channel:channel.id,root,active:desired});
      if (session!==marker) return;
      await refresh();
      if (session===marker) app.notify(desired?'스레드를 팔로우했습니다.':'스레드 팔로우를 해제했습니다.');
    } catch(e) {if (session===marker && !app.authError(e)) app.notify(e.message);}
  }
  async function markRead(channel,root,through) {
    if (!session || !root || !through || !follows(root)) return;
    const stamp=Date.parse(through);
    if (!Number.isFinite(stamp) || (seen.get(root) || 0)>=stamp) return;
    const marker=session;seen.set(root,stamp);
    try {await mutate({action:'seen',channel,root,through});}
    catch {if (marker===session && seen.get(root)===stamp) seen.delete(root);}
  }
  async function followed() {
    if (!session) return;
    const ctx=dialog('팔로우한 스레드'),holder=el('div','picker-list');
    const status=el('p','search-status');status.setAttribute('role','status');
    const more=button('더 보기',()=>void load(),'history-button');more.hidden=true;ctx.body.append(holder,status,more);
    let offset=0, loading=false;
    async function load() {
      if (loading || offset===null) return;more.disabled=loading=true;
      try {
        const data=await app.api(endpoint('threads',{offset}));if (!ctx.valid()) return;
        for (const row of data.threads) {
          const c=channelById(row.channel_id); if (!c) continue;
          const item=button('',()=>{
            void markRead(c.id,row.root_id,row.last_activity);app.closeDialog();app.openKey(c.id,row.root_id);
          },'picker-item');
          item.append(el('strong','',c.name+' · '+(row.author_name || '팀원')),el('span','search-status',date.format(new Date(row.last_activity))),
            el('span','draft-preview',window.MessengerRichText.plainText(row.body)||'첨부파일'),el('span','search-status','답글 '+row.replies+'개'));
          if (row.unread) {
            const dot=el('span','unread-dot');
            dot.setAttribute('role','img');dot.setAttribute('aria-label','안 읽은 답글 있음');
            item.querySelector('strong').append(' ',dot);
          }
          holder.append(item);
        }
        offset=data.next;more.hidden=offset===null;status.textContent=holder.childElementCount?'':'팔로우한 스레드가 없습니다.';
      } catch(e) {fail(ctx,e);more.hidden=false;more.textContent='다시 시도';}
      finally {more.disabled=loading=false;}
    }
    await load();
  }
  function clearBookmarks() {if (book) book.container.replaceChildren();book=null;}
  function validLink(value) {
    try {const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}
    catch {return null;}
  }
  function bookmarkDialog(b,entry,remove=false) {
    if (b!==book || b.session!==session || b.channel.can_post===false) return;
    const ctx=dialog(remove?'북마크 삭제':entry?'북마크 수정':'북마크 추가');
    const id=entry?.id || crypto.randomUUID(), title=textInput(entry?.title||'',100),url=textInput(entry?.url||'',2048,'url');
    const form=submitForm(ctx,remove?'삭제':'저장',async()=>{
      if (b!==book || !ctx.valid()) return;
      if (!remove && !validLink(url.value)) {ctx.error.textContent='http 또는 https 주소를 입력해 주세요.';return;}
      await mutate({action:remove?'bookmark-delete':'bookmark-save',channel:b.channel.id,id,version:entry?.version||0,title:title.value,url:url.value});
      if (ctx.valid()) {app.closeDialog();bookmarksPanel(b.container,b.channel,true);}
    },remove);
    if (remove) form.prepend(el('p','','‘'+entry.title+'’ 북마크를 이 대화에서 삭제합니다.'));
    else {form.prepend(labelled('이름',title),labelled('링크 주소',url));title.focus();}
  }
  function bookmarksPanel(container,channel,force=false) {
    if (!container || !channel || !session) {clearBookmarks();return;}
    if (!force && book?.channel.id===channel.id && book.container===container && book.channel.can_post===channel.can_post) return;
    clearBookmarks();
    const b={container,channel,session};book=b;
    const add=button('북마크 추가',()=>bookmarkDialog(b,null));
    const holder=el('div','picker-list'),status=el('p','search-status','북마크 불러오는 중…');status.setAttribute('role','status');
    const more=button('더 보기',()=>void load(offset===null),'history-button');more.hidden=true;
    if (channel.can_post!==false) container.append(add);
    container.append(holder,status,more);let offset=0,loading=false,loaded=[],lastCheck=0;
    function draw(rows) {
      const fragment=document.createDocumentFragment();
      for (const row of rows) {
        const href=validLink(row.url);if (!href) continue;
        const item=el('div','draft-list-row'),link=el('a','picker-item',row.title);
        link.href=href;link.target='_blank';link.rel='noopener noreferrer';link.referrerPolicy='no-referrer';
        item.append(link);
        if (channel.can_post!==false) {
          const edit=button('수정',()=>bookmarkDialog(b,row)),remove=button('삭제',()=>bookmarkDialog(b,row,true));
          edit.setAttribute('aria-label',row.title+' 북마크 수정');remove.setAttribute('aria-label',row.title+' 북마크 삭제');
          item.append(edit,remove);
        }
        fragment.append(item);
      }
      holder.replaceChildren(fragment);
    }
    async function load(refreshing=false) {
      if (loading || (!refreshing && offset===null)) return;loading=more.disabled=true;
      try {
        let cursor=refreshing?0:offset;
        const rows=refreshing?[]:loaded.slice();
        do {
          const data=await app.api(endpoint('bookmarks',{channel:channel.id,offset:cursor}));
          if (book!==b || session!==b.session) return;
          rows.push(...data.bookmarks);cursor=data.next;
        } while (refreshing && cursor!==null && rows.length<loaded.length);
        if (JSON.stringify(rows)!==JSON.stringify(loaded)) draw(rows);
        loaded=rows;offset=cursor;more.hidden=offset===null;more.textContent='더 보기';
        status.textContent=holder.childElementCount?'':'이 대화에 저장한 북마크가 없습니다.';
      } catch(e) {
        if (book===b && !app.authError(e)) {
          if (e.status===403 || e.status===404) {loaded=[];holder.replaceChildren();offset=0;}
          status.textContent=e.message;more.hidden=false;more.textContent='다시 시도';
        }
      } finally {loading=more.disabled=false;}
    }
    b.refresh=()=>{if (Date.now()-lastCheck>4000) {lastCheck=Date.now();void load(true);}};
    void load();
  }
  window.PersonalWorkspace={init:h=>{app=h;},configure,enabled:()=>!!session,show,room,followed,followLabel,toggleFollow,markRead,bookmarksPanel,refreshBookmarks:()=>book?.refresh(),clearBookmarks};
})();
