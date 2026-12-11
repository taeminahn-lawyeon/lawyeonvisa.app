// Synthetic rooms served only by the loopback browser test.
function threadFeedFixture(room, root) {
  const id = n => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0');
  const business = {...room, id:id(3), name:'사업관리', nav_id:'business', nav_visible:true, nav_order:1};
  const folder = {...business, id:id(4), name:'진행 사건', nav_id:'active_cases', nav_parent:'business'};
  const client = {...room, id:id(5), name:'Case QA', case_phase:'active'};
  const source = {...business, id:room.id, name:room.name, nav_id:'inquiries', nav_parent:'business', nav_order:2};
  const custom = {...business, id:id(11), name:'영업', nav_id:'qa-sales', nav_parent:'business', nav_order:3};
  const posts = {...business, id:id(12), name:'아티클 발행', nav_id:'qa-posts', nav_parent:custom.nav_id};
  const dm = {...room, id:id(13), kind:'direct', name:'QA Direct', unread:2};
  const archived = {...room, id:id(14), name:'QA Past', archived_at:'2026-11-30T00:00:00Z', unread:15};
  client.unread = 4;
  posts.unread = 100;
  custom.unread = 22; // A parent is only a disclosure, even if it was once a chat.
  const roots = [
    {...root, channel_id:source.id, replies:1},
    {...root, id:id(6), channel_id:client.id, body:'Other channel root', replies:1}
  ];
  const replies = roots.map((row, i) => ({...row, id:id(7+i), parent_id:row.id,
    created_at:'2026-12-10T00:05:00Z', replies:0, body:'Latest response ' + i}));
  const roster = {channels:[source, business, folder, client, custom, posts, dm, archived],
    capabilities:{channelNavigation:true, editableNavigation:true, messageActions:true, personalWorkspace:true,
      attachments:{max_files:4,max_total_bytes:10485760}}};
  const posted = [];
  function response(route, params, options) {
    if (route === 'inbox' && params.get('view') === 'threads') {
      return Response.json({messages:roots.map(row => ({...row, root_id:row.id, last_activity_at:replies.findLast(r => r.parent_id === row.id).created_at}))});
    }
    if (route === 'personal-workspace') {
      if (params.get('view') === 'personal') return Response.json({rooms:[], sections:[], following:[{root_id:roots[1].id, channel_id:client.id}]});
      if (params.get('view') === 'threads') return Response.json({threads:[{...roots[1],root_id:roots[1].id,unread:1,last_activity:replies[1].created_at}],next:null});
      return Response.json({ok:true});
    }
    const row = roots.find(r => r.channel_id === params.get('channel'));
    if (!row) return;
    const parent = params.get('parent');
    if (route === 'reaction') {
      const {messageId, emoji, active} = JSON.parse(options.body);
      if (messageId !== row.id) return Response.json({error:'Wrong reaction target'}, {status:400});
      row.reactions = active ? [{emoji, mine:true, count:1}] : [];
      return Response.json({reactions:row.reactions});
    }
    if (route !== 'messages') return;
    if (options.method === 'POST') {
      const payload = JSON.parse(options.body);
      posted.push({channel:row.channel_id, parent});
      const added = {...row, id:id(10), parent_id:parent, body:payload.body, replies:0, created_at:'2026-12-10T00:10:00Z'};
      replies.push(added);
      row.replies++;
      return Response.json({id:added.id});
    }
    if (!parent) return Response.json({root:null, messages:[row]});
    if (parent !== row.id) return Response.json({error:'Wrong thread'}, {status:404});
    return Response.json({root:row, messages:replies.filter(r => r.parent_id === parent), nextCursor:null});
  }

  async function exercise({until, check, byId}) {
    const nav = channel => document.querySelector('#workspace-tree [role=treeitem][data-nav="' + channel.nav_id + '"]');
    const tree = () => nav(folder);
    const child = () => document.querySelector('#workspace-tree [data-channel="' + client.id + '"]');
    const initial = location.href;
    function toggleParent(channel, target, expanded) {
      nav(channel).querySelector(target).click();
      check(nav(channel).getAttribute('aria-expanded') === String(expanded) &&
        (!nav(source) || nav(source).getAttribute('aria-current') === 'page') &&
        location.href === initial && byId('channel-title').textContent === room.name && !byId('thread').hidden,
        'Parent click changed the current conversation or did not toggle ' + channel.name);
    }
    const dot = element => element?.querySelector('.unread-dot');
    const mobile = ['nav-open', 'feed-nav'].map(byId);
    function checkUnread(element) {
      const mark = dot(element);
      check(mark && !mark.hidden && !mark.textContent && element.querySelectorAll('.unread-dot').length === 1,
        'Expected one empty unread dot on ' + (element.id || element.textContent));
      const style = getComputedStyle(mark);
      check(style.width === style.height && parseFloat(style.width) > 0 && style.borderRadius === '50%' &&
        style.backgroundColor !== 'rgba(0, 0, 0, 0)', 'Unread indicator is not a filled circle');
      const button = mark.closest('button');
      const label = button.getAttribute('aria-label');
      check(mark.getAttribute('aria-hidden') === 'true' && label?.includes('읽지 않은') &&
        !/\d/.test(label + button.title + button.textContent), 'Missing unread label or numerical badge present');
    }
    checkUnread(child());
    checkUnread(nav(custom));
    check(!dot(nav(business)) && !dot(tree()), 'Expanded folders duplicated their descendants’ unread dots');
    checkUnread(byId('direct'));
    check(Number(getComputedStyle(child().querySelector('.nav-name')).fontWeight) >= 700,
      'Unread client channel is missing bold emphasis');
    mobile.forEach(checkUnread);
    toggleParent(business, '.nav-name', false);
    checkUnread(nav(business));
    check(!nav(custom), 'Top-level collapse left descendants visible');
    toggleParent(business, '.workspace-tree-mark', true);
    toggleParent(custom, '.nav-name', true);
    check(!dot(nav(custom)), 'Expanded folder duplicated its child dot');
    checkUnread(nav(posts));
    check(nav(posts)?.getAttribute('aria-level') === '3', 'Custom child did not appear at the third level');
    toggleParent(custom, '.workspace-tree-mark', false);
    check(!nav(posts), 'Second-level collapse left descendants visible');
    check(tree()?.getAttribute('aria-expanded') === 'true' && child(), 'Missing active case folder or client');
    tree().querySelector('.nav-name').click();
    check(tree().getAttribute('aria-expanded') === 'false' && !child() && location.href === initial,
      'Clicking the folder label did not just collapse its children');
    checkUnread(tree());
    check(!dot(nav(business)), 'The root duplicated the collapsed case folder dot');
    tree().click();
    check(child()?.getAttribute('aria-level') === '3' && location.href === initial, 'Case tree did not reopen in place');

    client.unread = posts.unread = 0;
    window.dispatchEvent(new Event('online'));
    await until(() => !dot(child()) && !dot(nav(custom)), 'Read channels retained dots after a roster update');
    checkUnread(byId('direct'));
    mobile.forEach(checkUnread); // An unread DM alone must keep the mobile indicator.
    dm.unread = 0;
    posts.unread = 1;
    window.dispatchEvent(new Event('online'));
    await until(() => !dot(byId('direct')) && dot(nav(custom)), 'Unread status did not transfer to the nested channel');
    mobile.forEach(checkUnread); // A collapsed unread channel alone must keep it, too.
    posts.unread = 0;
    window.dispatchEvent(new Event('online'));
    await until(() => !dot(nav(custom)) && mobile.every(button => !dot(button) &&
      !button.getAttribute('aria-label').includes('읽지 않은')), 'Read, archived or folder-only messages left a mobile dot');
    check(!document.querySelector('.unread-count'), 'Numeric unread badges are still present');

    const sidebar = byId('inbox-threads'), feed = () => byId('thread-feed');
    const shown = () => feed()?.getClientRects().length && byId('thread').hidden && !byId('workspace-dialog').open;
    const entry = i => [...feed().querySelectorAll('.thread-entry')].find(el => el.textContent.includes(roots[i].body));
    sidebar.click();
    await until(shown, 'Threads did not replace the conversation in the main pane');
    const refresh = byId('workspace-refresh');
    const box = refresh.getBoundingClientRect();
    check(!refresh.disabled && refresh.tabIndex >= 0 && refresh.contains(document.elementFromPoint(
      box.left + box.width / 2, box.top + box.height / 2)), 'Workspace refresh is not reachable');
    check(sidebar.getAttribute('aria-current') === 'page', 'Sidebar does not identify the active threads view');
    await until(() => roots.every((_, i) => entry(i)?.textContent.includes(replies[i].body)), 'Missing latest reply under its own root');
    check(feed().querySelectorAll('.thread-entry').length === 2 && feed().querySelector('.thread-entry') === entry(1),
      'Followed and participating threads were duplicated or the unread conversation did not come first');
    const marker = entry(1).querySelector('.thread-entry-new');
    check(marker && !marker.hidden && marker.classList.contains('unread-dot') && !marker.textContent,
      'Unread thread must show a dot without a count');
    const scroll = feed().querySelector('.thread-scroll');
    check(scroll.scrollWidth <= scroll.clientWidth + 1, 'Thread list overflowed the main pane');
    entry(1).querySelector('.thread-entry-open').click();
    const form = byId('reply-form'), pane = byId('replies');
    await until(() => !byId('thread').hidden && form.getClientRects().length && pane.textContent.includes(replies[1].body),
      'Thread detail and reply form did not open');

    const article = () => pane.querySelector('[data-message-id="' + roots[1].id + '"]');
    article().focus();
    const add = article().querySelector('.message-actions .team-reaction-add');
    const rect = add.getBoundingClientRect();
    check(rect.width >= 28 && rect.height >= 28, 'Reaction button target is too small');
    add.click();
    await until(() => add.getAttribute('aria-expanded') === 'true' && document.querySelector('.team-emoji-option:focus') &&
      add.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}), 'Picker lost its active toolbar');
    document.querySelector('.team-emoji-option').click();
    await until(() => article()?.querySelector('.team-reaction[aria-pressed=true]'), 'Selected reaction did not appear');
    check(parseFloat(getComputedStyle(article().querySelector('.team-reaction-emoji')).fontSize) >= 18,
      'Selected reaction is still too small');

    const editor = form.elements.body;
    editor.value = 'Reply from the thread feed';
    editor.dispatchEvent(new Event('input', {bubbles:true}));
    form.requestSubmit();
    await until(() => pane.textContent.includes('Reply from the thread feed'), 'Reply was not delivered to the detail view');
    check(posted.length === 1 && posted[0].channel === client.id && posted[0].parent === roots[1].id,
      'Reply targeted the wrong channel or thread');
    byId('thread-close').click();
    await until(() => shown() && entry(0), 'Closing the thread did not restore the feed');
    check(entry(1).textContent.includes('Reply from the thread feed') && entry(1).querySelector('.thread-entry-new').hidden,
      'Thread preview did not show the new reply or clear the unread marker');
    entry(0).querySelector('.thread-entry-channel').click();
    await until(() => !feed()?.getClientRects().length && byId('channel-title').textContent === room.name &&
      !byId('thread').hidden && pane.textContent.includes(replies[0].body), 'Original channel and thread did not open together');
    child().click();
    await until(() => byId('channel-title').textContent === client.name && byId('thread').hidden, 'Client is no longer clickable');
    nav(custom).click();
    nav(posts).click();
    await until(() => byId('channel-title').textContent === posts.name, 'Custom leaf did not open');
    const composer = byId('channel-form');
    const files = new DataTransfer();
    files.items.add(new File(['QA'], 'draft.txt', {type:'text/plain'}));
    composer.querySelector('.attach-button').click();
    composer.elements.files.files = files.files;
    composer.elements.files.dispatchEvent(new Event('change'));
    posts.nav_parent = business.nav_id;
    refresh.click();
    await until(() => nav(custom) && !nav(custom).hasAttribute('aria-expanded') &&
      nav(posts)?.getAttribute('aria-level') === '2', 'Moving the last child did not restore a leaf channel');
    check(composer.querySelector('.draft-file .file-name')?.textContent === 'draft.txt' &&
      byId('channel-title').textContent === posts.name, 'Refresh lost the pending attachment or channel');
    composer.querySelector('.file-remove').click();
    nav(custom).click();
    await until(() => byId('channel-title').textContent === custom.name, 'Former parent did not open as a leaf');
  }
  return {roster, response, exercise};
}
