'use strict';
importScripts('/team/rich-message-text.js?v=20261214-1');
// No fetch interception or cache. Adopt notification-only updates even with a tab open.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
function previewText(value,limit) {
  if(typeof value!=='string')return '';
  const line=value.replace(/[\p{Bidi_Control}\u200B\uFEFF]/gu,'').replace(/[\p{Cc}\s]+/gu,' ').trim();
  return Array.from(line).slice(0,limit).join('');
}
self.addEventListener('push', event => {
  let value;try{value=event.data?.json();}catch{return;}
  if(value?.type!=='notification')return;
  const sender=previewText(value.preview?.sender,80), body=previewText(self.MessengerRichText.plainText(value.preview?.body),140);
  const show=Boolean(sender && body);
  event.waitUntil(self.registration.showNotification(show?'로연 ERP · '+sender:'로연 ERP',{
    body:show?body:'로연 ERP에서 새 알림을 확인해 주세요.',icon:'/favicon.png',tag:'lawyeon-team-notifications'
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
