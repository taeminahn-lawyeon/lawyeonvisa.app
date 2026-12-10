(() => {
  'use strict';
  const time = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'});
  function node(tag, cls, text) {
    const result = document.createElement(tag);
    if (cls) result.className = cls;
    if (text != null) result.textContent = text;
    return result;
  }
  function button(label, click, cls = 'secondary') {
    const control = node('button',cls,label); control.type='button'; control.addEventListener('click',click); return control;
  }
  function field(label, input) {
    const wrapper = node('label','field'); wrapper.append(node('span','field-label',label),input); return wrapper;
  }
  function selector(values, value) {
    const select=node('select');
    for (const [key,label] of values) select.add(new Option(label,key));
    select.value=value; return select;
  }

  function open(app) {
    const channel=app.getChannel();
    if (!channel) return;
    const modal=app.beginDialog(channel.name + ' · 워크플로');
    const route=offset => app.path('workflows',{channel:channel.id,offset});
    const current=() => modal.current() && app.getChannel()?.id === channel.id;
    const message=node('p','dialog-error'); message.setAttribute('role','alert');
    const content=node('div','dialog-fields'), nav=node('div','dialog-actions');
    const listTab=button('워크플로',()=>load('templates')), runsTab=button('실행 기록',()=>load('runs'));
    nav.append(listTab,runsTab); modal.body.append(nav,content,message);
    let generation=0, templates=[], runs=[], next=null, writable=false;

    function showError(err) {
      if (!current() || app.authError?.(err)) return;
      message.textContent=err.status===409?'다른 창에서 워크플로를 변경했습니다. 목록을 열어 최신 설정을 확인해 주세요.':err.message;
    }
    async function load(tab, append=false) {
      const job=++generation;
      message.textContent='';
      if (!append) content.replaceChildren(node('p','search-status','불러오는 중…'));
      try {
        const data=await app.api(route(append?next:0));
        if (!current() || job!==generation) return;
        templates=data.workflows; writable=data.can_create;
        const previous = new Set(append ? runs.map(run => run.id) : []);
        runs=append?[...runs,...data.runs.filter(run => !previous.has(run.id))]:data.runs; next=data.next;
        nav.hidden=false; listTab.setAttribute('aria-pressed',String(tab==='templates')); runsTab.setAttribute('aria-pressed',String(tab==='runs'));
        content.replaceChildren();
        if (tab==='runs') drawRuns(); else drawTemplates();
      } catch (err) {
        if (job!==generation || !current()) return;
        showError(err); content.replaceChildren(button('다시 시도',()=>load(tab)));
      }
    }
    function drawRuns() {
      if (!runs.length) content.append(node('p','search-status','아직 실행 기록이 없습니다.'));
      for (const run of runs) {
        const item=node('div','field');
        item.append(node('strong','',run.template_name),node('span','search-status',
          (run.outcome==='completed'?'완료 · 작업 '+run.outputs.length+'개':run.outcome==='failed'?'실패 · 실행한 작업을 취소했습니다.':'실행 중')+
          ' · '+(run.trigger_type==='manual'?'직접 실행':'메시지 감지')+' · '+run.actor_name+' · '+time.format(new Date(run.created_at))));
        for (const output of run.outputs.filter(o=>o.type==='message')) {
          const link=node('a','','게시한 메시지 열기');
          const url=new URL(location.href); url.search=''; url.hash='';url.searchParams.set('channel',channel.id);url.searchParams.set('thread',output.id);
          link.href=url.href;item.append(link);
        }
        content.append(item);
      }
      if (next!==null) content.append(button('실행 기록 더 보기',()=>load('runs',true)));
    }
    function drawTemplates() {
      if (writable) content.append(button('워크플로 만들기',()=>edit(null),'primary'));
      if (!templates.length) content.append(node('p','search-status','이 대화에 저장한 워크플로가 없습니다.'));
      for (const template of templates) {
        const row=node('div','field'), actions=node('div','dialog-actions');
        row.append(node('strong','',template.name),node('span','search-status',
          (template.trigger==='manual'?'직접 실행':'메시지에 “'+template.phrase+'” 포함')+' · 작업 '+template.steps.length+
          '개 · '+template.owner_name+(template.enabled?'':' · 일시 중지')+(template.owner_can_post?'':' · 작성자 게시 권한 없음')));
        if (writable && template.enabled && template.owner_can_post && template.trigger==='manual') {
          let requestId=null;
          const run=button('실행',async()=>{
            run.disabled=true;message.textContent='';requestId ||= crypto.randomUUID();
            try {
              const data=await app.api(route(),{action:'run',id:template.id,request_id:requestId});
              requestId=null;
              if (current()) {app.notify?.(data.run.outcome==='completed'?'워크플로를 실행했습니다.':'워크플로 실행에 실패했습니다.');await load('runs');}
            } catch(err) {showError(err);} finally {run.disabled=false;}
          });
          actions.append(run);
        }
        if (template.can_edit) actions.append(button('편집',()=>edit(template)));
        row.append(actions);content.append(row);
      }
    }
    function edit(template) {
      const job=++generation;nav.hidden=true;message.textContent='';content.replaceChildren();
      const id=template?.id || crypto.randomUUID(),version=template?.version || 0;
      const form=node('form','dialog-form'),fields=node('div','dialog-fields'),name=node('input');
      name.required=true;name.value=template?.name||'';name.autocomplete='off';
      const trigger=selector([['manual','직접 실행'],['message_contains','메시지에 문구가 포함되면']],template?.trigger || 'manual');
      const phrase=node('input');phrase.value=template?.phrase||'';phrase.maxLength=240;
      const phraseField=field('감지할 문구',phrase);
      const enabled=node('input');enabled.type='checkbox';enabled.checked=template?.enabled??true;
      const active=node('label','member-choice');active.append(enabled,node('span','','이 워크플로 사용'));
      const items=node('div','dialog-fields'), entries=[];
      function step(value={type:'message',text:''}) {
        const row=node('div','field');
        const kind=selector([['message','이 대화에 메시지 게시'],['task','이 대화에 작업 만들기']],value.type);
        const input=node('textarea');input.value=value.text;input.required=true;
        const label=node('span','field-label');
        const wrap=node('label','field');wrap.append(label,input);
        function applyKind() {label.textContent=kind.value==='task'?'작업 제목':'게시할 메시지';input.rows=kind.value==='task'?2:3;}
        const entry={row,kind,input};
        entries.push(entry);kind.addEventListener('change',applyKind);applyKind();
        function move(delta) {
          const i=entries.indexOf(entry), next=i+delta;
          if (next<0 || next>=entries.length) return;
          const adjacent=entries[next];entries[i]=adjacent;entries[next]=entry;
          if(delta<0) adjacent.row.before(row); else adjacent.row.after(row);
          refreshSteps();kind.focus();
        }
        entry.up=button('위로',()=>move(-1));entry.down=button('아래로',()=>move(1));
        entry.remove=button('이 단계 제거',()=>{const idx=entries.indexOf(entry);entries.splice(idx,1);row.remove();refreshSteps();});
        const controls=node('div','dialog-actions');controls.append(entry.up,entry.down,entry.remove);
        row.append(field('실행할 작업',kind),wrap,controls);items.append(row);
      }
      const add=button('단계 추가',()=>{step();refreshSteps();entries.at(-1).kind.focus();});
      function refreshSteps() {
        add.disabled=entries.length>=5;
        entries.forEach((entry,i)=>{entry.up.disabled=i===0;entry.down.disabled=i===entries.length-1;entry.remove.disabled=entries.length===1;});
      }
      (template?.steps || [{type:'message',text:''}]).forEach(step);refreshSteps();
      function applyTrigger() {phraseField.hidden=trigger.value==='manual';phrase.required=!phraseField.hidden;}
      trigger.addEventListener('change',applyTrigger);applyTrigger();
      fields.append(field('워크플로 이름',name),field('시작 조건',trigger),phraseField,items,add,active);
      const actions=node('div','dialog-actions'),save=node('button','primary','저장');save.type='submit';
      const back=button('목록',()=>load('templates'));actions.append(back,save);
      if(template) {
        const remove=button('워크플로 삭제',()=>{
          const confirmation=node('div','dialog-fields');
          confirmation.append(node('p','','“'+template.name+'” 워크플로를 삭제할까요? 이후 자동 실행이 중지되고 실행 기록은 보관됩니다.'));
          const yes=button('삭제',async()=>{
            yes.disabled=true;
            try{await app.api(route(),{action:'delete',id,version});if(current() && generation===job)await load('templates');}
            catch(err){showError(err);}finally{yes.disabled=false;}
          },'message-delete-confirm');
          const cancel=button('취소',()=>{confirmation.remove();form.hidden=false;remove.focus();});
          confirmation.append(cancel,yes);form.hidden=true;content.append(confirmation);cancel.focus();
        });
        actions.prepend(remove);
      }
      form.append(fields,actions);content.append(form);name.focus();
      form.addEventListener('submit',async e=>{
        e.preventDefault();if(save.disabled)return;save.disabled=true;message.textContent='';
        try{
          await app.api(route(),{action:'save',id,version,name:name.value,trigger:trigger.value,
            phrase:trigger.value==='manual'?null:phrase.value,enabled:enabled.checked,
            steps:entries.map(({kind,input})=>({type:kind.value,text:input.value}))});
          if(current() && generation===job){app.notify?.('워크플로를 저장했습니다.');await load('templates');}
        } catch(err){showError(err);}finally{save.disabled=false;}
      });
    }
    void load('templates');
  }
  window.MessengerWorkflows=Object.freeze({open});
})();
