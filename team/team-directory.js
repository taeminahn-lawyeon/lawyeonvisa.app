(() => {
  'use strict';
  const endpoint='team-directory';
  let hooks, entry, staff, epoch=0, timer, view, lastBeat=0, activity=0, beating=false;
  function make(tag,css,text) {
    const item=document.createElement(tag); if(css)item.className=css;
    if(text!==undefined)item.textContent=text; return item;
  }
  function button(text,run,css='secondary') {
    const b=make('button',css,text); b.type='button'; b.addEventListener('click',run); return b;
  }
  function label(text,input) { const node=make('label','field'); node.append(make('span','field-label',text),input); return node; }
  function live(open) { return Boolean(staff && view===open && open.epoch===epoch && open.modal.current()); }
  function timezone() { try{return Intl.DateTimeFormat().resolvedOptions().timeZone||null;}catch{return null;} }
  function note(message,open) { if(live(open))open.info.textContent=message; }
  async function heartbeat(force=false) {
    const own=epoch, now=Date.now();
    if (!staff || document.hidden || beating || now-activity>300000 || (!force&&now-lastBeat<30000)) return;
    lastBeat=now; beating=true;
    try {
      await hooks.api(endpoint,{action:'heartbeat',time_zone:timezone()});
    } catch(error) {
      if (epoch===own) hooks.authError?.(error);
    } finally {if(epoch===own)beating=false;}
  }
  function personCard(person,open) {
    const line=make('li','directory-person'), text=make('div','directory-person-info');
    const title=make('div','directory-person-name');
    title.append(make('strong','',person.name));
    if(person.self)title.append(make('span','directory-secondary','나'));
    const presence=person.presence==='active'?'활동 중':person.presence==='away'?'자리 비움':'활동 표시 없음';
    title.append(make('span','directory-presence '+(person.presence==='active'?'is-active':''),presence));
    text.append(title);
    const details=[person.title,person.local_time?'현지 '+person.local_time:''].filter(Boolean);
    if(details.length)text.append(make('p','directory-secondary',details.join(' · ')));
    if(person.emoji||person.status)text.append(make('p','directory-status',[person.emoji,person.status].filter(Boolean).join(' ')));
    line.append(text);
    if(person.self) {
      const edit=button('내 프로필 수정',()=>editProfile(open,person)); edit.dataset.person=person.id; line.append(edit);
    } else {
      const dm=button('메시지',async()=>{
        if(!live(open))return;
        const target=hooks.getPeople?.()?.find?.(p=>p.id===person.id)||{id:person.id,name:person.name};
        dm.disabled=true;try{await hooks.startDirect(target);}finally{if(live(open))dm.disabled=false;}
      });
      dm.dataset.person=person.id; dm.setAttribute('aria-label',person.name+'에게 개인 메시지'); line.append(dm);
    }
    return line;
  }
  function paint(open) {
    if(!live(open)||open.editing)return;
    const active=document.activeElement?.dataset?.person, needle=open.search.value.trim().toLocaleLowerCase();
    const visible=open.people.filter(p=>[p.name,p.title,p.status].some(value=>(value||'').toLocaleLowerCase().includes(needle)));
    open.list.replaceChildren(...visible.map(person=>personCard(person,open)));
    if(active)[...open.list.querySelectorAll('[data-person]')].find(n=>n.dataset.person===active)?.focus({preventScroll:true});
    open.info.textContent=visible.length ? '' : '일치하는 팀원이 없습니다.';
  }
  async function load(open) {
    if(!live(open)||open.loading||open.editing)return;
    open.loading=true;
    try {
      const data=await hooks.api(endpoint);
      if(live(open)&&!open.editing){open.people=Array.isArray(data.people)?data.people:[];paint(open);}
    } catch(error) {if(live(open)&&!hooks.authError?.(error))note('팀원 정보를 불러오지 못했습니다.',open);}
    finally {open.loading=false;}
  }
  function show() {
    if(!staff)return;
    const modal=hooks.beginDialog('팀원 디렉터리');
    const search=make('input',''); search.type='search'; search.placeholder='이름, 직책, 상태 검색'; search.setAttribute('aria-label','팀원 검색');
    const list=make('ul','directory-list'); list.setAttribute('aria-label','승인된 팀원');
    const info=make('p','search-status','팀원을 불러오는 중…'); info.setAttribute('role','status');
    const open={modal,search,list,info,epoch,people:[],editing:false,loading:false}; view=open;
    modal.body.append(search,info,list);search.addEventListener('input',()=>paint(open));search.focus();void load(open);
  }
  function input(value,max) {const f=make('input','');f.type='text';f.value=value||'';f.maxLength=max;return f;}
  function editProfile(open,me) {
    if(!live(open)||!me.self || me.id!==staff.id)return;
    open.editing=true;
    const form=make('form','dialog-form'), title=input(me.title,80), emoji=input(me.emoji,32), status=input(me.status,120);
    emoji.placeholder='예: ☕'; status.placeholder='예: 면담 중'; const expiry=make('select','');
    const hasExpiry=me.status_until && new Date(me.status_until)>new Date();
    const options=[...(hasExpiry?[[-1,'기존 종료 시각 유지']]:[]),[0,'직접 해제할 때까지'],[30,'30분 후'],[60,'1시간 후'],[240,'4시간 후'],[1440,'24시간 후'],[10080,'7일 후']];
    for(const [minutes,caption] of options){const o=make('option','',caption);o.value=String(minutes);expiry.append(o);}
    const away=make('input','');away.type='checkbox';away.checked=Boolean(me.away);
    const awayLabel=make('label','directory-away');awayLabel.append(away,document.createTextNode('자리 비움으로 표시'));
    const actions=make('div','directory-actions'), save=make('button','primary','저장');save.type='submit';
    const back=button('취소',show);actions.append(save,back);
    const error=make('p','dialog-error');error.setAttribute('role','alert');
    form.append(make('h3','field-label',me.name),label('직책',title),label('상태 이모지',emoji),label('상태 메시지',status),label('상태 자동 해제',expiry),awayLabel,error,actions);
    open.modal.body.replaceChildren(form);title.focus();
    form.addEventListener('submit',async event=>{
      event.preventDefault(); if(!live(open)||save.disabled)return;save.disabled=true;error.textContent='';
      try {
        await hooks.api(endpoint,{action:'save',title:title.value.trim(),emoji:emoji.value.trim(),status:status.value.trim(),
          expiry:Number(expiry.value),away:away.checked,revision:me.revision});
        if(live(open)){activity=Date.now();void heartbeat(true);hooks.notify?.('프로필을 저장했습니다.');show();}
      } catch(e) {
        if(!live(open)||hooks.authError?.(e))return;
        error.textContent=e.status===409?'다른 창에서 프로필이 변경됐습니다. 취소한 뒤 최신 내용을 확인해 주세요.':
          e.status===400?'직책·상태 길이와 이모지 한 개를 확인해 주세요.':'프로필을 저장하지 못했습니다. 다시 시도해 주세요.';
      } finally{if(live(open))save.disabled=false;}
    });
  }
  function init(options) {
    if(entry)return;
    hooks=options;entry=button('팀원 디렉터리',show,'inbox-link');entry.id='team-directory-open';entry.hidden=true;
    const anchor=document.getElementById('inbox-mentions');if(anchor)anchor.after(entry);
    const mark=()=>{activity=Date.now();};
    document.addEventListener('pointerdown',mark,{passive:true});document.addEventListener('keydown',mark,{passive:true});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden){mark();void heartbeat(); if(view)void load(view);}});
  }
  function configure(enabled,person) {
    if(!entry)return;
    const next=enabled&&person?.id?person:null;
    if(staff?.id===next?.id&&staff?.sessionMarker===next?.sessionMarker)return;
    if(view?.modal.current()){
      view.modal.body.replaceChildren();view.modal.body.closest('dialog')?.close();
    }
    epoch++;clearInterval(timer);timer=null;view=null;staff=next;lastBeat=0;beating=false;entry.hidden=!next;
    if(!staff)return;
    activity=Date.now();void heartbeat();
    timer=setInterval(()=>{if(document.hidden)return;void heartbeat();if(view){if(live(view))void load(view);else view=null;}},35000);
  }
  window.MessengerTeamDirectory=Object.freeze({init,configure});
})();
