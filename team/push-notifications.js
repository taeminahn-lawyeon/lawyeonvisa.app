(() => {
  'use strict';
  let app,registration,session,knownDevice=false,openAfterLogin=false,deviceVersion=0,changingDevice;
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
  function reset(){deviceVersion++;session=null;registration=null;knownDevice=false;changingDevice=null;}
  async function restoreDevice(marker) {
    if(!supported())return;
    const version=deviceVersion;
    try{
      const reg=await navigator.serviceWorker.getRegistration('/team/');
      if(!same(marker)||version!==deviceVersion || !ownsRegistration(reg))return;
      registration=reg;
      if(reg.update)void reg.update().catch(()=>{});
      const sub=await reg.pushManager.getSubscription();
      if(!same(marker)||version!==deviceVersion || !sub)return;
      const status=await request({action:'status',endpoint:sub.endpoint});
      if(same(marker) && version===deviceVersion)knownDevice=status.subscribed;
    }catch{/* The inbox remains available when the device does not support background notifications. */}
  }
  async function update() {
    const c=context();
    if(!c?.session || !c.enabled){if(session)reset();return;}
    if(session!==c.session){reset();session=c.session;void restoreDevice(session);}
    if(openAfterLogin){openAfterLogin=false;const url=new URL(location.href);url.searchParams.delete('notifications');
      history.replaceState(history.state,'',url);void inbox();}
  }
  function bytes(value) {
    const raw=atob(value.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(value.length/4)*4,'='));
    return Uint8Array.from(raw,c=>c.charCodeAt(0));
  }
  async function forget(sub) {
    if(!sub)return;
    const results=await Promise.allSettled([request({action:'remove',endpoint:sub.endpoint}),sub.unsubscribe()]);
    if(results[0].status==='rejected' && results[1].value!==true)throw Error('기기 알림 해제를 완료하지 못했습니다. 다시 시도해 주세요.');
  }
  async function clearNotices(){
    if(!supported())return;
    try{
      const reg=registration || await navigator.serviceWorker.getRegistration('/team/');
      if(!ownsRegistration(reg) || !reg.getNotifications)return;
      const notices=await reg.getNotifications({tag:'lawyeon-team-notifications'});
      notices.forEach(notice=>notice.close());
    }catch{/* The browser can restrict access to notifications that were already shown. */}
  }
  function showForeground(title,body) {
    if(!knownDevice && ownsRegistration(registration) && registration.showNotification){
      return registration.showNotification(title,{body,icon:'/favicon.png',tag:'lawyeon-team-notifications'});
    }
  }
  async function signOut() {
    if(!supported() || !context()?.session)return;
    deviceVersion++;
    void clearNotices();
    try{
      const reg=registration || await navigator.serviceWorker.getRegistration('/team/');
      if(!ownsRegistration(reg))return;
      const sub=await reg.pushManager.getSubscription();await forget(sub);
    }catch{/* Sign-out proceeds even if the device is offline. */}
    finally{knownDevice=false;}
  }
  async function addDeviceSettings(modal,container,desktop) {
    const marker=context()?.session;
    const alive=()=>modal.current() && marker && marker===context()?.session;
    if(!alive())return;
    const row=el('div','','notification-row'),status=el('p','기기 상태 확인 중…','field-note');
    const error=el('p','','dialog-error');error.setAttribute('role','alert');
    status.setAttribute('role','status');row.append(status);container.append(row,error);
    const blocked='차단됨 · 브라우저의 사이트 설정에서 알림을 허용한 뒤 다시 열어 주세요.';
    if(!window.Notification || !isSecureContext){
      status.textContent='이 브라우저는 기기 알림을 지원하지 않습니다. iPhone·iPad는 홈 화면에 추가한 ERP에서 확인해 주세요.';
      return;
    }
    let reg,subscription,key,ready=false;
    const button=control('',()=>void change(false));
    const upgrade=control('창을 닫아도 받기',()=>void change(true));
    const permission=()=>window.Notification.permission;
    function render(){
      const local=desktop.enabled() && permission()==='granted';
      const on=knownDevice || local;
      button.textContent=on?'이 기기 알림 끄기':'이 기기 알림 켜기';
      button.hidden=permission()==='denied' && !on;
      upgrade.hidden=!ready || !local || knownDevice;
      if(permission()==='denied')status.textContent=blocked;
      else if(knownDevice)status.textContent=ready?'켜짐 · ERP 창을 닫아도 알림을 받습니다.':'등록됨 · 현재 백그라운드 알림을 사용할 수 없습니다.';
      else if(local)status.textContent='켜짐 · ERP를 열어 둔 동안만 알림을 받습니다.';
      else status.textContent=ready?'꺼짐 · 켜면 ERP 창을 닫아도 알림을 받습니다.':'꺼짐 · 현재는 ERP를 열어 둔 동안만 기기 알림을 받을 수 있습니다.';
    }
    async function enablePush(version){
      // Safari requires subscription to start directly in the click handler.
      const sub=subscription || await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(key)});
      try{
        if(!same(marker) || version!==deviceVersion)return;
        const saved=sub.toJSON();
        const answer=await request({action:'register',endpoint:sub.endpoint,p256dh:saved.keys?.p256dh,auth:saved.keys?.auth});
        if(!same(marker) || version!==deviceVersion)return;
        if(!answer.subscribed)throw Error('기기를 등록하지 못했습니다. 다시 시도해 주세요.');
        subscription=sub;knownDevice=true;
      }finally{
        if(!subscription)await sub.unsubscribe().catch(()=>{});
      }
    }
    async function apply(upgrading,version){
      if(knownDevice || (!upgrading && desktop.enabled() && permission()==='granted')){
        // An old shared desktop preference must not re-enable OS alerts on this browser.
        desktop.set(false);
        if(knownDevice){
          await forget(subscription);
          if(same(marker) && version===deviceVersion){knownDevice=false;subscription=null;}
        }
      }else if(ready)await enablePush(version);
      else{
        if(permission()!=='granted' && await window.Notification.requestPermission()!=='granted'){
          throw Error('기기 알림을 켜려면 브라우저에서 알림을 허용해 주세요.');
        }
        if(same(marker) && supported() && !ownsRegistration(registration)){
          const fallback=await activateRegistration();
          if(same(marker) && version===deviceVersion)registration=fallback;
        }
        if(marker===context()?.session && version===deviceVersion)desktop.set(true);
      }
    }
    async function change(upgrading){
      if(!alive() || changingDevice)return;
      button.disabled=upgrade.disabled=true;error.textContent='';status.textContent='기기 설정 저장 중…';
      const version=++deviceVersion;
      try{
        changingDevice=apply(upgrading,version);await changingDevice;
      }catch(e){
        if(marker===context()?.session && version===deviceVersion && !app.authError(e)){
          const message=e.name==='NotAllowedError'?'브라우저에서 알림 권한을 허용해 주세요.':
            e.name==='Error'?e.message:'기기 알림을 설정하지 못했습니다. 브라우저의 알림 권한을 확인해 주세요.';
          if(alive())error.textContent=message;else app.notify(message);
        }
      }finally{
        if(version===deviceVersion)changingDevice=null;
        if(alive()){button.disabled=upgrade.disabled=false;render();}
      }
    }
    try{
      if(changingDevice)await changingDevice.catch(()=>{});
      if(!alive())return;
      if(supported() && context()?.enabled){
        const config=await get({view:'config'});
        if(!alive())return;
        key=config.publicKey;ready=Boolean(config.ready && key);
        // Only the button above may request permission. Preparing the worker does not.
        reg=ready && permission()!=='denied'?await activateRegistration():await navigator.serviceWorker.getRegistration('/team/');
        if(!alive())return;
        if(ownsRegistration(reg)){
          registration=reg;
          subscription=await reg.pushManager.getSubscription();
          if(!alive())return;
          const state=subscription && await request({action:'status',endpoint:subscription.endpoint});
          if(!alive())return;
          deviceVersion++;knownDevice=Boolean(state?.subscribed);
        }else ready=false;
      }
      row.append(button,upgrade);render();
    }catch(e){
      if(!alive() || app.authError(e))return;
      status.textContent=permission()==='denied'?blocked:'기기 알림 상태를 확인하지 못했습니다.';
      row.append(control('다시 확인',()=>{row.remove();error.remove();void addDeviceSettings(modal,container,desktop);}));
    }
  }
  async function inbox() {
    if(!context()?.enabled || !session)return;
    const marker=session,modal=app.beginDialog('알림함');
    const settings=document.getElementById('notification-settings');
    if(window.MessengerDelivery && settings && !settings.hidden)
      modal.body.append(control('알림 설정',()=>void window.MessengerDelivery.preferences(true)));
    const status=el('p','','search-status');status.setAttribute('role','status');
    const list=el('div','','picker-list');
    const cancel=control('모두 읽음',async()=>{
      cancel.disabled=true;
      try{await request({action:'read',id:null});if(same(marker)&&modal.current())await inbox();}
      catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}finally{cancel.disabled=false;}
    });
    modal.body.append(cancel,status,list);let next=null;
    async function load(){
      more.disabled=true;
      try{
        const data=await get({view:'inbox',...next});if(!same(marker)||!modal.current())return;
        cancel.hidden=!data.unread;
        for(const item of data.items){
          if(item.deleted_at || item.parent_deleted_at || app.isRemoved?.(item.message_id,item.parent_id))continue;
          const row=control('',async()=>{
            try{
              await request({action:'read',id:item.id});
              if(!same(marker)||!modal.current())return;
              if(item.message_id){app.closeDialog();app.openMessage(item.channel_id,item.message_id,item.parent_id);}
              void update();
            }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}
          },'picker-item search-result');
          row.dataset.sourceMessage=item.message_id || '';
          row.dataset.sourceRoot=item.parent_id || item.message_id || '';
          const sender=item.reminder?'리마인더':item.sender || '새 메시지';
          const body=item.reminder || item.sender ? window.MessengerRichText.plainText(item.label) : '새 메시지가 있습니다.';
          row.append(el('strong',(item.read_at?'':'안 읽음 · ')+sender,'result-meta'),
            el('span',body || '새 메시지가 있습니다.','result-body'),el('small',new Date(item.created_at).toLocaleString('ko-KR'),'result-meta'));
          list.append(row);
        }
        status.textContent=list.children.length?'':'새 알림이 없습니다.';next=data.next;more.hidden=!next;
      }catch(e){if(modal.current()&&!app.authError(e))status.textContent=e.message;}finally{more.disabled=false;}
    }
    const more=control('더 보기',()=>void load());more.hidden=true;modal.body.append(more);await load();
  }
  function init(options){
    app=options;openAfterLogin=new URL(location.href).searchParams.get('notifications')==='1';
    navigator.serviceWorker?.addEventListener('message',event=>{
      if(event.origin===location.origin&&event.data?.type==='open-team-notifications'){
        if(context()?.enabled)void inbox();else openAfterLogin=true;
      }
    });
    const observer=new MutationObserver(()=>{if(context()?.session!==session)void update();});
    observer.observe(document.getElementById('workspace'),{attributes:true,attributeFilter:['hidden']});
    window.addEventListener('focus',()=>void update());void update();
  }
  window.MessengerPush={init,reset,refresh:update,signOut,addDeviceSettings,clearNotices,showForeground,
    subscribed:()=>knownDevice && window.Notification?.permission==='granted',inbox};
})();
