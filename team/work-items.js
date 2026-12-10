(() => {
  'use strict';
  const labels={document:'문서',list:'목록',view:'보기',field:'필드',comment:'댓글'};
  const types={text:'텍스트',number:'숫자',date:'날짜',checkbox:'체크박스'};
  const statuses={all:'전체',open:'진행 중',done:'완료'};
  const orders={created:'등록 순',due:'기한 순',title:'업무명 순'};
  const assignees={all:'전체',me:'내 담당',unassigned:'미지정'};
  let app;
  function el(tag,cls,value) {
    const n=document.createElement(tag); if(cls)n.className=cls;
    if(value!=null)n.textContent=value;return n;
  }
  function button(label,run,cls='secondary') {
    const b=el('button',cls,label);b.type='button';b.addEventListener('click',run);return b;
  }
  function field(label,input) {const n=el('label','work-field');n.append(el('span','',label),input);return n;}
  function pick(options,value='') {
    const s=el('select');for(const [id,name] of options)s.add(new Option(name,id));s.value=value;return s;
  }
  function tools(...buttons){const n=el('div','work-item-tools');n.append(...buttons);return n;}
  function formatted(text) {
    const n=el('div','message-body work-canvas-text');
    if(window.MessengerFormatting)window.MessengerFormatting.render(n,text,app.linkText);else n.textContent=text;return n;
  }
  function launchers(container,channel,view) {
    if(!app || !channel || !app.enabled?.()) return;
    const docs=view==='canvas';
    const control=button(docs?'문서 목록':'업무 표',()=>{
      const modal=app.beginDialog(docs?'채널 문서':'업무 표');
      const s={modal,room:channel,seq:0,list:'',saved:''};
      if(docs)void documents(s);else void board(s);
    });
    container.append(control);
  }
  function path(s,params={}) {return app.path('work-items',{channel:s.room.id,...params});}
  function read(s,params){return app.api(path(s,params));}
  function write(s,payload){return app.api(path(s),payload).then(data=>data.item);}
  function valid(s,v){return s.modal.current()&&s.seq===v;}
  function reset(s,title) {
    s.seq++;const body=s.modal.body;body.replaceChildren();
    const h=body.parentElement.querySelector('.dialog-title');if(h)h.textContent=title;
    return s.seq;
  }
  function error(s,v,box,err) {
    if(valid(s,v)&&!app.authError(err))box.textContent=err.message;
  }
  function warning(){const e=el('p','dialog-error');e.setAttribute('role','alert');return e;}
  function writable(s){return s.room.can_post!==false;}
  async function documents(s) {
    const v=reset(s,'채널 문서'),body=s.modal.body;
    if(writable(s))body.append(tools(button('문서 추가',()=>editor(s,'document',null,()=>documents(s)))));
    const list=el('ul','work-item-list'),errorBox=warning();
    let next=null,pend=false;
    const more=button('더 보기',()=>void load(),'history-button');more.hidden=true;
    body.append(list,errorBox,more);void load();
    async function load(){
      if(pend)return;pend=true;more.disabled=true;
      try{
        const data=await read(s,{view:'documents',...next});if(!valid(s,v))return;
        for(const item of data.items){
          const li=el('li');li.append(button(item.title,()=>void documentView(s,item.id),'picker-item'));list.append(li);
        }
        if(!list.children.length)list.append(el('li','work-empty','작성된 추가 문서가 없습니다.'));
        next=data.next;more.hidden=!next;
      }catch(err){error(s,v,errorBox,err);more.hidden=false;more.textContent='다시 시도';}
      finally{pend=false;more.disabled=false;}
    }
  }
  async function documentView(s,id) {
    const v=reset(s,'문서'),body=s.modal.body,err=warning();
    body.append(tools(button('문서 목록',()=>void documents(s))),err);
    try{
      const {item}=await read(s,{view:'document',id});if(!valid(s,v))return;
      const actions=tools();
      if(writable(s))actions.append(button('편집',()=>editor(s,'document',item,()=>documentView(s,id),()=>documents(s))));
      body.append(el('h3','',item.title),actions,formatted(item.body));
    }catch(e){error(s,v,err,e);}
  }
  function editor(s,kind,item,back,removed=back,binding={}) {
    const v=reset(s,labels[kind]+(item?' 편집':' 추가')),body=s.modal.body;
    const form=el('form','work-editor'),err=warning(),comparison=el('div','work-conflict');
    const title=el('input');title.value=item?.title||'';title.required=true;
    const content=el('textarea','work-note-input');content.rows=kind==='comment'?4:12;content.value=item?.body||'';
    const isComment=kind==='comment',hasContent=isComment||kind==='document';
    if(!isComment)form.append(field(kind==='field'?'필드명':'이름',title));
    if(hasContent)form.append(field(isComment?'댓글 내용':'내용',content));
    const type=pick(Object.entries(types),item?.settings?.type||'text');type.disabled=Boolean(item);
    const status=pick(Object.entries(statuses),item?.settings?.status||'all');
    const sort=pick(Object.entries(orders),item?.settings?.sort||'created');
    const assignee=pick(Object.entries(assignees),item?.settings?.assignee||'all');
    if(kind==='field')form.append(field('형식',type));
    if(kind==='view')form.append(field('상태',status),field('담당자',assignee),field('정렬',sort));
    const id=item?.id||crypto.randomUUID();let version=item?.version||0,pending=false;
    function lock(value) {
      pending=value;
      for(const control of form.elements) control.disabled=value || (control===type && Boolean(item));
    }
    const submit=el('button','primary','저장');submit.type='submit';
    const bar=tools(button('취소',()=>{if(!pending)void back();}),submit);
    if(item)bar.prepend(button('삭제',()=>confirmRemoval(),'channel-remove'));
    form.append(comparison,err,bar);body.append(form);(isComment?content:title).focus();
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(pending||!writable(s))return;
      if(!isComment&&(!title.value.trim()||[...title.value.trim()].length>120)){err.textContent='이름은 1~120자로 입력해 주세요.';return;}
      if(hasContent&&([...content.value].length>(isComment?4000:20000)||isComment&&!content.value.trim())){err.textContent=isComment?'댓글은 1~4,000자로 입력해 주세요.':'문서 내용은 20,000자까지 입력할 수 있습니다.';return;}
      const settings=kind==='field'?{type:type.value}:kind==='view'?{status:status.value,sort:sort.value,assignee:assignee.value}:{};
      lock(true);err.textContent='';
      try{
        const saved=await write(s,{action:'save',kind,id,version,title:isComment?'':title.value.trim(),body:hasContent?content.value:'',settings,
          list_id:item?.list_id||binding.list_id||null,task_id:item?.task_id||binding.task_id||null});
        if(!valid(s,v))return;
        if(saved.conflict){version=saved.version;comparison.replaceChildren(el('strong','','다른 팀원이 먼저 변경했습니다. 최신 저장본'),
          el('p','',saved.title||''),hasContent?formatted(saved.body):el('p','',kind==='view'?[statuses[saved.settings.status],assignees[saved.settings.assignee],orders[saved.settings.sort]].join(' · '):''));
          submit.textContent='내 편집본 저장';return;}
        if(kind==='document')void documentView(s,id);else void back();
      }catch(e){error(s,v,err,e);}
      finally{lock(false);}
    });
    function confirmRemoval(){
      if(pending)return;
      const confirm=el('section','work-item-confirm'),action=button('삭제 확인',async()=>{
        if(pending)return;lock(true);
        try{
          const result=await write(s,{action:'remove',kind,id,version});if(!valid(s,v))return;
          if(result.conflict){version=result.version;err.textContent='항목이 변경됐습니다. 최신 내용을 확인한 후 삭제해 주세요.';
            comparison.replaceChildren(el('p','',result.title||''),formatted(result.body||''));confirm.remove();return;}
          void removed();
        }catch(e){error(s,v,err,e);}finally{lock(false);}
      },'message-delete-confirm');
      const note=kind==='list'?'목록과 이 목록의 보기·필드 값을 삭제합니다. 업무 원본은 유지됩니다.':kind==='field'?'필드와 입력된 값을 삭제합니다.':labels[kind]+'을(를) 삭제합니다.';
      confirm.append(el('p','',note),tools(button('계속 편집',()=>confirm.remove()),action));
      comparison.replaceChildren(confirm);confirm.querySelector('button').focus();
    }
  }
  async function board(s){
    const v=reset(s,'업무 표'),body=s.modal.body,err=warning();body.append(err);
    try{
      const setup=await read(s,{view:'setup'});if(!valid(s,v))return;
      s.meta=setup.items;
      const lists=s.meta.filter(i=>i.kind==='list');
      if(s.list&&!lists.some(r=>r.id===s.list))s.list='';
      const views=s.meta.filter(i=>i.kind==='view'&&(i.list_id||'')===s.list);
      if(s.saved&&!views.some(r=>r.id===s.saved))s.saved='';
      const fields=s.meta.filter(i=>i.kind==='field'&&(!i.list_id||i.list_id===s.list));
      const selectList=pick([['','전체 업무'],...lists.map(row=>[row.id,row.title])],s.list);
      const selectView=pick([['','기본 보기'],...views.map(row=>[row.id,row.title])],s.saved);
      selectList.addEventListener('change',()=>{s.list=selectList.value;s.saved='';void board(s);});
      selectView.addEventListener('change',()=>{s.saved=selectView.value;void board(s);});
      const controls=el('div','work-fields');controls.append(field('목록',selectList),field('보기',selectView));body.append(controls);
      if(writable(s)){
        const again=()=>board(s),binding={list_id:s.list||null};
        const bar=tools(button('목록 추가',()=>editor(s,'list',null,again)),button('보기 추가',()=>editor(s,'view',null,again,again,binding)),
          button('필드 추가',()=>editor(s,'field',null,again,again,binding)));
        if(s.list)bar.append(button('목록 편집',()=>editor(s,'list',lists.find(r=>r.id===s.list),again)));
        if(s.saved)bar.append(button('보기 편집',()=>editor(s,'view',views.find(r=>r.id===s.saved),again)));
        body.append(bar);
      }
      const wrap=el('div','work-item-table-wrap'),table=el('table','work-item-table'),head=el('thead'),headRow=el('tr');
      for(const title of ['업무','상태','담당자','기한'])headRow.append(el('th','',title));
      for(const f of fields){const th=el('th');
        if(writable(s))th.append(button(f.title,()=>editor(s,'field',f,()=>board(s)),'work-link-button'));else th.textContent=f.title;
        headRow.append(th);}
      const tbody=el('tbody');head.append(headRow);table.append(head,tbody);wrap.append(table);body.append(wrap);
      const msg=el('p','work-meta');let next=null,busy=false;
      const more=button('더 보기',()=>void load(),'history-button');more.hidden=true;body.append(msg,more);void load();
      async function load(){
        if(busy)return;busy=more.disabled=true;try{
          const data=await read(s,{view:'rows',list:s.list,saved:s.saved,...next});if(!valid(s,v))return;
          for(const row of data.items){const tr=el('tr'),first=el('td');
            const name=button(row.title,()=>void task(s,row),'work-link-button');first.append(name);
            if(row.comments)first.append(el('span','work-meta','댓글 '+row.comments));tr.append(first,el('td','',row.completed?'완료':'진행 중'),
              el('td','',s.room.members?.find(m=>m.id===row.assignee_id)?.name||'—'),el('td','',row.due_date||'—'));
            fields.forEach(f=>{const cell=row.cells[f.id]?.value??'';tr.append(el('td','',cellText(f,cell)||'—'));});tbody.append(tr);}
          next=data.next;more.hidden=!next;
          if(!tbody.children.length)msg.textContent=s.list?'표시할 업무가 없습니다. 전체 업무에서 항목을 열어 이 목록에 추가할 수 있습니다.':'표시할 업무가 없습니다.';
        }catch(e){error(s,v,err,e);more.hidden=false;more.textContent='다시 시도';}finally{busy=more.disabled=false;}
      }
    }catch(e){error(s,v,err,e);if(valid(s,v))body.append(button('다시 시도',()=>void board(s)));}
  }
  function cellText(field,value){return field.settings.type==='checkbox'&&value!==''?(value==='true'?'예':'아니요'):value;}
  async function task(s,row){
    const v=reset(s,row.title),body=s.modal.body,err=warning();
    body.append(tools(button('업무 표로',()=>void board(s))),err);
    // Refresh the detail from the server so a comment or list action from a second browser is visible.
    try{
      const detail=await read(s,{view:'task',task:row.id});
      if(!valid(s,v))return;row=detail.item;
      const lists=s.meta.filter(i=>i.kind==='list');
      if(lists.length){
        const group=el('fieldset','member-choices');group.append(el('legend','field-label','포함된 목록'));
        for(const list of lists){const label=el('label','member-choice'),cb=el('input');cb.type='checkbox';
          cb.checked=row.lists.includes(list.id);cb.disabled=!writable(s);
          cb.addEventListener('change',async()=>{const chosen=cb.checked;cb.disabled=true;
            try{await write(s,{action:'membership',list_id:list.id,task_id:row.id,active:chosen});if(valid(s,v))void task(s,row);}
            catch(e){if(valid(s,v)){cb.checked=!chosen;error(s,v,err,e);}}finally{cb.disabled=!writable(s);}});
          label.append(cb,el('span','',list.title));group.append(label);}
        body.append(group);
      }
      const fields=s.meta.filter(f=>f.kind==='field'&&(!f.list_id||row.lists.includes(f.list_id)));
      for(const f of fields){
        const cell=row.cells[f.id]||{value:'',version:0};
        if(!writable(s)){body.append(el('p','',f.title+' · '+(cellText(f,cell.value)||'—')));continue;}
        const form=el('form','work-item-cell');
        const input=f.settings.type==='checkbox'?pick([['','미지정'],['true','예'],['false','아니요']],cell.value):el('input');
        if(f.settings.type!=='checkbox'){input.type=f.settings.type==='date'?'date':'text';input.value=cell.value;if(f.settings.type==='number')input.inputMode='decimal';}
        const submit=el('button','secondary','저장');submit.type='submit';
        const current=el('p','dialog-error');current.setAttribute('role','alert');
        form.append(field(f.title,input),submit,current);body.append(form);
        form.addEventListener('submit',async ev=>{ev.preventDefault();if(submit.disabled)return;submit.disabled=true;
          try{const latest=await write(s,{action:'value',field_id:f.id,task_id:row.id,version:Number(cell.version),value:input.value});
            if(!valid(s,v))return;cell.version=latest.version;cell.value=latest.value;
            if(latest.conflict){current.textContent='최신 값: '+(cellText(f,latest.value)||'미지정')+'. 입력한 값을 저장하려면 다시 눌러 주세요.';submit.textContent='내 값 저장';}
            else {current.textContent='';submit.textContent='저장';app.notify('필드 값을 저장했습니다.');}
          }catch(e){error(s,v,current,e);}finally{submit.disabled=false;}});
      }
      body.append(el('h3','field-label','댓글'));
      if(writable(s))body.append(tools(button('댓글 작성',()=>editor(s,'comment',null,()=>task(s,row),()=>task(s,row),{task_id:row.id}))));
      const comments=el('ul','work-item-list');let next=null,loading=false;
      const more=button('이전 항목 더 보기',()=>void loadComments(),'history-button');more.hidden=true;body.append(comments,more);void loadComments();
      async function loadComments(){
        if(loading)return;loading=more.disabled=true;try{
          const data=await read(s,{view:'comments',task:row.id,...next});if(!valid(s,v))return;
          for(const c of data.items){const li=el('li','work-item-comment'),person=s.room.members?.find(m=>m.id===c.created_by)?.name||'팀원';
            const stamped=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}).format(new Date(c.created_at));
            li.append(el('span','work-meta',person+' · '+stamped),formatted(c.body));
            if(c.is_own&&writable(s))li.append(button('댓글 편집',()=>editor(s,'comment',c,()=>task(s,row)),'work-link-button'));
            comments.append(li);}
          if(!comments.children.length)comments.append(el('li','work-meta','작성된 댓글이 없습니다.'));
          next=data.next;more.hidden=!next;
        }catch(e){error(s,v,err,e);more.hidden=false;more.textContent='다시 시도';}finally{loading=more.disabled=false;}
      }
    }catch(e){error(s,v,err,e);}
  }
  window.MessengerWorkItems={init(hooks){app=hooks;},launchers};
})();
