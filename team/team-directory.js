(() => {
  'use strict';
  const endpoint='team-directory';
  let hooks, staff, epoch=0, timer, view, lastBeat=0, activity=0, heartbeatWrite=null;
  let presenceById=new Map(), directoryRead, lastRead=0, refreshQueued=false, service=null;
  const presenceSelector='[data-presence-person]';
  function elapsedLabel(person) {
    if(person.away || person.presence!=='inactive')return '';
    const {last_active_minutes:minutes,last_active_days:days}=person;
    if(!Number.isSafeInteger(days) || days<0)return '';
    // Preserve short intervals across midnight. Calendar days come from the server in Seoul time.
    if(Number.isSafeInteger(minutes) && minutes>=0 && minutes<60)return minutes ? minutes+'분 전' : '방금 전';
    if(days>0)return days===1 ? '어제' : days+'일 전';
    return Number.isSafeInteger(minutes) && minutes>=60 ? Math.floor(minutes/60)+'시간 전' : '';
  }
  function showPresence(row) {
    const dot=row.querySelector('.presence-dot');
    if(!dot)return;
    const state=presenceById.get(row.dataset.presencePerson);
    const status=state?.status;
    const active=status==='active';
    const time=row.querySelector('.presence-time');
    const inactive=Boolean(time && (status==='inactive' || status==='away'));
    dot.hidden=!active && !inactive;
    dot.classList.toggle('is-inactive',inactive);
    dot.title=active?'활동 중':status==='away'?'자리 비움':'비활성';
    const lastActivity=state?.service?'마지막 활동':'마지막 접속';
    if(time) {
      time.textContent=state?.elapsed || '';
      time.title=lastActivity;
      time.hidden=!time.textContent;
    }
    const description=row.querySelector('input[type=checkbox]') || row;
    if(active)description.setAttribute('aria-description','활동 중');
    else if(time && !time.hidden)description.setAttribute('aria-description',lastActivity+' '+time.textContent);
    else if(inactive)description.setAttribute('aria-description',dot.title);
    else description.removeAttribute('aria-description');
  }
  function updatePresence(people=[]) {
    presenceById=new Map(people.map(p=>[p.id,{status:p.away?'away':p.presence,service:p.service===true,elapsed:elapsedLabel(p)}]));
    document.querySelectorAll(presenceSelector).forEach(showPresence);
  }
  function invalidatePresence() {
    directoryRead=null;lastRead=0;updatePresence();
  }
  // Share a single authenticated read. Only display state is retained between refreshes.
  function profiles() {
    if(directoryRead)return directoryRead;
    const own=epoch;
    lastRead=Date.now();
    // Read after this tab's heartbeat so a returning user sees their current status.
    const read=Promise.resolve(heartbeatWrite).catch(()=>{}).then(()=>{
      return own===epoch ? hooks.api(endpoint) : {people:[]};
    }).then(data=>{
      if(own===epoch && directoryRead===read) {
        updatePresence(data.people);
        const profile=data.people.find(p=>p.service===true);
        if(service?.id!==profile?.id || service?.name!==profile?.name) {
          service=profile?{id:profile.id,name:profile.name}:null;
          hooks.refreshDirectContacts?.();
        }
      }
      return data;
    }).catch(error=>{
      if(own===epoch && directoryRead===read)updatePresence();
      throw error;
    }).finally(()=>{if(directoryRead===read)directoryRead=null;});
    directoryRead=read;
    return read;
  }
  function refreshPresence(force=false) {
    if(!staff || document.hidden || navigator.onLine===false || directoryRead ||
        (!force && Date.now()-lastRead<30000) || !document.querySelector(presenceSelector))return;
    const own=epoch;
    void profiles().catch(error=>{if(own===epoch)hooks.authError?.(error);});
  }
  function attachPresence(row,person) {
    if(!person?.id || row.dataset.presencePerson)return;
    row.dataset.presencePerson=person.id;
    const dot=make('span','presence-dot');
    dot.title='활동 중';dot.setAttribute('aria-hidden','true');
    (row.querySelector('.nav-avatar,.avatar') || row).append(dot);
    const name=row.querySelector('.nav-name');
    if(name && row.classList.contains('nav-item')) {
      const time=make('span','presence-time');
      time.title='마지막 접속';time.setAttribute('aria-hidden','true');
      name.after(time);
    }
    showPresence(row);
    if(refreshQueued)return;
    refreshQueued=true;
    queueMicrotask(()=>{refreshQueued=false;refreshPresence();});
  }
  function make(tag,css,text) {
    const item=document.createElement(tag); if(css)item.className=css;
    if(text!==undefined)item.textContent=text; return item;
  }
  function button(text,run,css='secondary') {
    const b=make('button',css,text); b.type='button'; b.addEventListener('click',run); return b;
  }
  function label(text,input) { const node=make('label','field'); node.append(make('span','field-label',text),input); return node; }
  function live(open) { return staff?.canManageStaff===true && view===open && open.epoch===epoch && open.modal.current(); }
  function timezone() { try{return Intl.DateTimeFormat().resolvedOptions().timeZone||null;}catch{return null;} }
  async function heartbeat(force=false) {
    const own=epoch, now=Date.now();
    if (!staff || document.hidden || navigator.onLine===false || heartbeatWrite || now-activity>300000 || (!force&&now-lastBeat<30000)) return;
    lastBeat=now;
    try {
      heartbeatWrite=hooks.api(endpoint,{action:'heartbeat',time_zone:timezone()});
      await heartbeatWrite;
    } catch(error) {
      if (epoch===own) hooks.authError?.(error);
    } finally {if(epoch===own)heartbeatWrite=null;}
  }
  function personCard(person,open) {
    const line=make('li','directory-person'), text=make('div','directory-person-info');
    line.dataset.person=person.id;
    const name=make('div','directory-person-name');
    name.append(make('strong','',person.name));
    const self=person.id===staff.id;
    if(self)name.append(make('span','directory-secondary','나'));
    const presence=person.presence==='active'?'활동 중':person.presence==='away'?'자리 비움':'활동 표시 없음';
    name.append(make('span','directory-presence '+(person.presence==='active'?'is-active':''),presence));
    text.append(name);
    const details=[person.title,person.local_time?'현지 '+person.local_time:''].filter(Boolean);
    if(details.length)text.append(make('p','directory-secondary',details.join(' · ')));
    if(person.emoji||person.status)text.append(make('p','directory-status',[person.emoji,person.status].filter(Boolean).join(' ')));
    const actions=make('div','directory-actions');
    if(!self) {
      const dm=button('메시지',async()=>{
        if(!live(open)||open.editor)return;
        const target=hooks.getPeople?.()?.find(p=>p.id===person.id)||{id:person.id,name:person.name};
        dm.disabled=true;try{await hooks.startDirect(target);}finally{if(live(open))dm.disabled=false;}
      });
      dm.setAttribute('aria-label',person.name+'에게 개인 메시지'); actions.append(dm);
    }
    if (Number.isInteger(person.revision)) {
      const edit=button('프로필 수정',()=>editProfile(open,person,edit),'secondary directory-edit');
      edit.setAttribute('aria-label',person.name+' 프로필 수정'); actions.append(edit);
    }
    line.append(text,actions);
    return line;
  }
  function paint(open) {
    if(!live(open)||open.editor)return;
    const current=document.activeElement;
    const active=current.closest('.directory-person')?.dataset.person;
    const needle=open.search.value.trim().toLocaleLowerCase();
    const visible=open.people.filter(p=>[p.name,p.title,p.status].some(value=>(value||'').toLocaleLowerCase().includes(needle)));
    open.list.replaceChildren(...visible.map(person=>personCard(person,open)));
    if(active) {
      const row=[...open.list.children].find(n=>n.dataset.person===active);
      (row?.querySelector(current.matches('.directory-edit')?'.directory-edit':'button')||open.search).focus({preventScroll:true});
    }
    open.info.textContent=visible.length ? '' : '일치하는 팀원이 없습니다.';
  }
  async function load(open) {
    if(!live(open)||open.read||open.editor)return;
    const read=Symbol();
    open.read=read;
    try {
      const data=await profiles();
      if(!live(open)||open.read!==read||open.editor)return;
      const people=new Map(data.people.filter(person=>!person.service).map(person=>[person.id,person]));
      for(const person of hooks.getPeople?.()||[]) {
        if (!people.has(person.id)) people.set(person.id,{id:person.id,name:person.name});
      }
      open.people=[...people.values()];
      paint(open);
    } catch(error) {
      if(!live(open)||open.read!==read||hooks.authError?.(error))return;
      open.info.textContent='팀원 정보를 불러오지 못했습니다. ';
      open.info.append(button('다시 시도',()=>load(open)));
    } finally {if(open.read===read)open.read=null;}
  }
  function fileSize(bytes) {
    const [scale, unit]=bytes>=1e9?[1e9,'GB']:bytes>=1e6?[1e6,'MB']:bytes>=1e3?[1e3,'KB']:[1,'B'];
    return (bytes/scale).toLocaleString('ko-KR',{maximumFractionDigits:2})+' '+unit;
  }
  function storagePanel(open) {
    const panel=make('section','directory-storage'), heading=make('div','directory-storage-heading');
    const status=make('div','directory-storage-status'), refresh=button('새로고침',loadUsage,'directory-storage-refresh');
    refresh.setAttribute('aria-label','파일 저장 공간 새로고침');
    status.setAttribute('role','status');
    heading.append(make('h3','','파일 저장 공간'),refresh);
    panel.append(heading,status);
    async function loadUsage() {
      if(!live(open)||refresh.disabled)return;
      refresh.disabled=true;
      status.textContent='사용량을 불러오는 중…';
      try {
        const {erp_files,erp_bytes,stored_files,stored_bytes,storage_bytes,quota_bytes}=await hooks.api('storage-usage');
        if(!live(open))return;
        if(![erp_files,erp_bytes,stored_files,stored_bytes,storage_bytes,quota_bytes].every(n=>Number.isSafeInteger(n)&&n>=0)||!quota_bytes)throw Error();
        const totals=make('p','directory-storage-totals');
        const remaining=quota_bytes-storage_bytes;
        totals.append(make('span','','전체 '+fileSize(quota_bytes)+' 중 '+fileSize(storage_bytes)+' 사용'),
          make('strong','',fileSize(Math.abs(remaining))+(remaining<0?' 초과':' 남음')));
        status.replaceChildren(totals,make('p','directory-secondary','ERP 첨부파일 '+erp_files.toLocaleString('ko-KR')+'개 · '+fileSize(erp_bytes)));
        if(stored_files!==erp_files||stored_bytes!==erp_bytes) {
          status.append(make('p','directory-secondary','저장소 이전 완료 '+stored_files.toLocaleString('ko-KR')+'개 · '+fileSize(stored_bytes)));
        }
      } catch(error) {
        if(!live(open)||hooks.authError?.(error))return;
        if(error.status===403){panel.remove();return;}
        status.textContent='사용량을 불러오지 못했습니다. 새로고침해 주세요.';
      } finally {if(live(open))refresh.disabled=false;}
    }
    void loadUsage();
    return panel;
  }
  function mount(modal) {
    if(staff?.canManageStaff!==true||!modal.current())return false;
    const panel=make('section','directory-panel'), overview=make('div','directory-overview');
    const search=make('input',''); search.type='search'; search.placeholder='이름, 직책, 상태 검색'; search.setAttribute('aria-label','팀원 검색');
    const list=make('ul','directory-list'); list.setAttribute('aria-label','승인된 팀원');
    const info=make('p','search-status','팀원을 불러오는 중…'); info.setAttribute('role','status');
    const open={modal,panel,overview,search,list,info,epoch,people:[],editor:null,read:null}; view=open;
    overview.append(storagePanel(open),search,info,list); panel.append(overview); modal.body.append(panel);
    search.addEventListener('input',()=>paint(open)); search.focus(); void load(open);
    return true;
  }
  function input(name,value,max) {
    const f=make('input','');f.type='text';f.name=name;f.value=value||'';f.maxLength=max;return f;
  }
  function editProfile(open,person,trigger) {
    if(!live(open)||open.editor||!Number.isInteger(person.revision)||!open.people.includes(person))return;
    // Discard an outstanding list read so it cannot replace a newer edit.
    open.read=null;
    const form=make('form','dialog-form directory-editor');
    open.editor=form;
    const current=()=>live(open)&&open.editor===form;
    const title=input('title',person.title,80), emoji=input('emoji',person.emoji,32), status=input('status',person.status,120);
    title.placeholder='직책 입력'; emoji.placeholder='☕'; status.placeholder='면담 중';
    const expiry=make('select',''); expiry.name='expiry';
    const hasExpiry=person.status_until && new Date(person.status_until)>new Date();
    const options=[...(hasExpiry?[[-1,'기존 종료 시각 유지']]:[]),[0,'직접 해제할 때까지'],[30,'30분 후'],[60,'1시간 후'],[240,'4시간 후'],[1440,'24시간 후'],[10080,'7일 후']];
    for(const [minutes,caption] of options){const o=make('option','',caption);o.value=String(minutes);expiry.append(o);}
    const away=make('input','');away.type='checkbox';away.name='away';away.checked=Boolean(person.away);
    const awayLabel=make('label','directory-away');awayLabel.append(away,document.createTextNode('자리 비움으로 표시'));
    const actions=make('div','dialog-actions'), save=make('button','primary','저장');save.type='submit';
    const back=button('취소',finish); actions.append(back,save);
    const fields=make('div','directory-status-fields');
    fields.append(label('이모지',emoji),label('상태 메시지',status));
    const error=make('p','dialog-error');error.setAttribute('role','alert');
    form.append(make('h3','',person.name+' 프로필 수정'),label('직책',title),fields,label('상태 자동 해제',expiry),awayLabel,error,actions);
    open.overview.hidden=true;open.panel.append(form);title.focus();
    function finish() {
      if(!current())return;
      open.editor=null;form.remove();open.overview.hidden=false;trigger.focus({preventScroll:true});
      void load(open);
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault(); if(!current()||save.disabled)return;
      for(const control of form.elements)control.disabled=true;
      error.textContent='';
      let stale=false;
      try {
        await hooks.api(endpoint,{action:'save',staff_id:person.id,title:title.value.trim(),emoji:emoji.value.trim(),
          status:status.value.trim(),expiry:Number(expiry.value),away:away.checked,revision:person.revision});
        if(current()){
          if(person.id===staff.id)void heartbeat(true);
          directoryRead=null;
          hooks.notify?.(person.name+' 프로필을 저장했습니다.');finish();
        }
      } catch(e) {
        if(!current()||hooks.authError?.(e))return;
        stale=[403,404,409].includes(e.status);
        error.textContent=e.status===409?'다른 창에서 프로필을 변경했습니다. 팀원 목록으로 돌아가 최신 내용을 확인해 주세요.':
          stale?'팀원 또는 관리 권한이 변경되었습니다. 팀원 목록을 확인해 주세요.':
          e.status===400?'직책과 상태 메시지의 길이를 확인하고 이모지는 한 개만 입력해 주세요.':'프로필을 저장하지 못했습니다. 다시 시도해 주세요.';
        if(stale)back.textContent='팀원 목록';
      } finally {
        if(current()){
          for(const control of form.elements)control.disabled=false;
          save.disabled=stale;
        }
      }
    });
  }
  function init(options) {
    if(hooks)return;
    hooks=options;
    const mark=()=>{
      activity=Date.now();
      // Publish a return from idle on the first interaction, without waiting for the next poll.
      if (activity-lastBeat>60000) void heartbeat();
    };
    document.addEventListener('pointerdown',mark,{passive:true});document.addEventListener('keydown',mark,{passive:true});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){invalidatePresence();return;}
      mark();void heartbeat();if(view)void load(view);refreshPresence();
    });
    window.addEventListener('offline',invalidatePresence);
    window.addEventListener('online',()=>{void heartbeat();refreshPresence(true);});
  }
  function configure(enabled,person) {
    if(!hooks)return;
    const next=enabled&&person?.id?person:null;
    if(staff?.id===next?.id&&staff?.sessionMarker===next?.sessionMarker&&staff?.canManageStaff===next?.canManageStaff)return;
    if(view?.modal.current()){
      view.modal.body.replaceChildren();view.modal.body.closest('dialog')?.close();
    }
    epoch++;clearInterval(timer);timer=null;view=null;staff=next;lastBeat=0;heartbeatWrite=null;service=null;
    invalidatePresence();
    if(!staff)return;
    activity=Date.now();void heartbeat();
    queueMicrotask(()=>refreshPresence());
    timer=setInterval(()=>{
      if(document.hidden)return;
      void heartbeat();
      if(view){if(live(view))void load(view);else view=null;}
      refreshPresence();
    },35000);
  }
  window.MessengerTeamDirectory=Object.freeze({init,configure,mount,attachPresence,serviceContact:()=>service});
})();
