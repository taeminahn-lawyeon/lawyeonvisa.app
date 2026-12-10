(() => {
  'use strict';
  const tree = document.querySelector('#workspace-tree');
  const legacy = document.querySelector('#legacy-room-navigation');
  const panel = document.querySelector('#workspace-case-context');
  const navigation = document.querySelector('#workspace-navigation');
  const manageButton=document.getElementById('workspace-tree-manage');
  if (!tree || !legacy || !panel) return;
  const retiredSection=legacy.querySelector('[aria-labelledby="other-label"]');
  if(retiredSection) {
    const hiddenGroup=document.createElement('div');hiddenGroup.hidden=true;
    retiredSection.before(hiddenGroup);hiddenGroup.append(retiredSection);
  }
  const phaseKeys = {inquiry:'inquiries',active:'active_cases',closed:'closed_cases'};
  const phaseNames = {inquiry:'문의 사건',active:'진행 사건',closed:'종결 사건'};
  const collator = new Intl.Collator('ko', {numeric:true});
  const defaultOpen = new Set(['operations','business']);
  const ancestry = {
    operations:[null,'운영관리',1],business:[null,'사업관리',2],
    finance:['operations','재무',1],hr:['operations','HR',2],infrastructure:['operations','인프라',3],general_affairs:['operations','총무',4],
    assembly:['operations','총회·공지',5],
    inquiries:['business','문의 사건',1],active_cases:['business','진행 사건',2],closed_cases:['business','종결 사건',3],
    sales:['business','영업',4],new_business:['business','신사업',5]
  };
  const historicalParents={cases:'business',center_meeting:'assembly',messenger_qa:'infrastructure'};
  let staffKey, selectedKey, signature, scope, listKey, virtualKey, query = '', collapsed = false;
  let structural = new Map(), children = new Map(), clients = [], expanded = new Set(), focusKey, selection, selectedPath='';
  function node(tag,cls,text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = text;
    return item;
  }
  function button(label,cls,action) {
    const item = node('button',cls,label); item.type = 'button'; item.addEventListener('click',action); return item;
  }
  function readOpen(id) {
    try {
      const stored = JSON.parse(localStorage.getItem('lawyeon.room-tree.'+id));
      if (Array.isArray(stored)) return new Set(stored.filter(x=>typeof x==='string'));
    } catch {}
    return null;
  }
  function remember() {
    if (staffKey) try {localStorage.setItem('lawyeon.room-tree.'+staffKey,JSON.stringify([...expanded]));} catch {}
  }
  const byPhase = phase => clients.filter(c=>c.case_phase===phase).sort((a,b)=>collator.compare(a.name,b.name));
  const phaseOf = key => Object.keys(phaseKeys).find(phase=>phaseKeys[phase]===key);
  function selectCurrent(id) {
    const room=scope?.channels.find(c=>c.id===id);
    if(room)scope.select(room);
  }
  const unread = c => Math.max(0,Number(c?.unread)||0);
  function badge(value,label) {
    const item = node('span','unread-count',value>99?'99+':String(value));
    item.setAttribute('aria-label',label || '읽지 않은 메시지 '+value+'개');
    return item;
  }
  function kids(key) {return children.get(key)||[];}
  function total(c,collapsedBranch) {
    const phase = phaseOf(c.nav_id);
    let count = unread(c);
    if (phase) count += byPhase(phase).reduce((n,item)=>n+unread(item),0);
    if (collapsedBranch) for(const child of kids(c.nav_id)) count+=total(child,true);
    return count;
  }
  function navButton(key) {return tree.querySelector('[role=treeitem][data-nav="'+CSS.escape(key)+'"]');}
  function parents(key) {
    const rows=[],seen=new Set([key]);
    for(let p=structural.get(key)?.nav_parent;p&&!seen.has(p);) {
      const row=structural.get(p);if(!row)break;
      rows.unshift(row);seen.add(p);p=row.nav_parent;
    }
    return rows;
  }
  function openParents(rows) {
    let changed = false;
    for(const row of rows) {
      if (!expanded.has(row.nav_id)) {expanded.add(row.nav_id);changed=true;}
    }
    if (changed) remember();
  }
  function visible() {return [...tree.querySelectorAll('[role=treeitem]')];}
  function drawTree() {
    const oldFocus = tree.contains(document.activeElement) ? document.activeElement.closest('[data-nav]')?.dataset.nav : null;
    tree.replaceChildren();
    function group(parent,depth) {
      const list=node('ul','workspace-tree-group');
      list.setAttribute('role',depth===1?'tree':'group');
      if (depth===1) list.setAttribute('aria-label','업무 채널');
      for(const room of kids(parent)) {
        const key=room.nav_id, children=kids(key).length>0, isExpanded=expanded.has(key);
        const li=node('li','workspace-tree-branch'),row=node('div','workspace-tree-row');
        li.setAttribute('role','none');row.setAttribute('role','none');
        const go = button('','nav-item workspace-tree-channel',()=>openRoom(room));
        go.dataset.nav=key;go.title=room.name;go.setAttribute('role','treeitem');go.setAttribute('aria-level',depth);
        go.tabIndex=-1;
        if (key===selectedKey) go.setAttribute('aria-current','page');
        if (children) {
          const toggle = button('','workspace-tree-toggle',()=>toggleOpen(key));
          const desc = room.name+' 하위 채널';
          toggle.title=desc;toggle.setAttribute('aria-label',desc);
          toggle.setAttribute('aria-expanded',String(isExpanded));toggle.tabIndex=-1;toggle.dataset.nav=key;
          go.setAttribute('aria-expanded',String(isExpanded));
          row.append(toggle);
        } else {
          const mark=node('span','workspace-tree-mark','#');mark.setAttribute('aria-hidden','true');row.append(mark);
        }
        go.append(node('span','nav-name',room.name));
        const count=total(room,children&&!isExpanded);
        if (count) {
          go.classList.add('unread');
          const includesChildren = count>unread(room);
          go.append(badge(count,includesChildren?'하위 대화 포함 읽지 않은 메시지 '+count+'개':undefined));
        }
        row.append(go);
        if(scope.canManage && room.id) {
          const manage=button('⋯','workspace-tree-manage',()=>scope.manage(scope.channels.find(c=>c.id===room.id)));
          manage.dataset.nav=key;manage.tabIndex=-1;manage.title=room.name+' 채널 관리';
          manage.setAttribute('aria-label',manage.title);manage.setAttribute('aria-haspopup','dialog');
          row.append(manage);
        }
        li.append(row);
        if (children && isExpanded) {
          const sub=group(key,depth+1);
          sub.id='workspace-node-'+key;go.setAttribute('aria-owns',sub.id);row.firstElementChild.setAttribute('aria-controls',sub.id);
          li.append(sub);
        }
        list.append(li);
      }
      return list;
    }
    tree.append(group(null,1));
    const target=navButton(oldFocus||focusKey||selectedKey||'')||navButton(selectedKey||'')||visible()[0];
    if (target) {
      target.tabIndex=0;focusKey=target.dataset.nav;
      const manage=target.parentElement.querySelector('.workspace-tree-manage');if(manage)manage.tabIndex=0;
      if(oldFocus) target.focus({preventScroll:true});
    }
  }
  function toggleOpen(key) {
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
    focusKey=key;remember();drawTree();
  }
  tree.addEventListener('focusin',event=>{
    const item=event.target.closest('[role=treeitem]');
    if (!item) return;
    for(const other of visible()) {
      other.tabIndex=other===item?0:-1;
      const manage=other.parentElement.querySelector('.workspace-tree-manage');if(manage)manage.tabIndex=other.tabIndex;
    }
    focusKey=item.dataset.nav;
  });
  tree.addEventListener('keydown',event=>{
    const item=event.target.closest('[role=treeitem]');
    if(!item || event.altKey || event.ctrlKey || event.metaKey) return;
    const key=item.dataset.nav, isBranch=item.hasAttribute('aria-expanded'), opened=expanded.has(key);
    const options=visible(), i=options.indexOf(item);
    let next;
    switch(event.key) {
      case 'ArrowDown': next=options[Math.min(i+1,options.length-1)];break;
      case 'ArrowUp': next=options[Math.max(0,i-1)];break;
      case 'Home': next=options[0];break;
      case 'End': next=options.at(-1);break;
      case 'ArrowRight': if(isBranch&&!opened) toggleOpen(key);else if(isBranch) next=options[i+1];break;
      case 'ArrowLeft': if(isBranch&&opened) toggleOpen(key);else next=navButton(structural.get(key)?.nav_parent||'');break;
      default:return;
    }
    event.preventDefault();next?.focus();
  });
  function caseList(room,phase) {
    const rooms=byPhase(phase);
    const head=node('div','case-directory-heading'), heading=node('h2','', '참여 중인 사건');
    heading.append(node('span','case-directory-count',String(rooms.length)));
    head.append(heading);
    const add=button('사건 채널 만들기','case-directory-add',()=>scope.create(phase));
    const collapse=button(collapsed?'사건 목록 열기':'채널 대화','case-directory-switch',()=>{
      collapsed=!collapsed;panelSignature='';drawPanel(room);
      if (collapsed) {
        window.ConversationTabs?.messages();document.getElementById('messages')?.focus({preventScroll:true});
      } else panel.querySelector('.case-directory-search')?.focus({preventScroll:true});
    });
    collapse.setAttribute('aria-expanded',String(!collapsed));collapse.setAttribute('aria-controls','case-directory-results');
    head.append(add);if(room.id)head.append(collapse);panel.append(head);
    if(collapsed)return;
    const list=node('ul','case-directory-list');list.id='case-directory-results';
    const search=node('input','case-directory-search');search.type='search';search.placeholder='사건명으로 찾기';search.setAttribute('aria-label','참여 중인 사건 찾기');search.value=query;
    const empty=node('p','case-directory-empty');
    function filter() {
      const term=query.trim().toLocaleLowerCase('ko');
      const filtered=rooms.filter(c=>c.name.toLocaleLowerCase('ko').includes(term));
      const fragment=document.createDocumentFragment();
      for(const client of filtered) {
        const li=node('li'),go=button('','case-directory-channel',()=>selectCurrent(client.id));go.title=client.name;
        go.append(node('span','case-directory-name',client.name));
        if(client.status)go.append(node('span','case-directory-status',client.status));
        if(unread(client))go.append(badge(unread(client)));li.append(go);fragment.append(li);
      }
      list.replaceChildren(fragment);empty.hidden=filtered.length>0;
      empty.textContent=term?'검색 결과가 없습니다.':'이 단계에서 참여 중인 사건이 없습니다.';
    }
    search.addEventListener('input',()=>{query=search.value;filter();});
    if(rooms.length>1 || query) panel.append(search);
    panel.append(list,empty);filter();
  }
  let panelSignature='';
  function openRoom(room) {
    if(room.id) {selectCurrent(room.id);return;}
    const phase=phaseOf(room.nav_id);
    if(!phase){toggleOpen(room.nav_id);return;}
    // Keep an inaccessible bucket's conversation off-screen; only its directory is navigable.
    scope.select(null);
    virtualKey=room.nav_id;render(scope);
    panel.focus({preventScroll:true});
  }
  function drawPanel(room) {
    const phase=phaseOf(room?.nav_id), clientPhase=room?.case_phase;
    const bucket=clientPhase && structural.get(phaseKeys[clientPhase]);
    const pathLabel=bucket?parents(bucket.nav_id).map(r=>r.name).join(' › '):'';
    const next=JSON.stringify([room?.id,phase,bucket?.name,pathLabel,phase?byPhase(phase).map(c=>[c.id,c.name,c.unread,c.status]):null,collapsed]);
    if(next===panelSignature)return;
    panelSignature=next;
    const searchFocused=panel.querySelector('.case-directory-search')===document.activeElement;
    const caret=searchFocused?document.activeElement.selectionStart:0;
    panel.replaceChildren();panel.hidden=!phase&&!bucket;
    if (phase) {
      caseList(room,phase);
      if(searchFocused){const input=panel.querySelector('.case-directory-search');if(input){input.focus({preventScroll:true});input.setSelectionRange(caret,caret);}}
    } else if (bucket) {
      const back=button(bucket.name+' 목록','case-directory-back',()=>openRoom(bucket));
      const path=node('span','case-directory-path',pathLabel);
      path.hidden=!pathLabel;
      panel.append(path,back);
    }
  }
  function clear() {
    staffKey=scope=selection=selectedKey=focusKey=signature=listKey=virtualKey=null;
    query='';panelSignature=selectedPath='';collapsed=false;clients=[];structural.clear();children.clear();expanded.clear();
    if(manageButton)manageButton.hidden=true;
    delete document.getElementById('workspace').dataset.directoryOnly;
    navigation.hidden=panel.hidden=true;tree.replaceChildren();panel.replaceChildren();legacy.hidden=false;
  }
  function render(options) {
    if(!options.enabled) {if(scope)clear();return false;}
    scope=options;
    if(options.staff.id!==staffKey){staffKey=options.staff.id;expanded=readOpen(staffKey);selectedKey=signature=focusKey=virtualKey=null;panelSignature=selectedPath='';}
    navigation.hidden=false;legacy.hidden=true;
    if(manageButton)manageButton.hidden=!options.canManage;
    const visible=options.channels.filter(c=>!c.archived_at&&c.kind!=='direct');
    structural=new Map(visible.filter(c=>options.dynamic ? c.nav_id && c.nav_visible===true : Object.hasOwn(ancestry,c.nav_id)).map(c=>{
      if(options.dynamic)return [c.nav_id,c];
      const [parent,,order]=ancestry[c.nav_id];
      return [c.nav_id,{...c,nav_parent:parent,nav_order:order}];
    }));
    clients=visible.filter(c=>!c.nav_id && Object.hasOwn(phaseKeys,c.case_phase));
    // A member may see a client or structural room without seeing its ancestors' conversations.
    function ensureAncestor(key) {
      if(!key || structural.has(key) || !Object.hasOwn(ancestry,key)) return;
      const [parent,name,order]=ancestry[key];
      structural.set(key,{nav_id:key,nav_parent:parent,nav_order:order,name});
      ensureAncestor(parent);
    }
    if(options.dynamic) {
      // An authorized room whose parent is private stays reachable without revealing that parent's title or ID.
      for(const [key,room] of structural) {
        if(room.nav_parent&&!structural.has(room.nav_parent))structural.set(key,{...room,nav_parent:null});
      }
      for(const c of clients) {
        const key=phaseKeys[c.case_phase];
        if(!structural.has(key))structural.set(key,{nav_id:key,nav_parent:null,nav_order:1000,name:phaseNames[c.case_phase]});
      }
    } else {
      for(const room of [...structural.values()])ensureAncestor(room.nav_parent);
      for(const c of clients)ensureAncestor(phaseKeys[c.case_phase]);
    }
    children=new Map();
    for(const room of structural.values()){
      const key=room.nav_parent||null;
      if(!children.has(key))children.set(key,[]);
      children.get(key).push(room);
    }
    for(const group of children.values())group.sort((a,b)=>a.nav_order-b.nav_order||collator.compare(a.name,b.name));
    if(!expanded)expanded=options.dynamic?new Set(kids(null).filter(r=>kids(r.nav_id).length).map(r=>r.nav_id)):new Set(defaultOpen);
    if(options.active || !structural.has(virtualKey))virtualKey=null;
    const active=options.active || structural.get(virtualKey);
    const workspace=document.getElementById('workspace');
    if(virtualKey) {
      workspace.dataset.directoryOnly='true';
      document.getElementById('channel-title').textContent=active.name;
      document.getElementById('channel-subtitle').textContent='참여 중인 사건';
      document.title=active.name+' · 로연 팀 메신저';
    }else delete workspace.dataset.directoryOnly;
    const canonical=active?.nav_id;
    let key=structural.has(canonical)?canonical:phaseKeys[active?.case_phase]||null;
    if (!key && active?.nav_parent && structural.has(active.nav_parent))key=active.nav_parent;
    if (!key && Object.hasOwn(historicalParents,canonical)) {
      for (let parent=historicalParents[canonical];parent;parent=ancestry[parent][0]) {
        if (structural.has(parent)) {key=parent;break;}
      }
    }
    const path=parents(key),pathKey=JSON.stringify(path.map(row=>row.nav_id));
    if(key!==selectedKey || active?.id!==selection || selectedPath!==pathKey){
      openParents(path);selectedKey=key;selection=active?.id;selectedPath=pathKey;focusKey=key;
    }
    const pageId=active?.id||virtualKey;
    if(listKey!==pageId){listKey=pageId;query='';collapsed=false;panelSignature='';}
    const next=JSON.stringify([key,options.canManage,[...structural.values()].map(c=>[c.id,c.nav_id,c.nav_parent,c.nav_order,c.name,c.unread]),
      clients.map(c=>[c.case_phase,c.unread]),[...expanded]]);
    if(signature!==next){signature=next;drawTree();}
    drawPanel(active);return true;
  }
  function phaseSelect(value) {
    const field=node('select');field.name='casePhase';
    for(const [key,name] of Object.entries(phaseNames)) field.append(new Option(name,key));
    field.value=Object.hasOwn(phaseKeys,value)?value:'active';return field;
  }
  function phaseForm(room,actions) {
    const form=node('form','case-phase-form'),label=node('label','field'),pick=phaseSelect(room.case_phase);
    const controls=node('div','case-phase-controls'),feedback=node('p','dialog-error');
    const save=node('button','secondary','사건 목록 이동');save.type='submit';feedback.setAttribute('role','status');
    let expected=room.case_phase,busy=false,writable=room.can_post!==false;
    const refresh=()=>{pick.disabled=!writable||busy;save.disabled=!writable||busy||pick.value===expected;};
    label.append(node('span','field-label','사건 목록'),pick);controls.append(label,save);form.append(controls,feedback);
    pick.addEventListener('change',refresh);refresh();
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(busy||!writable||pick.value===expected)return;
      const desired=pick.value;busy=true;refresh();feedback.textContent='';
      try {
        await actions.change(desired,expected);
        if(!actions.current())return;
        const latest=await actions.reload();
        if(!actions.current() || !latest)return;
        expected=latest.case_phase;writable=latest.can_post!==false;pick.value=expected;
        feedback.textContent='현재 목록 · '+phaseNames[expected];actions.notify(phaseNames[expected]+' 목록으로 이동했습니다.');
      }catch(e){
        if (!actions.current()||actions.authError(e))return;
        if(e.status===409||e.status===403||e.status===404){
          try {
            const latest=await actions.reload();if(!actions.current()||!latest)return;
            expected=latest.case_phase;writable=latest.can_post!==false;
            feedback.textContent='현재 목록은 '+phaseNames[expected]+'입니다. 변경할 목록을 확인해 주세요.';
          } catch(err){if(actions.current()&&!actions.authError(err))feedback.textContent=err.message;}
        }else feedback.textContent=e.message;
      }finally{busy=false;refresh();}
    });
    return form;
  }
  document.getElementById('workspace-case-create').addEventListener('click',()=>{
    if(scope)scope.create(phaseOf(scope.active?.nav_id||virtualKey)||scope.active?.case_phase||'active');
  });
  manageButton?.addEventListener('click',()=>{if(scope?.canManage)scope.manage(null);});
  window.WorkspaceTree={render,clear,phaseSelect,phaseForm,phaseOf};
})();
