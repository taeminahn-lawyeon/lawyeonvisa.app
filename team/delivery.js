(() => {
  'use strict';
  const channelForm = document.getElementById('channel-form'), replyForm = document.getElementById('reply-form');
  const dateFormat = new Intl.DateTimeFormat('ko-KR', {dateStyle:'medium',timeStyle:'short'});
  const seen = new Set(), displayed = new Set(), buttons = new Map();
  let app, inboxButton, session, cursor, cursorId, prefs, loading, cycle=0, dueCount=0;
  const el = (tag, text='', cls='') => {const node=document.createElement(tag);node.textContent=text;node.className=cls;return node;};
  function btn(text, click, cls='secondary') {
    const node=el('button',text,cls);node.type='button';node.addEventListener('click',click);return node;
  }
  function field(title,control) {
    const node=el('label','','field');node.append(el('span',title,'field-label'),control);return node;
  }
  function localTime(value) {
    const d=new Date(value);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }
  function timePicker(value) {
    const input=el('input');input.type='datetime-local';input.required=true;input.value=localTime(value);return input;
  }
  function errorText(e) {
    return e.status===409?'이미 변경된 항목입니다. 목록을 다시 열어 주세요.':e.message;
  }
  const ctx = (form=channelForm) => app?.getContext(form);
  const post = data => app.api('delivery',data);
  const get = args => app.api(app.path('delivery',args));
  function updateButtons() {
    if (!app) return;
    const context=ctx();
    if ((context?.session||null)!==session) {reset();session=context?.session||null;}
    inboxButton.hidden=!context?.enabled;
    inboxButton.textContent='예약·알림'+(dueCount?' ('+dueCount+')':'');
    for (const [form,button] of buttons) {
      const c=ctx(form); button.hidden=!c?.enabled || !c.channel || (form===replyForm && !c.parent);
      button.disabled=!c?.canPost;
    }
  }
  function remember(key) {
    if(seen.has(key)) return false;
    seen.add(key);if(seen.size>1500)seen.delete(seen.values().next().value);return true;
  }
  function announce(item,reminder) {
    const identity=reminder?'r:'+item.id+':'+item.revision:'m:'+item.id;
    if(!remember(identity))return;
    if(!reminder && document.hasFocus() && !document.hidden && ctx()?.channel===item.channel_id &&
      (!item.parent_id || ctx(replyForm)?.parent===item.parent_id))return;
    const label=reminder?'설정한 리마인더 시간이 되었습니다.':'팀 메신저에 새 메시지가 있습니다.';
    if(window.MessengerPush?.subscribed())return;
    if(prefs?.desktop && window.Notification?.permission==='granted'){
      try {
        const marker=session, notice=new Notification('로연 팀 메신저',{body:label,tag:'lawyeon-'+identity});
        displayed.add(notice);notice.onclose=()=>displayed.delete(notice);
        notice.onclick=()=>{notice.close();if(session!==marker || ctx()?.session!==marker)return;
          window.focus();if(reminder)void dashboard();else app.openMessage(item.channel_id,item.id,item.parent_id);};
        return;
      } catch { /* Browsers without foreground notification support still show the in-app alert. */ }
    }
    app.notify(label);
  }
  async function poll() {
    updateButtons();
    if(loading || !ctx()?.enabled || !session)return;
    loading=true;const current=cycle;
    try {
      let more;
      do{
        const data=await get({view:'feed',since:cursor,cursor_id:cursorId});
        if(current!==cycle||session!==ctx()?.session)return;
        prefs=data.prefs;cursor=data.cursor;cursorId=data.cursorId;more=data.more;
        const quiet=prefs.dnd_until && new Date(prefs.dnd_until)>new Date(prefs.now);
        if(!quiet){dueCount=data.reminders.length;data.reminders.forEach(m=>announce(m,true));data.messages.forEach(m=>announce(m,false));}
        updateButtons();
      }while(more && current===cycle);
    }catch(e){if(current===cycle)app.authError(e);}finally{if(current===cycle)loading=false;}
  }
  function reset() {
    cycle++;session=null;cursor=cursorId=prefs=null;loading=false;dueCount=0;seen.clear();
    displayed.forEach(n=>n.close());displayed.clear();
  }
  function plan(kind,form,channel,message) {
    const c=ctx(form); if(!c?.enabled || !channel || (kind==='schedule'&&!c.canPost))return;
    const scheduled=kind==='schedule', snapshot={body:scheduled?form.elements.body.value:'',files:scheduled?(c.files||[]):[],
      channel,parent:message,session:c.session};
    if(scheduled && !snapshot.body.trim() && !snapshot.files.length){app.notify('먼저 메시지나 첨부파일을 입력해 주세요.');return;}
    const modal=app.beginDialog(scheduled?'메시지 예약':'나중에 알림');
    const when=timePicker(Date.now()+3600000);
    const note=el('textarea');note.maxLength=12000;note.rows=3;note.value=scheduled?snapshot.body:'';
    modal.body.append(field(scheduled?'예약할 메시지':'알림 메모',note),field('날짜와 시간 · 기기 시간대',when));
    if(snapshot.files.length)modal.body.append(el('p',snapshot.files.map(f=>f.name).join(', '),'field-note'));
    const error=el('p','','dialog-error');error.setAttribute('role','alert');
    const submit=btn(scheduled?'예약하기':'알림 설정',async()=>{
      const due=new Date(when.value);
      if(!Number.isFinite(due.getTime())||due.getTime()<=Date.now()){error.textContent='현재보다 늦은 시간을 선택해 주세요.';return;}
      if(!note.value.trim()&&!snapshot.files.length&&!(kind==='reminder'&&message)){error.textContent='내용을 입력해 주세요.';return;}
      if(ctx(form)?.session!==snapshot.session || !modal.current())return;
      const fingerprint=JSON.stringify([note.value,due.getTime()]);
      if(lastAttempt!==fingerprint){reqKey=crypto.randomUUID();lastAttempt=fingerprint;}
      submit.disabled=true;error.textContent='';
      try {
        const files=snapshot.files.length?await Promise.all(snapshot.files.map(f=>app.encodeFile(f))):undefined;
        if(!modal.current()||ctx(form)?.session!==snapshot.session)return;
        await post({action:'plan',kind,channel,message,body:note.value,due_at:due.toISOString(),attachments:files,request_id:reqKey});
        if(ctx(form)?.session!==snapshot.session)return;
        if(scheduled)app.onScheduled?.(form,snapshot);
        if(modal.current()){app.closeDialog();app.notify(scheduled?'메시지를 예약했습니다.':'나중에 알림을 설정했습니다.');}
      }catch(e){if(modal.current()&&!app.authError(e))error.textContent=errorText(e);}
      finally{submit.disabled=false;}
    },'primary');
    let lastAttempt,reqKey;
    modal.body.append(error,submit);
    if(scheduled){
      submit.disabled=true;
      get({view:'settings',channel}).then(data=>{
        if(!modal.current())return;submit.disabled=!data.scheduled;
        if(!data.scheduled)error.textContent='현재 서버의 예약 발송 작업이 비활성 상태입니다.';
      }).catch(e=>{if(modal.current()&&!app.authError(e))error.textContent=e.message;});
    }
    when.focus();
  }
  function remind(channel,message) { plan('reminder',channelForm,channel,message); }
  function edit(item) {
    const reminder=item.kind==='reminder', modal=app.beginDialog(reminder?'리마인더 시간 변경':'예약 메시지 수정');
    const when=timePicker(Math.max(new Date(item.due_at).getTime(),Date.now()+3600000));
    const note=el('textarea');note.rows=3;note.maxLength=12000;note.value=item.body;
    const error=el('p','','dialog-error');error.setAttribute('role','alert');
    const submit=btn('변경 저장',async()=>{
      const due=new Date(when.value);
      if(!Number.isFinite(due.getTime())||due.getTime()<=Date.now()){error.textContent='현재보다 늦은 시간을 선택해 주세요.';return;}
      submit.disabled=true;
      try{await post({action:'reschedule',id:item.id,revision:item.revision,due_at:due.toISOString(),body:note.value});
        if(modal.current())await dashboard();}
      catch(e){if(modal.current()&&!app.authError(e))error.textContent=errorText(e);}finally{submit.disabled=false;}
    },'primary');
    modal.body.append(field('내용',note),field('날짜와 시간 · 기기 시간대',when),error,submit);
  }
  async function dashboard() {
    if(!ctx()?.enabled)return;
    const modal=app.beginDialog('예약·알림');
    const actions=el('div','','composer-controls');
    if(ctx()?.channel)actions.append(btn('리마인더 만들기',()=>remind(ctx().channel,null)));
    actions.append(btn('알림 설정',()=>void preferences()));
    const list=el('div','','picker-list'),status=el('p','','search-status');status.setAttribute('role','status');
    modal.body.append(actions,status,list);
    let offset=0;
    async function load() {
      more.disabled=true;
      try {
        const data=await get({view:'items',offset});if(!modal.current())return;
        for(const item of data.items){
          const row=el('div','','field'),schedule=item.kind==='schedule';
          const state=item.state==='unavailable'?' · 발송 불가':'';
          row.append(el('strong',(schedule?'예약 발송':'리마인더')+' · '+dateFormat.format(new Date(item.due_at))+state,'result-meta'),
            el('span',item.body||item.files.join(', ')||'메시지 알림','result-body'));
          const bar=el('div','','composer-controls');
          if(!schedule&&item.message_id)bar.append(btn('메시지 열기',()=>{app.closeDialog();app.openMessage(item.channel_id,item.message_id,item.target_parent);}));
          bar.append(btn(schedule?'수정':'다시 알림',()=>edit(item)));
          const remove=btn(schedule?'예약 취소':'완료',async()=>{
            remove.disabled=true;
            try{await post({action:'cancel',id:item.id,revision:item.revision});
              if(modal.current()){row.remove();if(!list.children.length)status.textContent='예약한 메시지와 리마인더가 없습니다.';void poll();}}
            catch(e){if(modal.current()&&!app.authError(e))status.textContent=errorText(e);}finally{remove.disabled=false;}
          });
          bar.append(remove);row.append(bar);list.append(row);
        }
        offset=data.next;more.hidden=offset==null;
        status.textContent=list.children.length?'':'예약한 메시지와 리마인더가 없습니다.';
      }catch(e){if(modal.current()&&!app.authError(e))status.textContent=errorText(e);}finally{more.disabled=false;}
    }
    const more=btn('더 보기',()=>void load());more.hidden=true;
    modal.body.append(more);await load();
  }
  async function preferences() {
    const channel=ctx()?.channel,modal=app.beginDialog('알림 설정');
    const status=el('p','','search-status');status.setAttribute('role','status');modal.body.append(status);
    try{
      const s=await get({view:'settings',channel});if(!modal.current())return;
      async function change(data){try{await post({action:'settings',...data});
        if(modal.current()){status.textContent='알림 설정을 저장했습니다.';void poll();}}
        catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}}
      if(channel){
        const mode=el('select');
        for(const [key,title] of [['default','기본 · DM, 멘션, 참여 중인 스레드'],['all','모든 새 메시지'],['mentions','내 멘션만'],['mute','이 대화 음소거']]){
          const opt=el('option',title);opt.value=key;mode.append(opt);
        }
        mode.value=s.mode;mode.onchange=()=>void change({mode:mode.value,channel});
        modal.body.append(field('현재 대화 알림',mode));
      }
      const until=timePicker(s.dnd_until && new Date(s.dnd_until)>new Date()?s.dnd_until:Date.now()+3600000);
      const dnd=el('div','','composer-controls');
      dnd.append(btn('이 시각까지 방해금지',()=>{
        const d=new Date(until.value);if(!Number.isFinite(d.getTime())||d<=new Date()){status.textContent='종료할 미래 시간을 선택해 주세요.';return;}
        void change({mode:'dnd',until:d.toISOString()});
      }),btn('방해금지 해제',()=>void change({mode:'dnd',until:null})));
      modal.body.append(field('방해금지 종료 · 기기 시간대',until),dnd);
      const enabled=s.desktop && window.Notification?.permission==='granted';
      const desktop=btn(enabled?'브라우저 알림 끄기':'브라우저 알림 켜기',async()=>{
        if(!('Notification' in window)){status.textContent='이 브라우저는 데스크톱 알림을 지원하지 않습니다.';return;}
        if(!enabled){
          try{if(await Notification.requestPermission()!=='granted'){status.textContent='브라우저에서 알림 권한을 허용해야 합니다.';return;}}
          catch{status.textContent='이 브라우저에서 알림 권한을 요청할 수 없습니다.';return;}
        }
        if(!modal.current())return;
        await change({mode:'desktop',desktop:!enabled});
        if(modal.current())await preferences();
      });
      modal.body.append(desktop,el('p','이 설정은 메신저 탭의 알림을 조절합니다. 예약 메시지는 탭을 닫아도 서버에서 발송합니다.','field-note'));
      if(window.MessengerPush?.enabled?.())modal.body.append(el('p','탭을 닫은 뒤에도 알림을 받으려면 알림함에서 기기 알림 설정을 여세요.','field-note'));
    }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}
  }
  function init(options) {
    app=options;inboxButton=btn('예약·알림',()=>void dashboard(),'inbox-link');inboxButton.hidden=true;
    document.querySelector('.inbox-links').append(inboxButton);
    for(const form of [channelForm,replyForm]){
      const button=btn('예약',()=>{const c=ctx(form);plan('schedule',form,c?.channel,c?.parent||null);});
      button.setAttribute('aria-label','메시지 예약 발송');button.title='메시지 예약 발송';button.hidden=true;
      form.querySelector('.send-button').before(button);buttons.set(form,button);
    }
    const observer=new MutationObserver(()=>{updateButtons();if(session&&!cursor)void poll();});
    observer.observe(document.getElementById('workspace'),{attributes:true,attributeFilter:['hidden']});
    observer.observe(document.getElementById('channel-title'),{childList:true});
    for(const form of [channelForm,replyForm])observer.observe(form,{attributes:true,attributeFilter:['hidden']});
    window.addEventListener('focus',()=>void poll());window.addEventListener('online',()=>void poll());
    window.addEventListener('pagehide',reset);setInterval(()=>void poll(),12000);updateButtons();
  }
  window.MessengerDelivery={init,reset,refresh:updateButtons,enabled:()=>Boolean(ctx()?.enabled),remind,dashboard,preferences};
})();
