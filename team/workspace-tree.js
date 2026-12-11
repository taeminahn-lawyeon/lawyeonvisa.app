(() => {
  'use strict';
  const tree = document.querySelector('#workspace-tree');
  const legacy = document.querySelector('#legacy-room-navigation');
  const navigation = document.querySelector('#workspace-navigation');
  const manageButton=document.getElementById('workspace-tree-manage');
  const menuButtons = ['nav-open','feed-nav'].map(id=>document.getElementById(id)).filter(Boolean);
  if (!tree || !legacy || !navigation) return;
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
  let staffKey, selectedKey, signature, scope;
  let treeRooms = new Map(), children = new Map(), expanded = new Set(), focusKey, selection, restoredSelection, expandNewCases, selectedPath='';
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
      const values = Array.isArray(stored) ? stored : stored?.open;
      if (Array.isArray(values)) return {open:new Set(values.filter(x=>typeof x==='string')),
        selected:typeof stored.selected==='string'?stored.selected:null,upgrade:Array.isArray(stored)};
    } catch {}
    return null;
  }
  function remember() {
    if (staffKey) try {localStorage.setItem('lawyeon.room-tree.'+staffKey,JSON.stringify({open:[...expanded],selected:scope?.active?.id||null}));} catch {}
  }
  // The same membership-filtered tree drives both navigation and channel selection.
  // Active cases remains a disclosure even between cases.
  const isFolder = room => Boolean(room?.nav_id && (room.nav_id === phaseKeys.active || kids(room.nav_id).length));
  const caseKey = id => 'matter:' + id;
  const phaseOf = key => Object.keys(phaseKeys).find(phase=>phaseKeys[phase]===key);
  function selectCurrent(id) {
    const room=scope?.channels.find(c=>c.id===id);
    if(room)scope.select(room);
  }
  function hasUnread(room) {
    return isFolder(room) ? kids(room.nav_id).some(hasUnread) : scope.channelUnread(room);
  }
  function unreadDot() {
    const item = node('span','unread-dot');
    item.setAttribute('aria-hidden','true');
    return item;
  }
  function showMobileUnread(unread) {
    const label = '채널 목록 열기' + (unread ? ', 읽지 않은 메시지 있음' : '');
    for (const menu of menuButtons) {
      if (menu.getAttribute('aria-label') === label) continue;
      menu.setAttribute('aria-label',label);
      menu.querySelector('.unread-dot')?.remove();
      if (unread) menu.append(unreadDot());
    }
  }
  function kids(key) {return children.get(key)||[];}
  function navButton(key) {return tree.querySelector('[role=treeitem][data-nav="'+CSS.escape(key)+'"]');}
  function parents(key) {
    const rows=[],seen=new Set([key]);
    for(let p=treeRooms.get(key)?.nav_parent;p&&!seen.has(p);) {
      const row=treeRooms.get(p);if(!row)break;
      rows.unshift(row);seen.add(p);p=row.nav_parent;
    }
    return rows;
  }
  function visible() {return [...tree.querySelectorAll('[role=treeitem][data-nav]')];}
  const admin = () => scope?.dynamic && scope.canOpenManagement && window.MessengerNavigationAdmin;
  const original = key => {
    const id = treeRooms.get(key)?.id;
    return id && scope?.channels.find(c => c.id === id && !c.archived_at && c.kind !== 'direct');
  };
  const movable = room => room?.nav_id || (room?.case_phase && room.can_post === true);
  let menu, drag, indicator;
  function dismiss(restore = false) {
    if (!menu) return;
    const {popup, anchor, trigger} = menu;
    menu = null;
    popup.remove();
    trigger.setAttribute('aria-expanded','false');
    if (restore && anchor.isConnected) anchor.focus({preventScroll:true});
  }
  function manage(key, action) {
    const room = original(key);
    dismiss(true);
    if (!admin() || !room || (action === 'rename' && !room.can_rename) || (action === 'move' && !movable(room))) return;
    admin().open(room, phaseOf(room.nav_id) || room.case_phase || 'active', action === 'manage' ? 'overview' : action);
  }
  function context(key, event) {
    const room = original(key), anchor = navButton(key);
    if (!admin() || !room || !anchor || drag) return;
    event?.preventDefault();
    dismiss();
    const trigger = anchor.parentElement.querySelector('.workspace-tree-more');
    const popup = node('div','workspace-tree-menu');
    popup.setAttribute('role','menu');popup.setAttribute('aria-label',room.name + ' 채널 메뉴');
    for (const [action, label, enabled] of [
      ['rename','이름 변경',room.can_rename], ['move','채널 이동',movable(room)], ['manage','채널 관리',true]
    ]) {
      if (!enabled) continue;
      const option = button(label,'',()=>manage(key,action));
      option.dataset.action = action; option.setAttribute('role','menuitem'); option.tabIndex = -1;
      popup.append(option);
    }
    menu = {popup, anchor, trigger};
    document.body.append(popup); trigger.setAttribute('aria-expanded','true');
    const rect = trigger.getBoundingClientRect(), pointer = event && (event.clientX || event.clientY);
    const left = pointer ? event.clientX : rect.right - popup.offsetWidth;
    const top = pointer ? event.clientY : rect.bottom;
    popup.style.left = Math.max(6,Math.min(left,innerWidth - popup.offsetWidth - 6))+'px';
    popup.style.top = Math.max(6,Math.min(top,innerHeight - popup.offsetHeight - 6))+'px';
    popup.addEventListener('keydown', e => {
      const items = [...popup.children], index = items.indexOf(document.activeElement);
      if (e.key === 'Tab') {dismiss(true);return;}
      if (e.key === 'Escape') dismiss(true);
      else if (e.key === 'Home') items[0].focus();
      else if (e.key === 'End') items.at(-1).focus();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      else return;
      e.preventDefault();e.stopPropagation();
    });
    popup.firstElementChild.focus({preventScroll:true});
  }
  document.addEventListener('pointerdown', e => {if (menu && !menu.popup.contains(e.target)) dismiss();}, true);
  document.addEventListener('focusin', e => {if (menu && !menu.popup.contains(e.target)) dismiss();});
  document.addEventListener('scroll', e => {if (menu && e.target !== menu.popup) dismiss();}, true);
  window.addEventListener('resize', () => dismiss());
  tree.addEventListener('contextmenu', event => {
    const row = event.target.closest('.workspace-tree-row');
    if (row && admin()) context(row.querySelector('[data-nav]').dataset.nav, event);
  });
  function resetIndicator() {
    if (indicator) delete indicator.dataset.drop;
    indicator = null;
  }
  function endDrag() {
    resetIndicator();
    drag?.source.classList.remove('workspace-tree-dragging');
    drag = null;
  }
  tree.addEventListener('dragstart', event => {
    const source = event.target.closest('[data-nav]');
    if (!source || !source.draggable) return;
    const move = admin()?.beginMove?.(original(source.dataset.nav)?.id);
    if (!move) {event.preventDefault();return;}
    dismiss(); endDrag();
    drag = {source, move};
    source.classList.add('workspace-tree-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-erp-channel', 'move');
    }
  });
  function dropAt(event) {
    const row = event.target.closest('.workspace-tree-row');
    if (!drag || !admin() || !row) {resetIndicator();return;}
    const key = row.querySelector('[data-nav]').dataset.nav;
    const target = original(key);
    const rect = row.getBoundingClientRect(), position = (event.clientY - rect.top) / rect.height;
    const zone = position < .28 ? 'before' : position > .72 ? 'after' : 'inside';
    const valid = target && drag.move.preview(target.id, zone);
    if (row !== indicator) resetIndicator();
    indicator = row; row.dataset.drop = valid ? zone : 'invalid';
    if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? 'move' : 'none';
    if (!valid) return;
    event.preventDefault();
    return {id:target.id, zone};
  }
  tree.addEventListener('dragover', dropAt);
  tree.addEventListener('dragleave', event => {
    if (!tree.contains(event.relatedTarget)) resetIndicator();
  });
  tree.addEventListener('drop', event => {
    if (!drag) return;
    event.preventDefault();
    const destination = dropAt(event), {move} = drag;
    endDrag();
    if (destination) void move.drop(destination.id, destination.zone);
  });
  tree.addEventListener('dragend', endDrag);
  document.addEventListener('keydown', event => {
    if (drag && event.key === 'Escape') {endDrag();event.preventDefault();}
  },true);
  window.addEventListener('blur', () => {dismiss();endDrag();});
  function reveal(id) {
    const room = scope?.channels.find(row => row.id === id);
    if (!room) return;
    const key = room.nav_id || caseKey(id);
    for (const parent of parents(key)) expanded.add(parent.nav_id);
    remember();drawTree();
    navButton(key)?.scrollIntoView({block:'nearest'});
  }
  function drawTree() {
    dismiss(true);endDrag();
    const oldFocus = tree.contains(document.activeElement) ? document.activeElement.closest('[data-nav]')?.dataset.nav : null;
    tree.replaceChildren();
    function group(parent,depth) {
      const list=node('ul','workspace-tree-group');
      list.setAttribute('role',depth===1?'tree':'group');
      if (depth===1) list.setAttribute('aria-label','업무 채널');
      for(const room of kids(parent)) {
        const key=room.nav_id, folder=isFolder(room), isExpanded=expanded.has(key);
        const li=node('li','workspace-tree-branch'),row=node('div','workspace-tree-row');
        li.setAttribute('role','none');row.setAttribute('role','none');
        const go = button('','nav-item workspace-tree-channel',()=>folder?toggleOpen(key):selectCurrent(room.id));
        go.dataset.nav=key;go.title=room.name;go.setAttribute('role','treeitem');go.setAttribute('aria-level',depth);
        if (key===caseKey(room.id)) {go.classList.add('workspace-tree-client');go.dataset.channel=room.id;}
        go.tabIndex=-1;
        if (!folder && key===selectedKey) go.setAttribute('aria-current','page');
        if (folder) {
          go.setAttribute('aria-expanded',String(isExpanded));
          go.classList.add('workspace-tree-folder');
          go.title=room.name+(isExpanded?' 접기':' 펼치기');
          const arrow=node('span','workspace-tree-mark');
          arrow.setAttribute('aria-hidden','true');go.append(arrow);
        } else {
          const mark=node('span','workspace-tree-mark','#');mark.setAttribute('aria-hidden','true');row.append(mark);
        }
        go.append(node('span','nav-name',room.name));
        if ((!folder || !isExpanded) && hasUnread(room)) {
          go.classList.add('unread');
          const summary=(folder?'하위 채널에 ':'')+'읽지 않은 메시지 있음';
          go.setAttribute('aria-label',room.name+', '+summary);
          go.title+=' · '+summary;
          go.append(unreadDot());
        }
        row.append(go);
        if (admin() && room.id) {
          const channel = original(key);
          go.draggable = Boolean(movable(channel));
          go.setAttribute('aria-keyshortcuts', channel?.can_rename ? 'Shift+F10 F2' : 'Shift+F10');
          const more = button('⋯','workspace-tree-more',()=>context(key));
          more.tabIndex = -1;
          more.setAttribute('aria-haspopup','menu'); more.setAttribute('aria-expanded','false');
          more.setAttribute('aria-label',room.name + ' 채널 메뉴');
          more.title = '채널 메뉴';
          row.append(more);
        }
        li.append(row);
        if (folder && isExpanded) {
          const sub=group(key,depth+1);
          if (!kids(key).length) {
            const empty=node('li','workspace-tree-empty','표시할 사건이 없습니다.');
            empty.setAttribute('role','treeitem');empty.setAttribute('aria-disabled','true');
            sub.append(empty);
          }
          sub.id='workspace-node-'+key;go.setAttribute('aria-owns',sub.id);go.setAttribute('aria-controls',sub.id);
          li.append(sub);
        }
        list.append(li);
      }
      return list;
    }
    tree.append(group(null,1));
    const target=navButton(oldFocus||'')||navButton(focusKey||'')||navButton(selectedKey||'')||
      parents(selectedKey).reverse().map(room=>navButton(room.nav_id)).find(Boolean)||visible()[0];
    if (target) {
      target.tabIndex=0;focusKey=target.dataset.nav;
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
    for (const other of visible()) other.tabIndex = other === item ? 0 : -1;
    focusKey=item.dataset.nav;
  });
  tree.addEventListener('keydown',event=>{
    const item=event.target.closest('[role=treeitem]');
    if(!item || event.altKey || event.ctrlKey || event.metaKey) return;
    const key=item.dataset.nav, isBranch=item.hasAttribute('aria-expanded'), opened=expanded.has(key);
    if (admin() && original(key)) {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault(); context(key);return;
      }
      if (event.key === 'F2' && original(key).can_rename) {event.preventDefault();manage(key,'rename');return;}
    }
    const options=visible(), i=options.indexOf(item);
    let next;
    switch(event.key) {
      case 'ArrowDown': next=options[Math.min(i+1,options.length-1)];break;
      case 'ArrowUp': next=options[Math.max(0,i-1)];break;
      case 'Home': next=options[0];break;
      case 'End': next=options.at(-1);break;
      case 'ArrowRight': if(isBranch&&!opened) toggleOpen(key);else if(isBranch&&kids(key).length) next=options[i+1];break;
      case 'ArrowLeft': if(isBranch&&opened) toggleOpen(key);else next=navButton(treeRooms.get(key)?.nav_parent||'');break;
      default:return;
    }
    event.preventDefault();next?.focus();
  });
  function clear() {
    dismiss();endDrag();
    showMobileUnread(false);
    staffKey=scope=selection=selectedKey=focusKey=signature=restoredSelection=null;
    selectedPath='';treeRooms.clear();children.clear();expanded.clear();
    if(manageButton)manageButton.hidden=true;
    navigation.hidden=true;tree.replaceChildren();legacy.hidden=false;
  }
  function render(options) {
    if(!options.enabled) {if(scope)clear();return false;}
    scope=options;
    if(options.staff.id!==staffKey){
      staffKey=options.staff.id;
      const stored=readOpen(staffKey);
      expanded=stored?.open||null;restoredSelection=stored?.selected||null;expandNewCases=stored?.upgrade??true;
      selectedKey=signature=focusKey=selection=null;selectedPath='';
    }
    navigation.hidden=false;legacy.hidden=true;
    if (manageButton) manageButton.hidden = !options.canOpenManagement;
    const visible=options.channels.filter(c=>!c.archived_at&&c.kind!=='direct');
    treeRooms=new Map(visible.filter(c=>options.dynamic ? c.nav_id && c.nav_visible===true : Object.hasOwn(ancestry,c.nav_id)).map(c=>{
      if(options.dynamic)return [c.nav_id,c];
      const [parent,,order]=ancestry[c.nav_id];
      return [c.nav_id,{...c,nav_parent:parent,nav_order:order}];
    }));
    const clients=visible.filter(c=>c.id && c.kind==='case' && !c.nav_id && Object.hasOwn(phaseKeys,c.case_phase));
    // A member may see a client or structural room without seeing its ancestors' conversations.
    function ensureAncestor(key) {
      if(!key || treeRooms.has(key) || !Object.hasOwn(ancestry,key)) return;
      const [parent,name,order]=ancestry[key];
      treeRooms.set(key,{nav_id:key,nav_parent:parent,nav_order:order,name});
      ensureAncestor(parent);
    }
    if(options.dynamic) {
      // An authorized room whose parent is private stays reachable without revealing that parent's title or ID.
      for(const [key,room] of treeRooms) {
        if(room.nav_parent&&!treeRooms.has(room.nav_parent))treeRooms.set(key,{...room,nav_parent:null});
      }
      for(const c of clients) {
        const key=phaseKeys[c.case_phase];
        if(!treeRooms.has(key))treeRooms.set(key,{nav_id:key,nav_parent:null,nav_order:1000,name:phaseNames[c.case_phase]});
      }
    } else {
      for(const room of [...treeRooms.values()])ensureAncestor(room.nav_parent);
      for(const c of clients)ensureAncestor(phaseKeys[c.case_phase]);
    }
    for(const room of clients){
      const key=caseKey(room.id);
      treeRooms.set(key,{...room,nav_id:key,nav_parent:phaseKeys[room.case_phase]});
    }
    children=new Map();
    for(const room of treeRooms.values()){
      const key=room.nav_parent||null;
      if(!children.has(key))children.set(key,[]);
      children.get(key).push(room);
    }
    // The mobile menu reflects all reachable chats, even when their folders are closed.
    const unreadDirect = options.channels.some(c=>c.kind==='direct' && !c.archived_at && options.channelUnread(c));
    showMobileUnread(unreadDirect || kids(null).some(hasUnread));
    for(const group of children.values())group.sort((a,b)=>{
      const aClient=a.nav_id===caseKey(a.id),bClient=b.nav_id===caseKey(b.id);
      if(aClient!==bClient)return aClient?1:-1;
      return (aClient ? (a.case_order ?? Infinity) - (b.case_order ?? Infinity) : a.nav_order-b.nav_order) ||
        collator.compare(a.name,b.name)||a.nav_id.localeCompare(b.nav_id);
    });
    if(!expanded)expanded=options.dynamic?new Set(kids(null).filter(r=>kids(r.nav_id).length).map(r=>r.nav_id)):new Set(defaultOpen);
    if(expandNewCases){
      for(const key of Object.values(phaseKeys))expanded.add(key);
      for(const room of parents(phaseKeys.active))expanded.add(room.nav_id);
      expandNewCases=false;remember();
    }
    const active=options.active;
    const canonical=active?.nav_id;
    let key=treeRooms.has(canonical)?canonical:(active?.id && treeRooms.has(caseKey(active.id))?caseKey(active.id):null);
    if (!key && active?.nav_parent && treeRooms.has(active.nav_parent))key=active.nav_parent;
    if (!key && Object.hasOwn(historicalParents,canonical)) {
      for (let parent=historicalParents[canonical];parent;parent=ancestry[parent][0]) {
        if (treeRooms.has(parent)) {key=parent;break;}
      }
    }
    const path=parents(key),pathKey=JSON.stringify(path.map(row=>row.nav_id));
    if(key!==selectedKey || active?.id!==selection || selectedPath!==pathKey){
      const currentId=active?.id||null;
      if(currentId && currentId!==restoredSelection){
        for(const room of path)expanded.add(room.nav_id);
        remember();
      }
      if(currentId)restoredSelection=null;
      selectedKey=key;selection=active?.id;selectedPath=pathKey;focusKey=key;
    }
    const next=JSON.stringify([key,Boolean(admin()),options.canOrderCases,[...treeRooms.values()].map(c=>
      [c.id,c.nav_id,c.nav_parent,c.nav_order,c.case_order,c.can_rename,c.can_post,c.name,scope.channelUnread(c)]),[...expanded]]);
    if(signature!==next){signature=next;drawTree();}
    return true;
  }
  function phaseSelect(value) {
    const field=node('select');field.name='casePhase';
    for(const [key,name] of Object.entries(phaseNames)) field.append(new Option(name,key));
    field.value=Object.hasOwn(phaseKeys,value)?value:'active';return field;
  }
  manageButton?.addEventListener('click', () => {
    if (!scope?.canOpenManagement) return;
    const phase = phaseOf(scope.active?.nav_id) || scope.active?.case_phase || 'active';
    scope.manage(null, phase);
  });
  window.WorkspaceTree={render,clear,phaseSelect,phaseOf,isFolder,reveal};
})();
