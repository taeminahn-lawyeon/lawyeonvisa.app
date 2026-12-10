(() => {
  'use strict';
  const channelForm = document.getElementById('channel-form'), replyForm = document.getElementById('reply-form');
  const seen = new Set(), displayed = new Set();
  let app, session, cursor, cursorId, prefs, loading, cycle=0;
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
          window.focus();
          const message = reminder ? item.message_id : item.id;
          if (message) app.openMessage(item.channel_id,message,reminder ? item.target_parent : item.parent_id);
        };
        return;
      } catch { /* Browsers without foreground notification support still show the in-app alert. */ }
    }
    app.notify(label);
  }
  async function poll() {
    syncSession();
    if(loading || !ctx()?.enabled || !session)return;
    loading=true;const current=cycle;
    try {
      let more;
      do{
        const data=await get({view:'feed',since:cursor,cursor_id:cursorId});
        if(current!==cycle||session!==ctx()?.session)return;
        prefs=data.prefs;cursor=data.cursor;cursorId=data.cursorId;more=data.more;
        const quiet=prefs.dnd_until && new Date(prefs.dnd_until)>new Date(prefs.now);
        if(!quiet){data.reminders.forEach(m=>announce(m,true));data.messages.forEach(m=>announce(m,false));}
      }while(more && current===cycle);
    }catch(e){if(current===cycle)app.authError(e);}finally{if(current===cycle)loading=false;}
  }
  function reset() {
    cycle++;session=null;cursor=cursorId=prefs=null;loading=false;seen.clear();
    displayed.forEach(n=>n.close());displayed.clear();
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
      modal.body.append(desktop);
      window.MessengerPush?.addDeviceSettings?.(modal);
    }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}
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
