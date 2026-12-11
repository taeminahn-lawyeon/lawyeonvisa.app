(() => {
  'use strict';
  const channelForm = document.getElementById('channel-form'), replyForm = document.getElementById('reply-form');
  const seen = new Set(), displayed = new Set();
  let app, session, cursor, cursorId, prefs, loading, cycle=0, privacyVersion=0, hiding=0;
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
  const ctx = (form=channelForm) => app?.getContext(form);
  const post = data => app.api('delivery',data);
  const get = args => app.api(app.path('delivery',args));
  function syncSession() {
    const current = ctx()?.session || null;
    if (current !== session) { reset(); session = current; }
  }
  function remember(key) {
    if(seen.has(key)) return false;
    seen.add(key);if(seen.size>1500)seen.delete(seen.values().next().value);return true;
  }
  const excerpt = (value, limit) => Array.from(String(value || '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim()).slice(0,limit).join('');
  function announce(item,reminder,preview=false) {
    const identity=reminder?'r:'+item.id+':'+item.revision:'m:'+item.id;
    if(!remember(identity))return;
    const current=ctx();
    if(!reminder && document.hasFocus() && !document.hidden && current?.channel===item.channel_id &&
      (item.parent_id ? ctx(replyForm)?.parent===item.parent_id : !current.inFeed))return;
    if(window.MessengerPush?.subscribed())return;
    const sender=preview ? excerpt(item.sender,80) : '';
    const label=reminder?'설정한 리마인더 시간이 되었습니다.':
      (sender && excerpt(item.label,140)) || '로연 ERP에 새 메시지가 있습니다.';
    if(prefs?.desktop && window.Notification?.permission==='granted'){
      try {
        const marker=session, notice=new Notification(sender || '로연 ERP',{body:label,tag:'lawyeon-'+identity});
        displayed.add(notice);notice.onclose=()=>displayed.delete(notice);
        notice.onclick=()=>{notice.close();if(session!==marker || ctx()?.session!==marker)return;
          window.focus();
          const message = reminder ? item.message_id : item.id;
          if (message) app.openMessage(item.channel_id,message,reminder ? item.target_parent : item.parent_id);
        };
        return;
      } catch { /* Browsers without foreground notification support still show the in-app alert. */ }
    }
    app.notify(sender ? sender+' · '+label : label);
  }
  async function poll() {
    syncSession();
    if(loading || !ctx()?.enabled || !session)return;
    loading=true;const current=cycle;
    try {
      let more;
      do{
        const version=privacyVersion;
        const data=await get({view:'feed',since:cursor,cursor_id:cursorId});
        if(current!==cycle||session!==ctx()?.session)return;
        prefs=data.prefs;cursor=data.cursor;cursorId=data.cursorId;more=data.more;
        const quiet=prefs.dnd_until && new Date(prefs.dnd_until)>new Date(prefs.now);
        // Never redisplay a preview from a request that raced a privacy change.
        const preview=!hiding && version===privacyVersion && prefs.show_preview===true;
        if(!quiet){data.reminders.forEach(m=>announce(m,true));data.messages.forEach(m=>announce(m,false,preview));}
      }while(more && current===cycle);
    }catch(e){if(current===cycle)app.authError(e);}finally{if(current===cycle)loading=false;}
  }
  function reset() {
    cycle++;privacyVersion++;hiding=0;session=null;cursor=cursorId=prefs=null;loading=false;seen.clear();
    displayed.forEach(n=>n.close());displayed.clear();
  }
  const modes = [['all','모든 새 메시지'],['mentions','내 멘션만'],['mute','메시지 알림 끄기']];
  function choices(name,value,first) {
    const select=el('select');select.name=name;
    for(const [key,title] of [['default',first],...modes]){
      const option=el('option',title);option.value=key;select.append(option);
    }
    select.value=value || 'default';
    return select;
  }
  async function preferences(account=false) {
    syncSession();
    if(!session || !ctx()?.enabled)return;
    const channel=account?null:ctx()?.channel;
    const marker=session,own=cycle,modal=app.beginDialog(channel?'채널 알림 설정':'알림 설정');
    const alive=()=>modal.current() && own===cycle && marker===ctx()?.session;
    const status=el('p','설정을 불러오는 중…','search-status');
    status.setAttribute('role','status');modal.body.append(status);
    try{
      const s=await get({view:'settings',channel});if(!alive())return;
      status.textContent='';status.hidden=true;
      function report(text){status.hidden=false;status.textContent=text;}
      async function change(data){
        if(!alive())return false;
        try{
          await post(data);
          if(own===cycle)void poll();
          if(alive())report('알림 설정을 저장했습니다.');
          return true;
        }catch(e){
          if(alive()&&!app.authError(e))report(e.message || '설정을 저장하지 못했습니다. 다시 시도해 주세요.');
          return false;
        }
      }
      if(channel){
        const mode=choices('mode',s.mode,'내 계정 설정 따르기');
        mode.onchange=async()=>{
          mode.disabled=true;
          if(await change({action:'settings',mode:mode.value,channel}))s.mode=mode.value;
          else mode.value=s.mode;
          mode.disabled=false;
        };
        modal.body.append(field('현재 대화 알림',mode),
          el('p','이 대화에서 내가 받을 알림만 변경합니다. 선택하면 바로 저장됩니다.','field-note'),
          btn('내 계정 알림 설정',()=>preferences(true)),status);
        mode.focus();return;
      }
      const mode=choices('alert_mode',s.alert_mode,'기본 · DM, 내 멘션, 참여 중인 스레드 답글');
      const preview=el('input');preview.type='checkbox';preview.name='show_preview';preview.checked=s.show_preview!==false;
      const toggle=el('label','','member-choice');
      toggle.append(preview,el('span','보낸 사람과 메시지 내용 미리보기'));
      const actions=el('div','','composer-controls');
      const save=btn('저장',async()=>{
        if(!alive() || save.disabled)return;
        const hide=!preview.checked;
        mode.disabled=preview.disabled=save.disabled=true;
        if(hide){
          hiding++;privacyVersion++;
          displayed.forEach(n=>n.close());displayed.clear();
          app.notify('');
        }
        try{
          await change({action:'preferences',alert_mode:mode.value,show_preview:preview.checked});
        }finally{
          if(own===cycle && hide){hiding--;privacyVersion++;}
          if(alive())mode.disabled=preview.disabled=save.disabled=false;
        }
      },'primary');
      save.id='notification-save';actions.append(save);
      const note=el('p','내 계정의 모든 기기에 적용됩니다. 따로 설정한 채널은 해당 채널의 알림 범위를 따릅니다.','field-note');
      const previewNote=el('p','미리보기를 끄면 알림함과 기기 알림에 새 메시지 도착만 표시됩니다.','field-note');
      modal.body.append(field('메시지 알림 범위',mode),note,toggle,previewNote,actions,status);
      for(const input of [mode,preview])input.addEventListener('change',()=>{status.hidden=true;});
      mode.focus();
      const quiet=el('details','','advanced');quiet.append(el('summary','방해금지 설정'));
      const until=timePicker(s.dnd_until && new Date(s.dnd_until)>new Date()?s.dnd_until:Date.now()+3600000);
      const dnd=el('div','','composer-controls');
      function showQuiet(end){
        quiet.querySelector('summary').textContent='방해금지 설정'+(end && new Date(end)>new Date()?' · '+new Date(end).toLocaleString('ko-KR')+'까지':'');
      }
      showQuiet(s.dnd_until);
      async function setQuiet(end){
        start.disabled=stop.disabled=true;
        if(await change({action:'settings',mode:'dnd',until:end}))showQuiet(end);
        start.disabled=stop.disabled=false;
      }
      const start=btn('이 시각까지 방해금지',()=>{
        const d=new Date(until.value);if(!Number.isFinite(d.getTime())||d<=new Date()){report('종료할 미래 시간을 선택해 주세요.');return;}
        void setQuiet(d.toISOString());
      }),stop=btn('방해금지 해제',()=>void setQuiet(null));
      dnd.append(start,stop);
      quiet.append(field('방해금지 종료 · 기기 시간대',until),dnd);
      modal.body.append(quiet);
      let enabled=s.desktop && window.Notification?.permission==='granted';
      const desktop=btn(enabled?'브라우저 알림 끄기':'브라우저 알림 켜기',async()=>{
        if(!('Notification' in window)){report('이 브라우저는 데스크톱 알림을 지원하지 않습니다.');return;}
        desktop.disabled=true;
        try{
          if(!enabled && await Notification.requestPermission()!=='granted'){report('브라우저에서 알림 권한을 허용해야 합니다.');return;}
          if(await change({action:'settings',mode:'desktop',desktop:!enabled})){
            enabled=!enabled;
            desktop.textContent=enabled?'브라우저 알림 끄기':'브라우저 알림 켜기';
          }
        }catch{report('이 브라우저에서 알림 권한을 요청할 수 없습니다.');}
        finally{desktop.disabled=false;}
      });
      modal.body.append(desktop,el('p','ERP 창을 닫은 뒤에도 알림을 받으려면 기기마다 백그라운드 알림을 켜세요.','field-note'));
      window.MessengerPush?.addDeviceSettings?.(modal);
    }catch(e){if(alive()&&!app.authError(e)){status.hidden=false;status.textContent=e.message;}}
  }
  function init(options) {
    app=options;
    const observer=new MutationObserver(()=>{syncSession();if(session&&!cursor)void poll();});
    observer.observe(document.getElementById('workspace'),{attributes:true,attributeFilter:['hidden']});
    observer.observe(document.getElementById('channel-title'),{childList:true});
    window.addEventListener('focus',()=>void poll());window.addEventListener('online',()=>void poll());
    window.addEventListener('pagehide',reset);setInterval(()=>void poll(),12000);syncSession();
  }
  window.MessengerDelivery={init,reset,refresh:syncSession,preferences};
})();
