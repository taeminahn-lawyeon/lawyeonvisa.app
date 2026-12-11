(() => {
  'use strict';
  const panel = document.getElementById('channel-work-panel');
  const dateTime = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',dateStyle:'medium',timeStyle:'short'});
  const drafts = new Map();
  let app, channel, session, enabled = false, state = null;
  function node(tag, css, text) {
    const el = document.createElement(tag);
    if (css) el.className = css;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(title, css, run) {
    const el = node('button', css, title);
    el.type = 'button'; el.addEventListener('click', run);
    return el;
  }
  function field(title, input) {
    const label = node('label','work-field');
    label.append(node('span','',title),input); return label;
  }
  function context(active, marker, allowed) {
    if (session !== marker || !allowed) drafts.clear();
    const changed = channel?.id !== active?.id || session !== marker || !allowed;
    const lostWrite = channel?.can_post !== false && active?.can_post === false;
    channel = active; session = marker; enabled = Boolean(allowed && active);
    if (changed) show(null);
    else if (lostWrite && state) {
      drafts.delete(state.key); paint(state);
    }
  }
  function show(name) {
    if (!panel) return;
    if (!enabled || !name) { state = null; panel.replaceChildren(); panel.hidden = true; panel.removeAttribute('aria-busy'); return; }
    const s = {name, channel:channel.id, key:channel.id+'/'+name, marker:session,
      data:null,next:null,pages:0,readId:0,reading:false,action:false,error:''};
    state = s;
    panel.hidden = false; panel.setAttribute('aria-labelledby','tab-'+name);
    panel.scrollTop = 0;
    paint(s); void read(s);
  }
  function current(s) { return s === state && s.marker === session && s.channel === channel?.id; }
  function writable(s) { return current(s) && enabled && channel.can_post !== false; }
  function person(id) { return channel?.members?.find(member => member.id === id)?.name; }
  function setError(s, error) {
    if (!current(s) || app.authError(error)) return;
    if (error.status === 403 || error.status === 404) {
      // Never present cached room data after the server revokes read access.
      s.data = null; s.next = null; drafts.delete(s.key);
    }
    s.error = error.message;
    paint(s);
  }
  async function read(s, append = false, quiet = false) {
    if (!current(s) || s.reading || s.action || (append && !s.next)) return;
    const readId = ++s.readId; s.reading = true;
    if (!quiet) panel.setAttribute('aria-busy','true');
    try {
      const data = await app.api(app.path('channel-work',{channel:s.channel,view:s.name,...(append ? s.next : {})}));
      if (!current(s) || s.readId !== readId) return;
      const first = s.data === null;
      const incoming = s.name === 'canvas' ? data.canvas : data.tasks;
      const content = append ? [...s.data,...incoming.filter(row => !s.data.some(old => old.id === row.id))] : incoming;
      const changed = JSON.stringify([s.data,s.next]) !== JSON.stringify([content,data.next || null]);
      const hadError = Boolean(s.error);
      s.data = content; s.next = data.next || null; s.pages = append ? s.pages+1 : 1;
      s.error = '';
      if (first || hadError || (changed && (!quiet || !drafts.has(s.key)))) paint(s);
    } catch (err) { if (s.readId === readId) setError(s,err); }
    finally { if (current(s) && s.readId === readId) { s.reading = false; panel.removeAttribute('aria-busy'); } }
  }
  function refresh() {
    const s = state;
    if (s && !s.error && !drafts.has(s.key) && s.pages <= 1 && panel.scrollTop < 60) return read(s,false,true);
  }
  function markdown(text) {
    const block = node('div','work-canvas-text message-body');
    if (window.MessengerFormatting) window.MessengerFormatting.render(block,text,app.linkText);
    else block.textContent = text;
    return block;
  }
  function titlebar(title, action) {
    const header = node('header','work-heading');
    header.append(node('h2','',title));
    if (action) header.append(action);
    return header;
  }
  function setDraft(s, value) {
    drafts.set(s.key,value); s.error = ''; paint(s);
    panel.querySelector('[data-first-field]')?.focus();
  }
  function cancel(s) { drafts.delete(s.key); s.error=''; paint(s); panel.querySelector('.work-heading button')?.focus(); }
  function controls(s, draft, form, label) {
    const row = node('div','work-actions');
    const cancelButton = button('취소','secondary',() => cancel(s));
    const save = node('button','primary',label); save.type='submit';
    row.append(cancelButton,save);
    if (draft.pending) for (const input of form.elements) input.disabled = true;
    cancelButton.disabled = save.disabled = Boolean(draft.pending);
    form.append(row);
    form.addEventListener('keydown',event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); if (!draft.pending) cancel(s); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault(); if (!draft.pending) form.requestSubmit(save);
      }
    });
    return save;
  }
  function persist(s, draft, payload, fieldName) {
    if (!writable(s) || draft.pending) return;
    draft.pending = true; s.action = true; s.readId++; s.reading = false;
    const currentForm = panel.querySelector('.work-editor');
    if (currentForm) for (const control of currentForm.elements) control.disabled = true;
    panel.setAttribute('aria-busy','true');
    return app.api(app.path('channel-work',{channel:s.channel}),payload).then(result => {
      if (s.marker !== session) return;
      const latest = result[fieldName];
      if (!latest) throw new Error('서버의 저장 결과를 확인하지 못했습니다.');
      if (latest.conflict) { draft.remote = latest; }
      else if (drafts.get(s.key) === draft) {
        drafts.delete(s.key);
      }
      if (!current(s)) return;
      s.error = '';
      if (fieldName === 'canvas') s.data = latest;
      else updateTask(s,latest);
      if (!latest.conflict) app.notify(fieldName==='canvas' ? '캔버스를 저장했습니다.' : '업무를 저장했습니다.');
    }).catch(err => {
      if (current(s) && !app.authError(err)) s.error = err.message;
    }).finally(() => {
      draft.pending = false; s.action = false;
      if (current(s)) {
        panel.removeAttribute('aria-busy'); paint(s);
        const focus = drafts.has(s.key) ? panel.querySelector('[data-first-field]') : panel.querySelector('.work-heading button');
        focus?.focus({preventScroll:true});
      } else if (state?.key === s.key && state.marker === s.marker) {
        paint(state); void read(state);
      }
    });
  }
  function canvas(s, draft) {
    panel.append(titlebar('캔버스',writable(s) && !draft ? button(s.data.body ? '편집' : '작성','secondary',() =>
      setDraft(s,{body:s.data.body,version:s.data.version})) : null));
    if (!draft) {
      if (s.data.body) panel.append(markdown(s.data.body));
      else panel.append(node('p','work-empty','아직 작성된 캔버스가 없습니다.'));
      if (s.data.updated_at) {
        const meta = [person(s.data.updated_by),dateTime.format(new Date(s.data.updated_at))].filter(Boolean).join(' · ');
        panel.append(node('p','work-meta','마지막 수정 · '+meta));
      }
      return;
    }
    const form = node('form','work-editor');
    const input = node('textarea','work-note-input');
    input.value = draft.body; input.rows=12;
    input.setAttribute('data-first-field',''); input.setAttribute('aria-label','캔버스 내용');
    input.addEventListener('input',() => { draft.body = input.value; });
    if (draft.remote) {
      const conflict=node('section','work-conflict');
      conflict.append(node('strong','','다른 팀원이 캔버스를 먼저 수정했습니다.'),
        node('p','','아래에 최신 저장본과 내 편집본을 함께 표시합니다.'));
      const details=node('details'); details.open=true;
      details.append(node('summary','','최신 저장본'),markdown(draft.remote.body));
      conflict.append(details); form.append(conflict);
    }
    form.append(field(draft.remote ? '내 편집본' : '내용',input));
    const save=controls(s,draft,form,draft.remote ? '최신본에 내 편집본 저장' : '저장');
    form.addEventListener('submit',event => {
      event.preventDefault(); if (save.disabled) return;
      if ([...input.value].length>20000) { input.setCustomValidity('캔버스는 20,000자까지 입력할 수 있습니다.'); input.reportValidity(); return; }
      void persist(s,draft,{action:'save-canvas',body:input.value,version:draft.remote?.version ?? draft.version},'canvas');
    });
    input.addEventListener('input',()=>input.setCustomValidity(''));
    panel.append(form);
  }
  function updateTask(s, latest) {
    if (!Array.isArray(s.data)) return;
    const index = s.data.findIndex(row=>row.id===latest.id);
    if (latest.deleted) { if (index>=0) s.data.splice(index,1); }
    else if (index<0) s.data.unshift(latest);
    else s.data[index] = latest;
  }
  function taskMeta(task) {
    return [task.assignee_id ? (person(task.assignee_id)||'이전 담당자') : '',task.due_date ? '기한 '+task.due_date : ''].filter(Boolean).join(' · ');
  }
  function editTask(s, row) {
    setDraft(s,row ? {id:row.id,version:row.version,title:row.title,assignee_id:row.assignee_id,due_date:row.due_date,completed:row.completed}
      : {request_id:crypto.randomUUID(),title:'',assignee_id:null,due_date:null,completed:false});
  }
  function taskForm(s, draft) {
    const form = node('form','work-editor');
    if (draft.remote) {
      const conflict = node('section','work-conflict');
      if (draft.remote.deleted) {
        conflict.append(node('strong','','이 업무가 삭제되었습니다.'),node('p','','입력한 내용을 새 업무로 저장할 수 있습니다.'));
      } else {
        conflict.append(node('strong','','다른 팀원이 업무를 먼저 변경했습니다.'),
          node('p','','최신 상태 · '+(draft.remote.completed?'완료':'진행 중')+' · '+draft.remote.title),
          node('p','',taskMeta(draft.remote)));
      }
      form.append(conflict);
    }
    const title=node('input'); title.type='text'; title.required=true; title.value=draft.title;
    title.setAttribute('data-first-field',''); title.addEventListener('input',()=>{draft.title=title.value;title.setCustomValidity('');});
    const assigned=node('select');
    assigned.append(new Option('미지정',''));
    for(const member of channel.members || []) assigned.append(new Option(member.name,member.id));
    assigned.value=draft.assignee_id || '';
    assigned.addEventListener('change',()=>{ draft.assignee_id=assigned.value||null; });
    const due=node('input'); due.type='date'; due.value=draft.due_date||'';
    due.max='9999-12-31'; due.addEventListener('input',()=>{draft.due_date=due.value||null;});
    const details=node('div','work-fields');
    details.append(field('담당자',assigned),field('기한',due));
    form.append(field('업무명',title),details);
    const save=controls(s,draft,form,draft.remote?.deleted?'새 업무로 저장':draft.remote?'내 변경 저장':'저장');
    form.addEventListener('submit',event=>{
      event.preventDefault(); if (save.disabled) return;
      const value=title.value.trim();
      if (!value || [...value].length>240) { title.setCustomValidity('업무명은 1~240자로 입력해 주세요.'); title.reportValidity(); return; }
      const fields={title:value,assignee_id:assigned.value||null,due_date:due.value||null};
      const creating = !draft.id || draft.remote?.deleted;
      if (creating && !draft.request_id) draft.request_id=crypto.randomUUID();
      const action=creating?{action:'create-task',request_id:draft.request_id}:
        {action:'update-task',id:draft.id,version:draft.remote?.version??draft.version,completed:draft.remote?.completed??draft.completed};
      void persist(s,draft,{...action,...fields},'task');
    });
    return form;
  }
  async function changeTask(s,row,payload) {
    if (!writable(s) || s.action) return;
    s.action=true; s.readId++; s.reading=false; s.error=''; paint(s);
    try {
      const {task}=await app.api(app.path('channel-work',{channel:s.channel}),payload);
      if(!current(s)) return;
      updateTask(s,task);
      if(task.conflict) s.error=task.deleted ? '이 업무가 이미 삭제되었습니다.' : '다른 팀원이 먼저 수정했습니다. 최신 상태를 확인해 주세요.';
    } catch(err) { if (current(s) && !app.authError(err)) s.error=err.message; }
    finally {
      if(current(s)) {
        s.action=false; panel.removeAttribute('aria-busy'); paint(s);
        const control=[...panel.querySelectorAll('input[data-task-id]')].find(el=>el.dataset.taskId===row.id);
        (control||panel.querySelector('.work-heading button'))?.focus({preventScroll:true});
      }
    }
  }
  function confirmDelete(s,row) {
    const modal=app.beginDialog('업무를 삭제하시겠습니까?');
    const title=node('p','work-delete-title',row.title);
    const buttons=node('div','work-actions');
    const cancelButton=button('취소','secondary',app.closeDialog);
    const remove=button('삭제','message-delete-confirm',()=>{
      if (!modal.current() || !writable(s)) return;
      app.closeDialog(); void changeTask(s,row,{action:'delete-task',id:row.id,version:row.version});
    });
    buttons.append(cancelButton,remove); modal.body.append(title,buttons); cancelButton.focus();
  }
  function taskRow(s,row,busy) {
    const li=node('li','work-task');
    const toggle=node('input'); toggle.type='checkbox'; toggle.checked=row.completed; toggle.disabled=!writable(s)||busy;
    toggle.dataset.taskId=row.id; toggle.setAttribute('aria-label',row.title + (row.completed?' 완료 취소':' 완료'));
    toggle.addEventListener('change',()=>void changeTask(s,row,{action:'update-task',id:row.id,version:row.version,
      title:row.title,assignee_id:row.assignee_id,due_date:row.due_date,completed:toggle.checked}));
    const label=node('div','work-task-label'); label.append(node('span','work-task-title',row.title));
    const meta=taskMeta(row); if(meta) label.append(node('span','work-meta',meta));
    li.append(toggle,label);
    if(writable(s)) {
      const actions=node('div','work-task-actions');
      const edit=button('편집','work-link-button',()=>editTask(s,row)), del=button('삭제','work-link-button',()=>confirmDelete(s,row));
      edit.disabled=del.disabled=busy;
      edit.setAttribute('aria-label',row.title+' 편집'); del.setAttribute('aria-label',row.title+' 삭제');
      actions.append(edit,del); li.append(actions);
    }
    return li;
  }
  function tasks(s,draft) {
    const add = writable(s)&&!draft ? button('업무 추가','secondary',()=>editTask(s)) : null;
    if(add) add.disabled=s.action;
    panel.append(titlebar('업무 목록',add));
    if(draft) panel.append(taskForm(s,draft));
    if(!s.data.length && !draft) panel.append(node('p','work-empty','등록된 업무가 없습니다.'));
    for(const done of [false,true]){
      const rows=s.data.filter(row=>row.completed===done);
      if(!rows.length) continue;
      const group=node('section','work-task-group');
      group.append(node('h3','',done?'완료':'진행 중'));
      const list=node('ul','work-task-list'); rows.forEach(row=>list.append(taskRow(s,row,Boolean(draft)||s.action)));
      group.append(list);panel.append(group);
    }
    if(s.next) {
      const more=button('더 보기','history-button',()=>void read(s,true));
      more.disabled=Boolean(draft)||s.action; panel.append(more);
    }
  }
  function paint(s) {
    if(!current(s)) return;
    panel.replaceChildren();
    window.MessengerWorkItems?.launchers(panel,channel,s.name);
    const draft=writable(s)?drafts.get(s.key):null;
    if(s.error) {
      const warning=node('p','work-error',s.error); warning.setAttribute('role','alert'); panel.append(warning);
      if(!draft) panel.append(button('새로고침','work-link-button',()=>void read(s)));
    }
    if(s.data===null) {
      if(!s.error) { const wait=node('p','work-meta','불러오는 중…');wait.setAttribute('role','status');panel.append(wait); }
    } else if(s.name==='canvas') canvas(s,draft);
    else tasks(s,draft);
  }
  function forgetChannel(id) {
    drafts.delete(id+'/canvas'); drafts.delete(id+'/tasks');
    if (state?.channel === id) show(null);
  }
  window.ChannelWork = {init(hooks){app=hooks;},context,show,refresh,forgetChannel,
    hasDrafts: () => drafts.size > 0 || Boolean(state?.action)};
})();
