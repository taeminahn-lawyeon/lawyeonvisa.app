(() => {
  'use strict';
  const channelForm = document.getElementById('channel-form'), replyForm = document.getElementById('reply-form');
  const seen = new Set(), displayed = new Set();
  let app, session, cursor, cursorId, prefs, loading, saving, cycle=0, settingsVersion=0;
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
  function closeNotices() {
    displayed.forEach(n=>n.close());displayed.clear();
    app.notify('');
    void window.MessengerPush?.clearNotices?.();
  }
  // The original desktop flag is shared across devices. A local choice must
  // never opt other browsers in or out of notifications.
  function desktopEnabled(legacy) {
    const id=ctx()?.staffId;
    try{
      const local=id && localStorage.getItem('erp.team.desktop.'+id);
      if(local==='off' || local==='on')return local==='on';
    }catch{/* Keep the shared default if device storage is unavailable. */}
    return Boolean(legacy);
  }
  function setDesktop(enabled) {
    const id=ctx()?.staffId;
    if(!id)throw Error('로그인 상태를 확인해 주세요.');
    try{localStorage.setItem('erp.team.desktop.'+id,enabled?'on':'off');}
    catch{throw Error('기기 설정을 저장하려면 브라우저에서 사이트 데이터 저장을 허용해 주세요.');}
    if(!enabled)closeNotices();
  }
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
      (sender && excerpt(window.MessengerRichText.plainText(item.label),140)) || '로연 ERP에 새 메시지가 있습니다.';
    if(desktopEnabled(prefs?.desktop) && window.Notification?.permission==='granted'){
      try {
        const marker=session, notice=new Notification(sender || '로연 ERP',{body:label,tag:'lawyeon-'+identity});
        displayed.add(notice);notice.onclose=()=>displayed.delete(notice);
        notice.onclick=()=>{notice.close();if(session!==marker || ctx()?.session!==marker)return;
          window.focus();
          const message = reminder ? item.message_id : item.id;
          if (message) app.openMessage(item.channel_id,message,reminder ? item.target_parent : item.parent_id);
        };
        return;
      } catch {
        // Android browsers require the service worker even while a page is open.
        const marker=session,version=settingsVersion;
        const shown=window.MessengerPush?.showForeground?.(sender || '로연 ERP',label);
        if(shown){
          shown.catch(()=>{
            if(marker===ctx()?.session && version===settingsVersion)app.notify(sender ? sender+' · '+label : label);
          });
          return;
        }
      }
    }
    app.notify(sender ? sender+' · '+label : label);
  }
  async function poll() {
    syncSession();
    if(loading || saving || !ctx()?.enabled || !session)return;
    loading=true;const current=cycle;
    try {
      let more;
      do{
        const version=settingsVersion;
        const data=await get({view:'feed',since:cursor,cursor_id:cursorId});
        if(current!==cycle||session!==ctx()?.session)return;
        // Refetch using the new preferences before using any in-flight previews.
        if(version!==settingsVersion){more=!saving;continue;}
        prefs=data.prefs;cursor=data.cursor;cursorId=data.cursorId;more=data.more;
        const quiet=prefs.dnd_until && new Date(prefs.dnd_until)>new Date(prefs.now);
        const preview=prefs.show_preview===true;
        if(!quiet){data.reminders.forEach(m=>announce(m,true));data.messages.forEach(m=>announce(m,false,preview));}
      }while(more && current===cycle);
    }catch(e){if(current===cycle)app.authError(e);}finally{if(current===cycle)loading=false;}
  }
  function reset() {
    cycle++;settingsVersion++;session=null;cursor=cursorId=prefs=saving=null;loading=false;seen.clear();
    displayed.forEach(n=>n.close());displayed.clear();
  }
  const modes = {default:'기본',all:'모든 메시지',mentions:'내 멘션만',mute:'메시지 알림 끄기'};
  const descriptions = {
    default:'개인·그룹 DM, 내 멘션, 내가 참여한 스레드의 답글을 알려드립니다.',
    all:'내가 참여한 대화의 새 메시지와 모든 스레드 답글을 알려드립니다.',
    mentions:'DM과 스레드에서도 내 이름을 @로 멘션한 메시지만 알려드립니다.',
    mute:'새 메시지 알림을 받지 않습니다. 읽지 않은 메시지 표시는 유지됩니다.'
  };
  function choices(name,value) {
    const select=el('select');select.name=name;
    for(const [key,title] of Object.entries(modes)){
      const option=el('option',name!=='alert_mode' && key==='default'?'계정 설정 따르기':title);
      option.value=key;select.append(option);
    }
    select.value=value || 'default';
    return select;
  }
  function roomName(room) {
    if(!room?.name)return '현재 대화';
    return (room.kind==='direct'?'DM · ':room.kind==='group_direct'?'그룹 DM · ':'# ')+room.name;
  }
  function section(body,title) {
    const group=el('section','','notification-section');
    group.append(el('h3',title));body.append(group);return group;
  }
  function quietSettings(body,s,save,report) {
    const group=section(body,'방해금지'),state=el('p','','field-note');
    const buttons=el('div','','notification-quiet'),custom=el('details','','advanced');
    const active=()=>s.dnd_until && new Date(s.dnd_until)>new Date();
    const until=timePicker(active()?s.dnd_until:Date.now()+3600000);
    const stop=btn('해제',()=>void setQuiet(null));stop.dataset.duration='0';
    let refresh;
    function render(){
      clearTimeout(refresh);
      stop.hidden=!active();
      state.textContent=active()?new Date(s.dnd_until).toLocaleString('ko-KR',{month:'long',day:'numeric',hour:'numeric',minute:'2-digit'})+
        '까지 모든 기기에서 알림을 일시 중지합니다. 해제 후 대기 중인 알림이 올 수 있습니다.':'꺼짐 · 모든 기기에서 알림을 잠시 멈출 수 있습니다.';
      if(active())refresh=setTimeout(()=>{if(group.isConnected)render();},Math.min(60000,Date.parse(s.dnd_until)-Date.now()+50));
    }
    async function setQuiet(end){
      if(end && (!Number.isFinite(end.getTime()) || end<=new Date())){
        report('현재보다 늦은 종료 시각을 선택해 주세요.','error');return;
      }
      const value=end?.toISOString() || null;
      if(await save({action:'settings',mode:'dnd',until:value},end?'방해금지를 설정했습니다.':'방해금지를 해제했습니다.')){
        s.dnd_until=value;render();custom.open=false;
        until.value=localTime(value || Date.now()+3600000);
      }
    }
    for(const [label,minutes] of [['30분',30],['1시간',60],['4시간',240]]){
      const start=btn(label,()=>void setQuiet(new Date(Date.now()+minutes*60000)));
      start.dataset.duration=String(minutes);buttons.append(start);
    }
    buttons.append(stop);
    custom.append(el('summary','종료 시각 직접 선택'),field('종료 시각 · 이 기기의 시간대',until),
      btn('이 시각까지 방해금지',()=>void setQuiet(new Date(until.value))));
    group.append(state,buttons,custom);render();
  }
  function channelSettings(body,s,rooms,save) {
    const overrides=new Map(s.overrides.map(item=>[item.channel_id,item.mode]));
    const group=section(body,'채널별 알림');
    group.append(el('p','따로 설정한 대화에서는 이 설정이 우선합니다. ‘계정 설정 따르기’를 선택하면 예외가 해제됩니다.','field-note'));
    const list=el('div','','notification-overrides');
    const search=el('input');search.type='search';search.name='channel_search';search.placeholder='채널 또는 DM 검색';
    search.setAttribute('aria-label',search.placeholder);
    const picker=el('select');picker.name='notification_channel';picker.setAttribute('aria-label','새로 설정할 대화');
    const editor=el('div');
    group.append(search,picker,editor,list);
    function controlFor(room,current) {
      const select=choices('mode',current);
      select.dataset.channel=room.id;
      const row=el('label','','notification-override');
      row.append(el('span',roomName(room)),select);
      select.onchange=async()=>{
        const next=select.value;
        const message=roomName(room)+(next==='default'?' · 계정 설정으로 되돌렸습니다.':' · '+modes[next]+'로 저장했습니다.');
        if(!await save({action:'settings',channel:room.id,mode:next},message)){
          select.value=current;return;
        }
        if(next==='default')overrides.delete(room.id);
        else overrides.set(room.id,next);
        search.value='';render();
        const saved=Array.from(list.querySelectorAll('select')).find(input=>input.dataset.channel===room.id);
        (saved || picker).focus({preventScroll:true});
      };
      return row;
    }
    function render(){
      const query=search.value.trim().toLocaleLowerCase();
      const filtered=rooms.filter(room=>roomName(room).toLocaleLowerCase().includes(query));
      list.replaceChildren();editor.replaceChildren();
      const prompt=el('option','대화를 선택해 알림 설정');prompt.value='';picker.replaceChildren(prompt);
      for(const room of filtered){
        if(overrides.has(room.id))list.append(controlFor(room,overrides.get(room.id)));
        else {const option=el('option',roomName(room));option.value=room.id;picker.append(option);}
      }
      if(!list.childElementCount && !query)list.append(el('p','따로 설정한 대화가 없습니다.','field-note'));
      if(!filtered.length)prompt.textContent=query?'검색 결과가 없습니다.':'선택할 대화가 없습니다.';
      picker.hidden=filtered.length>0 && picker.options.length===1;
      picker.disabled=!filtered.length;
    }
    picker.onchange=()=>{
      editor.replaceChildren();
      const room=rooms.find(item=>item.id===picker.value);
      if(room)editor.append(controlFor(room,'default'));
    };
    search.oninput=render;render();
  }
  async function preferences(account=false,room=null) {
    syncSession();
    if(!session || !ctx()?.enabled)return;
    const channel=account?null:room?.id || ctx()?.channel;
    const marker=session,own=cycle,modal=app.beginDialog(channel?'채널 알림 설정':'알림 설정');
    const sameUser=()=>own===cycle && marker===ctx()?.session && ctx()?.enabled;
    const alive=()=>modal.current() && sameUser();
    const {body}=modal;body.classList.add('notification-settings');
    const status=el('p','설정을 불러오는 중…','notification-status');
    status.setAttribute('role','status');body.append(status);
    function report(text,state='saved'){status.dataset.state=state;status.textContent=text;}
    async function save(data,message) {
      if(!alive() || saving)return false;
      const controls=Array.from(body.querySelectorAll('input,select,button')).filter(node=>!node.disabled && !node.closest('.notification-device'));
      controls.forEach(node=>node.disabled=true);
      report('저장 중…','busy');
      settingsVersion++;
      if(data.show_preview===false || data.mode==='mute' || data.alert_mode==='mute' || data.until)closeNotices();
      try{
        saving=post(data);
        await saving;
        if(alive())report(message);
        return true;
      }catch(e){
        if(sameUser() && !app.authError(e)){
          const message='저장하지 못했습니다. '+(e.message || '다시 시도해 주세요.');
          if(alive())report(message,'error');else app.notify(message);
        }
        return false;
      }finally{
        if(own===cycle){saving=null;void poll();}
        if(alive())controls.forEach(node=>node.disabled=false);
      }
    }
    try{
      // Opening another dialog while a write is pending must not restore old values.
      if(saving)await saving.catch(()=>{});
      if(!alive())return;
      const s=await get({view:'settings',channel});if(!alive())return;
      const rooms=app.getChannels?.() || [];
      report('나에게만 적용되며 변경 즉시 저장됩니다.','idle');
      if(channel){
        const target=room || rooms.find(item=>item.id===channel);
        const group=section(body,roomName(target));
        const mode=choices('mode',s.mode),note=el('p','','field-note');
        function render(){
          const effective=s.mode==='default'?s.alert_mode || 'default':s.mode;
          note.textContent=(s.mode==='default'?'내 계정 설정 · ':'이 대화만 · ')+modes[effective]+' — '+descriptions[effective];
          if(s.dnd_until && new Date(s.dnd_until)>new Date())note.textContent+=' 현재 방해금지 중입니다.';
        }
        mode.onchange=async()=>{
          const next=mode.value;
          if(await save({action:'settings',mode:next,channel},'내 채널 알림 설정을 저장했습니다.'))s.mode=next;
          else mode.value=s.mode;
          render();
        };
        group.append(field('이 대화에서 받을 알림',mode),note,btn('내 계정 알림 설정',()=>void preferences(true)));
        render();mode.focus();return;
      }
      if(s.alert_mode){
        const group=section(body,'내 계정');
        const mode=choices('alert_mode',s.alert_mode),note=el('p','','field-note');
        const preview=el('input');preview.type='checkbox';preview.name='show_preview';
        const toggle=el('label','','member-choice');
        toggle.append(preview,el('span','보낸 사람과 메시지 내용 미리보기'));
        function render(){
          mode.value=s.alert_mode;preview.checked=s.show_preview!==false;
          note.textContent=descriptions[s.alert_mode]+' 채널별 설정이 있으면 그 설정이 우선합니다.';
        }
        mode.onchange=preview.onchange=async()=>{
          const next={action:'preferences',alert_mode:mode.value,show_preview:preview.checked};
          if(await save(next,'내 계정의 모든 기기에 저장했습니다.')){
            s.alert_mode=next.alert_mode;s.show_preview=next.show_preview;
          }
          render();
        };
        group.append(field('모든 기기의 기본 알림 범위',mode),note,toggle,
          el('p','끄면 알림함과 기기 알림에는 새 메시지가 도착했다는 사실만 표시됩니다.','field-note'));
        render();mode.focus();
      }
      const device=section(body,'이 기기 알림');device.classList.add('notification-device');
      if(window.MessengerPush?.addDeviceSettings){
        window.MessengerPush.addDeviceSettings(modal,device,{
          enabled:()=>desktopEnabled(s.desktop),
          set:enabled=>{if(enabled || desktopEnabled(s.desktop))setDesktop(enabled);else closeNotices();}
        });
      }else device.append(el('p','이 기기에서는 ERP 화면 안에서만 알림을 확인할 수 있습니다.','field-note'));
      quietSettings(body,s,save,report);
      if(Array.isArray(s.overrides))channelSettings(body,s,rooms,save);
    }catch(e){
      if(alive()&&!app.authError(e)){
        report(e.message || '알림 설정을 불러오지 못했습니다.','error');
        body.append(btn('다시 불러오기',()=>void preferences(account,room)));
      }
    }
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
