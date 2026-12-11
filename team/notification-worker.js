'use strict';
// No fetch event handler or cache. Messages, attachments and credentials stay outside this worker.
self.addEventListener('push', event => {
  let value;try{value=event.data?.json();}catch{return;}
  if(value?.type!=='notification')return;
  event.waitUntil(self.registration.showNotification('로연 ERP',{
    body:'로연 ERP에서 새 알림을 확인해 주세요.',icon:'/favicon.png',tag:'lawyeon-team-notifications'
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const target=new URL('/team/?notifications=1',self.location.origin);
    const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const tab of tabs){
      const url=new URL(tab.url);
      if(url.origin!==target.origin || !['/team/','/team'].includes(url.pathname))continue;
      await tab.focus();tab.postMessage({type:'open-team-notifications'});return;
    }
    await self.clients.openWindow(target.href);
  })());
});
