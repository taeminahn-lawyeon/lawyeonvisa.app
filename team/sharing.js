(() => {
  'use strict';
  let app, active = false;
  function node(tag, cls, value) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (value !== undefined) element.textContent = value;
    return element;
  }
  function button(label, action, cls = 'secondary') {
    const result = node('button',cls,label);
    result.type='button'; result.addEventListener('click',action); return result;
  }
  function labelled(label, field) {
    const outer = node('label','field'); outer.append(node('span','field-label',label), field); return outer;
  }
  function operation(title, submitLabel, onSubmit) {
    const session = app.getSession(), modal = app.beginDialog(title);
    const form = node('form','sharing-form');
    const error = node('p','dialog-error');
    error.setAttribute('role','alert');
    const footer = node('div','dialog-actions');
    const cancel = button('취소', () => app.closeDialog());
    const submit = node('button','primary',submitLabel); submit.type='submit'; submit.disabled=true;
    footer.append(cancel,submit); form.append(error,footer); modal.body.append(form);
    const current = () => active && session === app.getSession() && modal.current();
    let busy = false;
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (busy || submit.disabled || !current()) return;
      busy = true; submit.disabled = true; error.textContent='';
      const fields = [...form.querySelectorAll('input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')];
      for (const field of fields) field.disabled=true;
      try { await onSubmit(modal,current); }
      catch(e) { if (current() && !app.authError(e)) error.textContent=e.message; }
      finally {
        busy=false;
        if (current()) { for (const field of fields) field.disabled=false; submit.disabled=false; }
      }
    });
    return {form,submit};
  }
  function groupDialog(getPeople, singleOnly = new Set()) {
    if (!active) return false;
    const chosen = new Set();
    const {form,submit} = operation('새 개인 메시지','대화 열기',async (modal,current) => {
      if (!chosen.size || chosen.size>8) return;
      const result = await app.api('sharing',{action:'direct',recipients:[...chosen]});
      if (current()) await app.enterCreated(result.id,modal);
    });
    const search = node('input'); search.type='search'; search.placeholder='이름으로 찾기';
    const choices = node('fieldset','sharing-people'); choices.append(node('legend','field-label','받는 사람'));
    const list = node('div','picker-list'), count = node('span','search-status');
    count.setAttribute('role','status');
    choices.append(search,list,count); search.setAttribute('aria-label','팀원 검색');
    function draw() {
      const people=getPeople();
      for (const id of chosen) if (!people.some(p=>p.id===id)) chosen.delete(id);
      const value = search.value.trim().toLocaleLowerCase();
      const matches = people.filter(p=>p.name.toLocaleLowerCase().includes(value));
      const exclusive = [...chosen].some(id => singleOnly.has(id));
      list.replaceChildren();
      for (const person of matches) {
        const option = node('label','member-choice'), check = node('input');
        check.type='checkbox'; check.checked=chosen.has(person.id);
        check.disabled=!check.checked && (chosen.size>=8 || exclusive || (chosen.size>0 && singleOnly.has(person.id)));
        check.addEventListener('change',()=>{
          if (check.checked) chosen.add(person.id); else chosen.delete(person.id);
          draw(); list.querySelectorAll('input')[matches.indexOf(person)]?.focus();
        });
        option.append(check,node('span','',person.name));
        window.MessengerTeamDirectory?.attachPresence?.(option,person);
        list.append(option);
      }
      if (!matches.length) list.append(node('p','search-status','일치하는 팀원이 없습니다.'));
      count.textContent = chosen.size ? [...chosen].map(id=>people.find(p=>p.id===id)?.name).filter(Boolean).join(', ') : '';
      submit.disabled=!chosen.size;
    }
    list.dataset.directContacts=''; list.addEventListener('contactschange',draw);
    search.addEventListener('input',draw); form.prepend(choices); draw(); search.focus();
    return true;
  }
  function forward(row,channel) {
    if (!active || !row || row.deleted_at || !channel) return;
    const destination = node('select');
    destination.required=true;
    const empty = node('option','','대화를 선택하세요'); empty.value=''; destination.append(empty);
    function group(label, entries, prefix) {
      if (!entries.length) return;
      const section = node('optgroup'); section.label=label;
      for (const item of entries) {
        const option=node('option','',item.name); option.value=prefix+item.id; section.append(option);
      }
      destination.append(section);
    }
    function loadDestinations() {
      const selected=destination.value;
      const destinations=app.getChannels().filter(c=>c.can_post!==false);
      const directMembers=new Set(destinations.map(c=>app.directRecipient(c)?.id));
      const newDMs=app.getPeople().filter(p=>!directMembers.has(p.id));
      destination.replaceChildren(empty);
      group('채널',destinations.filter(c=>c.kind!=='direct'),'room/');
      group('개인 메시지',destinations.filter(c=>c.kind==='direct'),'room/');
      group('개인 메시지 시작',newDMs,'person/');
      destination.value=selected;
    }
    loadDestinations();
    const comment = node('textarea'); comment.rows=3; comment.maxLength=12000;
    let signature, requestId;
    const {form,submit} = operation('메시지 전달','전달',async (_,current) => {
      if (!destination.value) return;
      const [type,target] = destination.value.split('/');
      const ident = JSON.stringify([destination.value,comment.value.trim()]);
      if (ident !== signature) {signature=ident;requestId=crypto.randomUUID();}
      await app.api('sharing',{action:'forward',source_channel:channel.id,source:row.id,
        [type==='person'?'recipient':'destination']:target,comment:comment.value.trim(),request_id:requestId});
      if (current()) { app.closeDialog(); app.notify('메시지를 전달했습니다.'); }
    });
    const original = node('blockquote','sharing-origin');
    original.dataset.sourceMessage=row.id;
    original.dataset.sourceRoot=row.parent_id || row.id;
    original.append(node('strong','',row.author_name || '팀원'),node('p','',window.MessengerRichText.plainText(row.body) || (row.attachments || []).map(f=>f.name).join(', ')));
    form.prepend(original,labelled('받을 대화',destination),labelled('덧붙일 메시지 (선택)',comment),
      node('p','search-status','원본 대화의 참여자만 전달된 본문과 첨부파일을 열 수 있습니다.'));
    destination.dataset.directContacts='';
    destination.addEventListener('contactschange',()=>{loadDestinations();submit.disabled=!destination.value;});
    destination.addEventListener('change',()=>{submit.disabled=!destination.value;}); destination.focus();
  }
  function preview(content, row) {
    if (!active || row.deleted_at || !row.forwarded) return;
    const source = row.forwarded, card = node('section','forward-preview');
    card.setAttribute('aria-label','전달된 원본 메시지');
    const channel = source.available && !source.deleted_at && app.getChannels().find(c=>c.id===source.channel_id);
    if (!channel) return;
    card.dataset.sourceMessage=source.id;
    card.dataset.sourceRoot=source.root_id || source.parent_id || source.id;
    card.append(node('strong','',source.author_name || '팀원'));
    if (source.body) card.append(node('p','',window.MessengerRichText.plainText(source.body) + (source.truncated ? '…' : '')));
    for (const name of source.files || []) card.append(node('span','forward-file',name));
    card.append(button(channel.name+'에서 원본 열기',()=>app.openOriginal(source.channel_id,source.root_id,source.id),'forward-open'));
    content.append(card);
  }
  window.MessengerSharing={init(hooks){app=hooks;},configure(value){active=value===true;},enabled:()=>active,groupDialog,forward,preview};
})();
