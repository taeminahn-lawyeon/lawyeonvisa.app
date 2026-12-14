// Synthetic personal lists and administrator profile controls for the loopback browser only.
function inboxBrowserFixture(person, room, root) {
  const id = n => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0');
  const teammate = {id:id(10), name:'Other member', title:'Staff', emoji:'', status:'', away:false, presence:'active', revision:4};
  const relo = {id:'626f7400-0000-4000-8000-000000000001',name:'Relo'};
  const selfProfile = {...person,self:true,presence:'active',revision:0};
  const reloProfile = {...relo,service:true,presence:'inactive'};
  const dmWrites = [];
  const roster = {
    staff:{...person, canManageStaff:true}, directory:[person,{id:teammate.id,name:teammate.name}],
    channels:[{...room, case_phase:'active', case_order:1, can_rename:true, members:[person,teammate]}],
    capabilities:{delivery:true,notificationPreferences:true,pushNotifications:true,teamDirectory:true, privateDrafts:true, messageActions:true}
  };
  const roots = [root, {...root,id:id(11),body:'Saved conversation'}].map(row => ({...row, channel_id:room.id, replies:1}));
  Object.assign(roots[1],{is_own:true,revision:0});
  const trash=[], actions=[];
  let held=false;
  const hits = roots.map((row,i) => ({...row, id:id(12+i), root_id:row.id, parent_id:row.id,
    author_name:teammate.name, author_id:teammate.id, replies:0, created_at:'2026-12-10T00:05:00Z',
    body:i ? 'Saved reply' : '@' + person.name + ' please review'}));
  const draft = {channel_id:room.id, parent_id:root.id, body:'Original draft', version:1, updated_at:root.created_at};
  const changes = [];
  const navigationWrites = [];
  const lifecycleWrites = [];
  let lifecycleVersion = 7;
  let navigationVersion = 4;
  const state = roster.channels[0];
  let rejectReceipt = false, attempted = false, seenReply = null;
  const prefs = {alert_mode:'default',show_preview:true,desktop:false,dnd_until:null};
  let override = 'default', rejectSetting = false;
  const preferenceWrites = [];
  const activity = {id:id(81),channel_id:room.id,message_id:root.id,created_at:root.created_at};
  function response(route, params, options) {
    if (route === 'channels' && options.method === 'POST') {
      const {kind,members}=JSON.parse(options.body);
      if (kind!=='direct' || members?.length!==1 || members[0]!==person.id) {
        return Response.json({error:'Unexpected direct recipient'},{status:400});
      }
      const contactRoom={id:id(71),kind:'direct',name:'나와의 대화',members:[person],can_post:true};
      dmWrites.push(members[0]);
      if (!roster.channels.some(c=>c.id===contactRoom.id)) roster.channels.push(contactRoom);
      return Response.json({id:contactRoom.id});
    }
    if (route === 'inbox' && params.get('view') === 'mentions') {
      return Response.json({messages:[{...hits[0], last_activity_at:hits[0].created_at}]});
    }
    if (route==='message-list' && params.get('view')==='deleted') {
      if(!roster.staff.canManageStaff || params.get('channel')!==room.id)return Response.json({},{status:403});
      return Response.json({items:trash,held,next:null});
    }
    if (route==='message-action') {
      const update=JSON.parse(options.body);
      actions.push(update.action);
      if(update.action==='delete' && update.messageId===roots[1].id && update.revision===0){
        const [item]=roots.splice(1,1);
        trash.push({id:item.id,channel_id:room.id,author_name:person.name,replies:1,files:1,revision:1,
          created_at:item.created_at,deleted_at:new Date().toISOString()});
        return Response.json({ok:true});
      }
      if(update.action==='purge' && !held && roster.staff.canManageStaff && update.messageId===trash[0]?.id && update.revision===1){
        trash.pop();return Response.json({ok:true});
      }
      return Response.json({},{status:403});
    }
    if (route === 'message-list' && params.get('view') === 'saved') {
      return Response.json({messages:[{...hits[1], marked_at:'2026-12-11 05:00:00.123456+00'}], next:null});
    }
    if (route === 'messages' && params.get('channel') === room.id) {
      if (!params.has('parent')) return Response.json({messages:roots, root:null, nextCursor:null});
      const index = roots.findIndex(row => row.id === params.get('parent'));
      if (index < 0) return Response.json({error:'Wrong parent'}, {status:404});
      return Response.json({root:roots[index], messages:[hits[index]], nextCursor:null});
    }
    if (route === 'read') {
      const {messageId, parentId, activityId} = JSON.parse(options.body);
      if (parentId && parentId === state.unread_root && messageId === state.unread_reply) {
        seenReply = messageId;
        Object.assign(state, {unread:0, unread_replies:0, unread_root:null, unread_reply:null, latest_unseen_reply:null});
      } else if (!parentId && messageId === roots.at(-1).id) {
        if (rejectReceipt) {
          attempted = true;
          return Response.json({error:'Retry receipt'}, {status:503});
        }
        state.first_unread_id = null;
        state.unread = state.unread_replies || 0;
        if (activityId && activityId === state.latest_unseen_reply) state.latest_unseen_reply = null;
      }
      return Response.json({ok:true});
    }
    if (route === 'drafts') {
      if (!params.has('channel')) return Response.json({drafts:[draft], next:null});
      if (params.get('channel') !== room.id || params.get('parent') !== root.id) return Response.json({version:0,body:''});
      if (options.method === 'POST') {
        const {body,version} = JSON.parse(options.body);
        if (version !== draft.version) return Response.json({...draft,conflict:true});
        draft.body = body; draft.version++;
      }
      return Response.json(draft);
    }
    if (route === 'navigation' && options.method !== 'POST') return Response.json({can_manage:roster.staff.canManageStaff,version:navigationVersion});
    if (route === 'channel-lifecycle') {
      const channel = roster.channels.find(row=>row.id===params.get('channel'));
      if (!channel || channel.id!==id(52) || !roster.staff.canManageStaff) return Response.json({error:'Unavailable'},{status:403});
      const changed = options.method==='POST';
      if (changed) {
        const update = JSON.parse(options.body);
        if (update.version!==lifecycleVersion || update.action!==(channel.archived_at?'unarchive':'archive'))
          return Response.json({error:'Unexpected archive operation'},{status:409});
        lifecycleWrites.push(update.action);
        channel.archived_at = channel.archived_at ? null : new Date().toISOString();
        channel.can_post = channel.can_rename = !channel.archived_at;
        lifecycleVersion++; navigationVersion++;
      }
      return Response.json({channel_id:channel.id,version:lifecycleVersion,changed,archived:Boolean(channel.archived_at),
        can_archive:!channel.archived_at,can_unarchive:Boolean(channel.archived_at),can_remove_members:false,can_leave:false});
    }
    if (route === 'navigation' || route === 'channel-info') {
      const update = JSON.parse(options.body);
      navigationWrites.push(update);
      if (!roster.staff.canManageStaff) return Response.json({error:'No administrator access'},{status:403});
      const channel = roster.channels.find(row=>row.id===(route==='navigation' ? update.channel : params.get('channel')));
      if (channel && route==='channel-info' && update.action==='rename' && update.expectedName===channel.name) {
        channel.name=update.name;
      } else if (channel && route==='navigation' && update.action==='move_case' && update.version===navigationVersion) {
        if (channel.id!==room.id || update.expectedPhase!=='active' || update.phase!=='active' || update.before!==null)
          return Response.json({error:'Wrong case move'},{status:400});
        channel.case_order=3;
      } else if (channel && route==='navigation' && update.action==='move' && update.version===navigationVersion) {
        const parent=roster.channels.find(row=>row.id===update.parent);
        const before=roster.channels.find(row=>row.id===update.before);
        if (!parent || !before || channel.nav_parent!==parent.nav_id || before.nav_parent!==parent.nav_id ||
            before.nav_order>=channel.nav_order) return Response.json({error:'Wrong move'},{status:400});
        [channel.nav_order,before.nav_order]=[before.nav_order,channel.nav_order];
      } else return Response.json({error:'Unexpected navigation write'},{status:400});
      return Response.json({id:channel.id,changed:true,version:++navigationVersion});
    }
    if (route === 'delivery') {
      if (options.method === 'POST') {
        const update=JSON.parse(options.body);
        if (rejectSetting) {
          rejectSetting = false;
          return Response.json({error:'Setting rejected'},{status:400});
        }
        if (update.action === 'preferences') {
          preferenceWrites.push(update);
          prefs.alert_mode=update.alert_mode; prefs.show_preview=update.show_preview;
        } else if (update.action === 'settings' && update.mode === 'dnd') {
          prefs.dnd_until=update.until;
        } else if (update.action === 'settings' && update.channel === room.id) {
          override=update.mode;
        } else return Response.json({error:'Unexpected action'},{status:400});
        return Response.json({ok:true});
      }
      if(params.get('view')==='settings') return Response.json({...prefs,
        mode:params.get('channel')===room.id ? override : 'default',
        overrides:override==='default' ? [] : [{channel_id:room.id,mode:override}]});
      return Response.json({prefs,messages:[],reminders:[],cursor:new Date().toISOString(),more:false});
    }
    if (route === 'push-notifications') return Response.json({unread:1,items:[{...activity,
      sender:prefs.show_preview?'Fixture Sender':null,label:prefs.show_preview?'Sample text':'새 메시지가 있습니다.'}],next:null});
    if (route === 'team-directory') {
      if (options.method !== 'POST') return Response.json({people:[selfProfile,teammate,reloProfile]});
      const update = JSON.parse(options.body);
      if (update.action === 'heartbeat') return Response.json({ok:true});
      changes.push(update);
      if (!roster.staff.canManageStaff || update.action !== 'save' || update.staff_id !== teammate.id ||
          update.revision !== teammate.revision) return Response.json({error:'Unexpected profile update'}, {status:403});
      teammate.title = update.title; teammate.status = update.status;
      return Response.json({revision:++teammate.revision});
    }
  }

  async function exercise({until, check, byId}) {
    const panel = byId('thread-feed'), dialog = byId('workspace-dialog'), editor = byId('reply-form').elements.body;
    const fitsDialog = () => dialog.clientWidth > 0 && dialog.scrollWidth <= dialog.clientWidth + 1 &&
      dialog.getBoundingClientRect().left >= -1 && dialog.getBoundingClientRect().right <= innerWidth + 1;
    const buttons = ['inbox-mentions','saved-open','drafts-open'];
    const selected = key => panel.getClientRects().length && !dialog.open && byId('thread').hidden &&
      buttons.every(id => (byId(id).getAttribute('aria-current') === 'page') === (key === id)) &&
      byId('thread-feed-title').textContent.replace(/\s/g,'') === byId(key).textContent.replace(/\s/g,'');
    await until(() => editor.value === draft.body, 'The existing reply draft was not restored');
    const contactRow = member => byId('direct').querySelector('[data-presence-person="'+member.id+'"]');
    const activeDot = (member=teammate) => contactRow(member)?.querySelector('.nav-avatar .presence-dot:not([hidden]):not(.is-inactive)');
    const inactiveDot = member => contactRow(member)?.querySelector('.nav-avatar .presence-dot.is-inactive:not([hidden])');
    await until(activeDot,'A teammate without a DM did not show active status');
    await until(()=>activeDot(person) && !contactRow(relo),'Unexpected personal contact before a DM was created');
    // Edit the selected channel without navigating to it or marking it read.
    const folder={...room,id:id(51),name:'Operations',nav_id:'operations',nav_order:1,nav_visible:true,can_rename:true};
    const child={...folder,id:id(52),name:'Staff reports',nav_id:'reports',nav_parent:'operations',nav_custom:true,
      members:[person,relo]};
    const sibling={...child,id:id(53),name:'Team travel',nav_id:'travel',nav_order:2};
    const otherCase={...state,id:id(54),name:'Another case',case_order:2};
    const activeFolder={...folder,id:id(55),name:'Current matters',nav_id:'active_cases',nav_order:1};
    folder.nav_order=2;
    const dm={id:id(56),kind:'direct',name:teammate.name,members:[person,teammate],unread:1};
    const historicalReloDM={...dm,id:id(57),name:relo.name,members:[person,relo],unread:1};
    roster.channels.push(folder,child,sibling,otherCase,activeFolder,dm,historicalReloDM,
      {...dm,id:id(58),name:'Small group',is_group_dm:true,members:[person,teammate,{id:id(59),name:'Third member'}],unread:0});
    Object.assign(roster.capabilities,{channelNavigation:true,editableNavigation:true,caseOrder:true,channelLifecycle:true});
    window.dispatchEvent(new Event('online'));
    const management=byId('workspace-tree-manage');
    await until(()=>!management.hidden,'Admin had no channel management');
    check(activeDot()?.closest('button')?.querySelector('.unread-dot') && byId('direct').querySelectorAll('.presence-dot').length===2,
      'Unread status hid the activity dot, a contact was duplicated, or a group had a personal status');
    check(!byId('direct').textContent.includes(relo.name) && byId('direct').textContent.includes('Small group'),
      'Existing 1:1 service room was shown or a human group conversation was lost');
    const green=activeDot(),red=green.closest('button').querySelector('.unread-dot');
    const badge=green.getBoundingClientRect(),unread=red.getBoundingClientRect();
    check(badge.width>0 && badge.width===badge.height && badge.width===unread.width &&
      badge.right<unread.left && getComputedStyle(green).backgroundColor!==getComputedStyle(red).backgroundColor,
      'Active and unread badges must be distinct and the same size');
    const visibleTimes=()=>byId('direct').querySelectorAll('.presence-time:not([hidden])');
    const dmTime=()=>byId('direct').querySelector('[data-presence-person="'+teammate.id+'"] .presence-time:not([hidden])');
    check(!visibleTimes().length,'An active teammate, group or Relo showed an elapsed time');
    teammate.presence='inactive';
    for (const [minutes,days,label] of [[8,1,'8분 전'],[120,0,'2시간 전'],[null,1,'어제'],[null,3,'3일 전']]) {
      Object.assign(teammate,{last_active_minutes:minutes,last_active_days:days});
      window.dispatchEvent(new Event('online'));
      await until(()=>dmTime()?.textContent===label,'Wrong last activity label, expected '+label);
      const time=dmTime(), name=time.previousElementSibling, dot=time.nextElementSibling;
      check(!activeDot() && visibleTimes().length===1 && name?.matches('.nav-name') && dot?.matches('.unread-dot'),
        'Last activity must follow the name, precede unread status and appear only on the inactive personal DM');
      const text=time.getBoundingClientRect(), left=name.getBoundingClientRect(), right=dot.getBoundingClientRect();
      check(text.width>0 && left.width>0 && right.width>0 && left.right<=text.left && text.right<=right.left &&
        text.top<right.bottom && text.bottom>right.top && text.top<left.bottom && text.bottom>left.top &&
        time.scrollWidth<=time.clientWidth+1 && time.closest('button').scrollWidth<=time.closest('button').clientWidth+1,
        'DM name, last activity and unread dot must fit on one line');
    }
    Object.assign(teammate,{last_active_minutes:null,last_active_days:null});
    window.dispatchEvent(new Event('online'));
    await until(()=>!visibleTimes().length && !activeDot(),'Absent last activity retained a stale time or implied active status');
    Object.assign(teammate,{last_active_minutes:8,last_active_days:0});
    window.dispatchEvent(new Event('online'));
    await until(()=>dmTime()?.textContent==='8분 전','Last activity did not return when available');
    Object.assign(teammate,{presence:'active',last_active_minutes:null,last_active_days:null});
    window.dispatchEvent(new Event('online'));
    await until(()=>activeDot() && !visibleTimes().length,'An active teammate retained a stale last activity time');
    teammate.away=true;
    window.dispatchEvent(new Event('online'));
    await until(()=>!activeDot() && !visibleTimes().length,'Away teammate still showed personal activity');
    teammate.away=false;
    window.dispatchEvent(new Event('online'));
    await until(activeDot,'Returning teammate did not regain the activity dot');
    Object.assign(selfProfile,{presence:'inactive',last_active_minutes:120,last_active_days:0});
    Object.assign(reloProfile,{presence:'inactive',last_active_minutes:9,last_active_days:0});
    window.dispatchEvent(new Event('online'));
    await until(()=>inactiveDot(person) && contactRow(person)?.getAttribute('aria-description')==='마지막 접속 2시간 전' &&
      !contactRow(relo),'Missing self last activity or unexpected service contact');
    selfProfile.presence='active';reloProfile.presence='active';
    window.dispatchEvent(new Event('online'));
    await until(()=>activeDot(person) && !contactRow(relo) && !visibleTimes().length,'Active contacts kept obsolete times');
    management.click();
    const field=name=>dialog.querySelector('[name="'+name+'"]');
    const setSelect=(name,value)=>{
      const select=field(name);select.value=value;
      check(select.value===value,'Missing channel option '+value);
      select.dispatchEvent(new Event('change',{bubbles:true}));
    };
    const action=key=>dialog.querySelector('button[data-action="'+key+'"]');
    const result=channel=>dialog.querySelector('.navigation-admin-result[data-channel="'+channel.id+'"]');
    const info=channel=>dialog.querySelector('.navigation-admin-info[data-channel="'+channel.id+'"]');
    const orderMatches=(...channels)=>[...dialog.querySelectorAll('.navigation-admin-result')]
      .map(button=>button.dataset.channel).join()===channels.map(channel=>channel.id).join();
    await until(()=>info(room) && action('create') && action('archive'),'Lost the active channel or management shortcuts');
    check(!/업무 채널|사건 채널/.test(dialog.textContent) && fitsDialog(),'Channel management retained split labels or horizontal overflow');
    check(orderMatches(activeFolder,state,otherCase,folder,child,sibling),'Channel management split off the cases instead of following the sidebar');
    action('move').click();
    check(field('casePhase')?.selectedOptions[0].textContent===activeFolder.name,'Move ignored the current folder name');
    action('overview').click();
    result(folder).click();
    check(info(folder) && action('rename') && !action('notify') && !action('invite') && !action('lifecycle'),
      'A folder offered conversation actions or could not be renamed');
    const find=field('channelSearch');
    find.value='Operations reports';find.dispatchEvent(new Event('input'));
    dialog.querySelector('.navigation-admin-result').click();
    check(info(child)?.textContent.includes('Relo'),'Path search or membership was lost');
    action('rename').click();
    check(dialog.querySelector('button[type=submit]').disabled,'An unchanged name could be saved');
    action('overview').click();
    action('create').click();
    check(field('parent').value===folder.id,'Creating a new channel would hide the current conversation');
    check(field('name') && !field('kind') && !/업무 채널|사건 채널/.test(dialog.textContent),'Channel creation still needs a type');
    field('name').value='New conversation';
    field('name').dispatchEvent(new Event('input',{bubbles:true}));
    setSelect('parent',activeFolder.id);
    check(field('name').value==='New conversation' && !field('kind') && !dialog.querySelector('button[type=submit]').disabled,
      'A phase destination required a separate creation flow or lost the channel name');
    setSelect('parent',child.id);
    check(field('confirmFolder') && !field('confirmFolder').checked,'Conversation converted to a folder silently');
    action('overview').click();
    action('notify').click();
    await until(()=>field('mode') && dialog.textContent.includes(child.name),'Selected another channel but alerts used the active one');
    dialog.querySelector('.dialog-close').click();

    // Exercise the sidebar directly. These edits must not select the target conversation.
    const node=channel=>byId('workspace-tree').querySelector('[role=treeitem][data-nav="'+(channel.nav_id || 'matter:'+channel.id)+'"]');
    const precedes=(left,right)=>Boolean(node(left)?.compareDocumentPosition(node(right)) & Node.DOCUMENT_POSITION_FOLLOWING);
    const contextMenu=()=>node(child).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
    if (byId('nav-open').getClientRects().length) byId('nav-open').click();
    check(node(child)?.draggable && node(sibling)?.draggable,'Administrator cannot reorder sibling channels');
    contextMenu();
    node(child).dispatchEvent(new KeyboardEvent('keydown',{key:'F2',bubbles:true,cancelable:true}));
    check(!dialog.open && !document.querySelector('.workspace-tree-menu,.workspace-tree-more'),'Sidebar retained a second management menu');
    management.click();
    await until(()=>result(child),'Channel was missing from management');
    result(child).click();
    action('rename').click();
    check(field('name')?.value===child.name && fitsDialog(),'Renaming selected the wrong channel or requires horizontal scrolling');
    field('name').value='Revised reports';
    field('name').dispatchEvent(new Event('input',{bubbles:true}));
    dialog.querySelector('button[type=submit]').click();
    await until(()=>!dialog.open && node(child)?.textContent.includes('Revised reports'),'Rename did not refresh the sidebar');
    function drag(from,to,fraction,position) {
      const source=node(from),target=node(to),row=target.closest('.workspace-tree-row');
      const rect=row.getBoundingClientRect(),dataTransfer=new DataTransfer();
      const event=type=>new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,
        clientX:rect.left+rect.width/2,clientY:rect.top+rect.height*fraction});
      source.dispatchEvent(event('dragstart'));
      target.dispatchEvent(event('dragover'));
      check(row.dataset.drop===position,'Incorrect drag destination indicator for '+position);
      target.dispatchEvent(event('drop'));
      source.dispatchEvent(event('dragend'));
    }
    drag(sibling,child,0.1,'before');
    await until(()=>precedes(sibling,child),
      'Dropping before a sibling did not save and refresh the order');
    check(navigationWrites.length===2 && navigationWrites[1].channel===sibling.id &&
      navigationWrites[1].parent===folder.id && navigationWrites[1].before===child.id,'Move used the wrong channel or position');
    check(precedes(state,otherCase),'The case list ignored the saved order');
    drag(state,otherCase,0.9,'after');
    await until(()=>precedes(otherCase,state) && state.case_order===3,'Dropping after a case did not persist the order');
    check(navigationWrites.length===3 && navigationWrites[2].action==='move_case','Case drag used the wrong operation');
    drag(folder,child,0.5,'invalid');
    check(!dialog.open && navigationWrites.length===3,'Moving a folder inside its own child was allowed');
    drag(child,sibling,0.5,'inside');
    await until(()=>dialog.open && field('confirmFolder'),'Dropping onto a conversation skipped folder consent');
    check(!field('confirmFolder').checked && dialog.querySelector('button[type=submit]').disabled,
      'Drag converted a conversation to a folder without permission');
    dialog.querySelector('.dialog-close').click();
    for (const restoring of [false,true]) {
      management.click();
      await until(()=>action('archive'),'Archive unavailable in channel management');
      action('archive').click();
      check(!result(folder) && !result(activeFolder),'A parent or a phase heading could be archived');
      check(orderMatches(otherCase,state,sibling,...(restoring?[]:[child])),'Archive selection lost the channel order after dragging');
      if (restoring) {
        check(!result(child),'Archived channel remained eligible for archive');
        action('archived').click();
      }
      await until(()=>result(child),'Missing archive or restore candidate');
      result(child).click();
      const submit=()=>dialog.querySelector('.channel-lifecycle button.primary');
      await until(submit,'Channel management did not request archive confirmation');
      check(dialog.textContent.includes(child.name) && lifecycleWrites.length===Number(restoring),
        'Archive was committed without confirmation or selected the wrong channel');
      submit().click();
      await until(()=>!dialog.open && Boolean(node(child))===restoring,'Archive change did not update the sidebar');
    }
    check(lifecycleWrites.join(',')==='archive,unarchive' && precedes(sibling,child) && child.nav_parent===folder.nav_id,
      'Archiving lost the saved parent or sibling order');
    management.click();
    await until(()=>result(child),'Restored channel unavailable in management');
    result(child).click();
    check(action('move'),'Channel management did not offer a move');
    roster.staff.canManageStaff=false;
    window.dispatchEvent(new Event('online'));
    await until(()=>management.hidden && !dialog.open && !node(child)?.draggable &&
      !byId('workspace-tree').querySelector('.workspace-tree-more'),'Losing administrator access left edit controls active');
    contextMenu();
    node(child).dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));
    management.click();
    check(!document.querySelector('.workspace-tree-menu') && !dialog.open && navigationWrites.length===3 &&
      byId('channel-title').textContent===room.name && editor.value===draft.body,
      'Revoked shortcuts still worked or sidebar edits changed the active conversation');
    if (byId('workspace').dataset.nav==='open') byId('nav-close').click();
    roster.staff.canManageStaff=true;
    roster.channels.splice(1);
    Object.assign(roster.capabilities,{channelNavigation:false,editableNavigation:false,caseOrder:false,channelLifecycle:false});
    window.dispatchEvent(new Event('online'));
    await until(()=>management.hidden && !byId('manage-members').hidden,'Failed to restore the legacy sidebar');
    const typed = 'New version of the reply draft';
    editor.value = typed;
    editor.dispatchEvent(new Event('input',{bubbles:true}));
    await until(() => draft.body === typed, 'Typed reply did not sync');

    for (const [i,hit] of hits.entries()) {
      const key = buttons[i];
      byId(key).click();
      const entry = () => [...panel.querySelectorAll('.thread-entry')].find(row => row.textContent.includes(hit.body));
      await until(() => selected(key) && entry()?.querySelector('.thread-entry-open'), key + ' did not open in the center pane');
      entry().querySelector('.thread-entry-open').click();
      await until(() => !byId('thread').hidden && byId('replies').textContent.includes(hit.body) &&
        new URLSearchParams(location.search).get('thread') === hit.parent_id, key + ' opened the wrong thread');
      byId('thread-close').click();
      await until(() => selected(key) && entry(), 'Closing the thread did not preserve ' + key);
    }
    byId('drafts-open').click();
    await until(() => selected('drafts-open') && panel.querySelector('.draft-entry-open')?.textContent.includes(typed),
      'Draft list did not show updated text in the center pane');
    panel.querySelector('.draft-entry-open').click();
    await until(() => !byId('thread').hidden && editor.value === typed &&
      new URLSearchParams(location.search).get('thread') === root.id, 'Draft opened in the wrong reply composer');

    byId('drafts-open').click();
    await until(() => selected('drafts-open'), 'Could not return to drafts');
    roster.capabilities.privateDrafts = false;
    window.dispatchEvent(new Event('online'));
    await until(() => panel.hidden && byId('drafts-open').hidden && !panel.querySelector('.draft-entry'), 'Revoked draft access kept private text on screen');
    const manage = byId('manage-members');
    check(!byId('team-directory-open') && !manage.hidden, 'Expected one team management entry for administrators');
    manage.click();
    const row = () => dialog.querySelector('.directory-person[data-person="' + teammate.id + '"]');
    await until(() => dialog.open && row()?.querySelector('.directory-edit') && dialog.querySelector('input[type=email]'),
      'Directory, profile editing and staff approval are not in the same view');
    row().querySelector('.directory-edit').click();
    const form = dialog.querySelector('.directory-editor');
    check(form.elements.title.value === teammate.title, 'Wrong profile selected');
    form.elements.title.value = 'Team lead';
    form.elements.status.value = 'In a meeting';
    form.requestSubmit();
    await until(() => row()?.textContent.includes('Team lead') && row().textContent.includes('In a meeting'),
      'Edited profile did not refresh in team management');
    check(changes.length === 1 && changes[0].staff_id === teammate.id && changes[0].revision === 4,
      'Profile change used the wrong member or revision');
    roster.staff.canManageStaff = false;
    window.dispatchEvent(new Event('online'));
    await until(() => manage.hidden && !dialog.open, 'Losing administrator access left team management open');
    manage.click();
    check(!dialog.open && !byId('team-directory-open'), 'A regular member could still open profile controls');
    const options=async()=>{
      check(!byId('notification-settings').hidden, 'Member cannot access personal notification settings');
      byId('notification-settings').click();
      await until(()=>dialog.open && dialog.querySelector('[name=alert_mode]') && dialog.querySelector('[name=show_preview]'),
        'No personal settings');
      return [dialog.querySelector('[name=alert_mode]'),dialog.querySelector('[name=show_preview]')];
    };
    const close=()=>dialog.querySelector('.dialog-close').click();
    const inbox=async()=>{
      byId('notification-inbox').click();
      await until(()=>dialog.querySelector('.picker-item'),'No notification item');
      return dialog.textContent;
    };
    const shown=await inbox();
    check(shown.includes('Fixture Sender') && shown.includes('Sample text'),'Missing default preview');close();
    const [mode,preview]=await options();
    check(preview.checked && mode.value==='default','Wrong default alert choice');
    const choose=(select,value)=>{
      check(select && !select.disabled,'Missing or disabled alert control');
      select.value=value;
      check(select.value===value,'Missing alert option');
      select.dispatchEvent(new Event('change',{bubbles:true}));
    };
    choose(mode,'mentions');
    await until(()=>prefs.alert_mode==='mentions' && !mode.disabled,'Account mode did not save immediately');
    preview.click();
    await until(()=>!prefs.show_preview && !preview.disabled,'Preview did not save immediately');
    check(preferenceWrites.length===2 && preferenceWrites[0].show_preview && preferenceWrites[1].alert_mode==='mentions',
      'Account settings were duplicated or overwritten');
    const picker=()=>dialog.querySelector('[name=notification_channel]');
    const exception=()=>dialog.querySelector('.notification-overrides select[data-channel="'+room.id+'"]');
    choose(picker(),room.id);
    choose(dialog.querySelector('[name=mode]'),'all');
    await until(()=>override==='all' && exception()?.value==='all','New channel exception not listed');
    close();
    const [saved,hidden]=await options();
    check(!hidden.checked && saved.value==='mentions' && exception()?.value==='all','Lost account or channel preference');
    check(fitsDialog(),'Channel notification settings require horizontal scrolling');
    rejectSetting=true;
    choose(exception(),'mute');
    await until(()=>dialog.querySelector('.notification-status[data-state=error]') && exception()?.value==='all' &&
      !exception().disabled && override==='all','Failed change was not reported and rolled back');
    choose(exception(),'default');
    await until(()=>override==='default' && !exception() && !picker().hidden,'Reset did not restore channel inheritance');
    const quiet=duration=>dialog.querySelector('.notification-quiet button[data-duration="'+duration+'"]');
    quiet(30).click();
    await until(()=>Date.parse(prefs.dnd_until)>Date.now() && !quiet(0).hidden && !quiet(0).disabled,'Could not start quiet time');
    quiet(0).click();
    await until(()=>prefs.dnd_until===null && quiet(0).hidden,'Could not stop quiet time');
    check(preferenceWrites.length===2 && prefs.alert_mode==='mentions' && !prefs.show_preview,
      'Changing channel or quiet time modified the account defaults');
    close();
    byId('channel-details').click();
    const channelAlerts=[...dialog.querySelectorAll('.channel-properties button')].find(button=>button.textContent.includes('알림'));
    check(channelAlerts,'A member cannot change their own alerts from channel details');
    channelAlerts.click();
    await until(()=>dialog.querySelector('[name=mode]')?.value==='default' && dialog.textContent.includes(room.name),
      'Channel details lost the selected conversation or failed to reflect reset');
    close();
    const masked=await inbox();
    check(!masked.includes('Fixture Sender') && !masked.includes('Sample text'),'Notification leaked hidden details');close();

    const sidebar = () => byId('channels').querySelector('button');
    const dot = () => sidebar()?.querySelector('.unread-dot');
    const divider = () => byId('messages').querySelector('.unread-divider');
    const shortcut = byId('unread-replies');
    const added = {...roots[1],id:id(16),body:'New channel post',replies:0};
    roots.push(added);
    rejectReceipt = true;
    Object.assign(state,{first_unread_id:added.id,unread:1,latest_unseen_reply:null});
    window.dispatchEvent(new Event('online'));
    await until(dot, 'Missing channel dot');
    sidebar().click();
    await until(() => attempted && divider() && dot(), 'Unconfirmed read removed the divider or dot');
    rejectReceipt = false;
    window.dispatchEvent(new Event('focus'));
    await until(() => !divider() && !dot(), 'Read receipt left a divider or dot in place');
    sidebar().click();
    await until(() => byId('messages').textContent.includes(added.body), 'Channel did not reopen');
    check(!divider() && !dot(), 'Confirmed activity appeared unread when reopening');

    // Same top-level message, new activity in a closed thread.
    Object.assign(state,{unread:1,unread_replies:1,unread_root:roots[1].id,
      unread_reply:hits[1].id,latest_unseen_reply:hits[1].id});
    window.dispatchEvent(new Event('online'));
    await until(() => !shortcut.hidden && !dot() && !state.latest_unseen_reply,
      'Checking an open channel did not acknowledge new thread activity');
    check(!seenReply && shortcut.querySelector('.unread-dot') && !/\d/.test(shortcut.textContent),
      'Channel visit consumed an unseen thread or left a count');
    shortcut.click();
    await until(() => seenReply === hits[1].id && shortcut.hidden && !dot(),
      'Opening the unread reply did not clear its marker');
    const rootSelector='[data-message-id="'+roots[1].id+'"]';
    document.querySelector('#replies '+rootSelector+' .message-more').click();
    document.querySelector('.message-menu .is-danger').click();
    check(dialog.querySelector('.delete-message-note')?.textContent.includes('답글'),'Missing thread deletion warning');
    dialog.querySelector('.message-delete-confirm').click();
    await until(()=>actions.length===1 && byId('thread').hidden && !dialog.open && !document.querySelector(rootSelector),
      'Deleting a thread left a message or its replies visible');
    check(!byId('messages').textContent.includes('삭제한 메시지입니다') && byId('messages').textContent.includes(added.body),
      'A deleted stub remained or a neighboring message disappeared');
    const adminList=()=>[...dialog.querySelectorAll('button')].find(btn=>btn.textContent==='삭제한 메시지');
    byId('channel-details').click();
    check(!adminList(),'Member could open deleted messages');close();
    roster.staff.canManageStaff=true;roster.capabilities.deletedMessages=true;
    window.dispatchEvent(new Event('online'));
    await until(()=>!manage.hidden,'Administrator was not restored');
    const openList=async()=>{
      byId('channel-details').click();adminList().click();
      await until(()=>dialog.querySelector('.deleted-entry'),'No admin list');
      check(!dialog.textContent.includes('Saved conversation'),'Removed content leaked into the deleted list');
    };
    held=true;await openList();
    check(!dialog.querySelector('.deleted-open'),'Purge allowed under hold');close();
    held=false;await openList();
    dialog.querySelector('.deleted-open').click();
    check(dialog.querySelector('.deleted-confirm').textContent.includes('첨부파일 1개'),'Purge scope missing');
    dialog.querySelector('.deleted-confirm .secondary').click();
    check(actions.length===1 && trash.length===1,'Cancel still purged');
    dialog.querySelector('.deleted-open').click();
    dialog.querySelector('.deleted-confirm .message-delete-confirm').click();
    await until(()=>!dialog.querySelector('.deleted-entry') && actions.join(',')==='delete,purge' && !trash.length,
      'Administrator could not purge a previously deleted thread');
    close();
    // A room with a disabled peer can have only the current account in its visible members.
    roster.channels.push({id:id(70),kind:'direct',name:'개인 메시지',members:[person],can_post:true},historicalReloDM);
    roster.directory.push(relo);
    state.members.push(relo);
    window.dispatchEvent(new Event('online'));
    await until(()=>!contactRow(relo) && [...byId('direct').querySelectorAll('.nav-name')].some(n=>n.textContent==='개인 메시지'),'Missing historical direct');
    byId('new-direct').click();
    check(!dialog.textContent.includes(relo.name) && dialog.textContent.includes(teammate.name),'Legacy DM picker included Relo or lost a human');
    close();
    roster.capabilities.sharing=true;
    window.dispatchEvent(new Event('online'));
    await until(()=>window.MessengerSharing.enabled(),'Group DM picker unavailable');
    byId('new-direct').click();
    const choice=member=>dialog.querySelector('[data-presence-person="'+member.id+'"] input');
    check(choice(person) && !dialog.textContent.includes(relo.name),'Group DM picker included Relo or lost the self DM');
    choice(person).click();
    check(choice(teammate).disabled,'Self DM allowed another recipient');
    close();
    const messageMenu=byId('messages').querySelector('.message-more');
    messageMenu.click();
    [...document.querySelectorAll('.message-menu button')].find(b=>b.textContent==='메시지 전달').click();
    const target=value=>dialog.querySelector('option[value="'+value+'"]');
    check(target('person/'+person.id) && !target('person/'+relo.id) && !target('room/'+historicalReloDM.id),
      'Forwarding lost the self destination or allowed a service contact or room');
    close();
    contactRow(person).click();
    await until(()=>new URLSearchParams(location.search).get('channel')===id(71) && byId('channel-title').textContent===person.name+' (나)',
      'Wrong contact conversation for self');
    check(byId('direct').querySelectorAll('[data-presence-person="'+person.id+'"]').length===1,'Duplicate self contact after creating a DM');
    contactRow(person).click();
    check(dmWrites.length===1 && dmWrites[0]===person.id,'Opening a saved contact used the wrong recipient or recreated a DM');
    history.pushState(null,'','?channel='+historicalReloDM.id);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await until(()=>byId('channel-title').textContent===room.name && !location.search.includes(historicalReloDM.id),
      'An old service DM link opened the retired conversation');
    const composer=byId('channel-form').elements.body;
    composer.value='';composer.focus();composer.setRangeText('@Re',0,0,'end');
    composer.dispatchEvent(new Event('input',{bubbles:true}));
    check(document.querySelector('.team-mention-option')?.textContent==='@Relo',
      'Removing the direct contact disabled Relo mentions in a shared channel');
  }
  return {roster, response, exercise};
}
