(() => {
  'use strict';
  let app,button,registration,session,knownDevice=false,polling=false,unread=0,openAfterLogin=false;
  const supported=()=>Boolean('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext);
  const ownsWorker=worker=>worker?.scriptURL===new URL('/team/notification-worker.js',location.origin).href;
  const ownsRegistration=reg=>reg?.scope===new URL('/team/',location.origin).href && ownsWorker(reg.active);
  async function activateRegistration() {
    const reg=await navigator.serviceWorker.register('/team/notification-worker.js',{scope:'/team/'});
    if(ownsRegistration(reg))return reg;
    const worker=reg.installing || reg.waiting;
    if(!ownsWorker(worker))throw Error('기기 알림을 시작할 수 없습니다.');
    await new Promise((resolve,reject)=>{
      const end=ok=>{clearTimeout(timer);worker.removeEventListener('statechange',changed);
        if(ok)resolve();else reject(Error('기기 알림을 시작할 수 없습니다.'));};
      const changed=()=>{if(worker.state==='activated')end(true);else if(worker.state==='redundant')end(false);};
      const timer=setTimeout(()=>end(false),12000);worker.addEventListener('statechange',changed);changed();
    });
    if(!ownsRegistration(reg))throw Error('기기 알림을 시작할 수 없습니다.');
    return reg;
  }
  const request=data=>app.api('push-notifications',data);
  const get=params=>app.api(app.path('push-notifications',params));
  const context=()=>app?.getContext();
  const same=marker=>marker && marker===session && marker===context()?.session;
  const el=(tag,text='',cls='')=>{const x=document.createElement(tag);x.textContent=text;x.className=cls;return x;};
  function control(text,onClick,cls='secondary'){const b=el('button',text,cls);b.type='button';b.addEventListener('click',onClick);return b;}
  function label(){button.textContent=unread?'알림함 ('+unread+')':'알림함';}
  function reset(){session=null;knownDevice=false;polling=false;unread=0;if(button){button.hidden=true;label();}}
  async function restoreDevice(marker) {
    if(!supported())return;
    try{
      const reg=await navigator.serviceWorker.getRegistration('/team/');
      if(!ownsRegistration(reg))return;
      const sub=await reg.pushManager.getSubscription();
      if(!same(marker)||!sub)return;
      const status=await request({action:'status',endpoint:sub.endpoint});
      if(same(marker)){registration=reg;knownDevice=status.subscribed;}
    }catch{/* The inbox remains available when the device does not support background notifications. */}
  }
  async function update() {
    const c=context();
    if(!c?.session || !c.enabled){if(session)reset();return;}
    if(session!==c.session){reset();session=c.session;void restoreDevice(session);}
    button.hidden=false;
    if(openAfterLogin){openAfterLogin=false;const url=new URL(location.href);url.searchParams.delete('notifications');
      history.replaceState(history.state,'',url);void inbox();}
    if(polling || document.hidden)return;
    polling=true;const marker=session;
    try{const data=await get({view:'count'});if(same(marker)){unread=data.unread;label();}}
    catch(e){if(same(marker))app.authError(e);}finally{if(same(marker))polling=false;}
  }
  function bytes(value) {
    const raw=atob(value.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(value.length/4)*4,'='));
    return Uint8Array.from(raw,c=>c.charCodeAt(0));
  }
  async function forget(sub) {
    if(!sub)return;
    const results=await Promise.allSettled([request({action:'remove',endpoint:sub.endpoint}),sub.unsubscribe()]);
    if(results.every(r=>r.status==='rejected'))throw Error('기기 알림 해제를 완료하지 못했습니다.');
  }
  async function signOut() {
    if(!supported() || !context()?.session)return;
    try{
      const reg=registration || await navigator.serviceWorker.getRegistration('/team/');
      if(!ownsRegistration(reg))return;
      const sub=await reg.pushManager.getSubscription();await forget(sub);
    }catch{/* Sign-out proceeds even if the device is offline. */}
    finally{knownDevice=false;}
  }
  async function deviceOptions(container,modal,marker) {
    if(!supported()){
      container.append(el('p','이 환경에서는 알림함에서 확인할 수 있습니다. iPhone과 iPad의 웹 푸시는 지원 버전에서 홈 화면에 추가한 웹 앱으로 이용하세요.','field-note'));return;
    }
    const status=el('p','','field-note');container.append(status);
    try {
      const config=await get({view:'config'});
      if(!modal.current()||!same(marker))return;
      if(!config.ready){status.textContent='백그라운드 알림 작업이 비활성 상태입니다. 알림함은 사용할 수 있습니다.';return;}
      // Registering an empty-scope-of-data worker never requests permission. The opt-in button does.
      const reg=await activateRegistration();
      if(!modal.current()||!same(marker))return;
      registration=reg;
      let subscription=await reg.pushManager.getSubscription();
      if(!modal.current()||!same(marker))return;
      if(subscription){
        const state=await request({action:'status',endpoint:subscription.endpoint});
        if(!modal.current()||!same(marker))return;
        knownDevice=state.subscribed;
      } else knownDevice=false;
      const toggle=control(knownDevice?'이 기기 백그라운드 알림 끄기':'이 기기 백그라운드 알림 켜기', async()=>{
        toggle.disabled=true;
        try {
          if(knownDevice){await forget(subscription);subscription=null;knownDevice=false;}
          else {
            if(Notification.permission==='denied')throw Error('브라우저의 사이트 설정에서 알림을 허용해 주세요.');
            // subscribe is invoked directly from the user's click, including on Safari.
            if(!subscription)subscription=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(config.publicKey)});
            if(!same(marker)){await subscription.unsubscribe();return;}
            const saved=subscription.toJSON();
            const answer=await request({action:'register',endpoint:subscription.endpoint,p256dh:saved.keys?.p256dh,auth:saved.keys?.auth});
            if(!same(marker)){await subscription.unsubscribe();return;}
            knownDevice=answer.subscribed;
          }
          if(modal.current()){
            status.textContent=knownDevice?'메신저 창을 닫아도 새 알림이 표시됩니다.':'이 기기의 백그라운드 알림을 껐습니다.';
            toggle.textContent=knownDevice?'이 기기 백그라운드 알림 끄기':'이 기기 백그라운드 알림 켜기';
          }
        }catch(e){
          if(!knownDevice && subscription){await subscription.unsubscribe().catch(()=>{});subscription=null;}
          if(modal.current()&&same(marker)&&!app.authError(e))status.textContent=e.name==='NotAllowedError'?'브라우저에서 알림 권한을 허용해야 합니다.':e.message;
        }finally{toggle.disabled=false;}
      });
      container.append(toggle);
    }catch(e){if(modal.current()&&same(marker)&&!app.authError(e))status.textContent='기기 알림 설정을 가져올 수 없습니다. 알림함은 사용할 수 있습니다.';}
  }
  async function inbox() {
    if(!context()?.enabled || !session)return;
    const marker=session,modal=app.beginDialog('알림함');
    const settings=el('details','', 'advanced');settings.append(el('summary','기기 알림 설정'));
    settings.addEventListener('toggle',()=>{if(settings.open && !settings.dataset.started){settings.dataset.started='1';void deviceOptions(settings,modal,marker);}});
    const status=el('p','','search-status');status.setAttribute('role','status');
    const list=el('div','','picker-list');
    const cancel=control('모두 읽음',async()=>{
      cancel.disabled=true;
      try{await request({action:'read',id:null});if(same(marker)&&modal.current())await inbox();}
      catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}finally{cancel.disabled=false;}
    });
    modal.body.append(settings,cancel,status,list);let next=null;
    async function load(){
      more.disabled=true;
      try{
        const data=await get({view:'inbox',...next});if(!same(marker)||!modal.current())return;
        unread=data.unread;label();cancel.hidden=!unread;
        for(const item of data.items){
          const row=control('',async()=>{
            try{
              await request({action:'read',id:item.id});
              if(!same(marker)||!modal.current())return;
              if(item.message_id){app.closeDialog();app.openMessage(item.channel_id,item.message_id,item.parent_id);}
              else if(item.reminder)await window.MessengerDelivery?.dashboard();
              void update();
            }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}
          },'picker-item search-result');
          row.append(el('strong',(item.read_at?'':'안 읽음 · ')+(item.reminder?'리마인더':'새 메시지'),'result-meta'),
            el('span',item.label,'result-body'),el('small',new Date(item.created_at).toLocaleString('ko-KR'),'result-meta'));
          list.append(row);
        }
        status.textContent=list.children.length?'':'새 알림이 없습니다.';next=data.next;more.hidden=!next;
      }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}finally{more.disabled=false;}
    }
    const more=control('더 보기',()=>void load());more.hidden=true;modal.body.append(more);await load();
  }
  function init(options){
    app=options;button=control('알림함',()=>void inbox(),'inbox-link');button.hidden=true;
    document.querySelector('.inbox-links').append(button);openAfterLogin=new URL(location.href).searchParams.get('notifications')==='1';
    navigator.serviceWorker?.addEventListener('message',event=>{
      if(event.origin===location.origin&&event.data?.type==='open-team-notifications'){
        if(context()?.enabled)void inbox();else openAfterLogin=true;
      }
    });
    const observer=new MutationObserver(()=>{if(context()?.session!==session)void update();});
    observer.observe(document.getElementById('workspace'),{attributes:true,attributeFilter:['hidden']});
    window.addEventListener('focus',()=>void update());setInterval(()=>void update(),20000);void update();
  }
  window.MessengerPush={init,reset,refresh:update,signOut,enabled:()=>Boolean(context()?.enabled),subscribed:()=>knownDevice,inbox};
})();
