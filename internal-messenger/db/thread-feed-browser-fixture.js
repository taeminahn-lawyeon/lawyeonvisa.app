// Synthetic rooms served only by the loopback browser test.
function threadFeedFixture(room, root) {
  const id = n => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0');
  const business = {...room, id:id(3), name:'사업관리', nav_id:'business', nav_visible:true, nav_order:1};
  const folder = {...business, id:id(4), name:'진행 사건', nav_id:'active_cases', nav_parent:'business'};
  const client = {...room, id:id(5), name:'Case QA', case_phase:'active'};
  const source = {...business, id:room.id, name:room.name, nav_id:'inquiries', nav_parent:'business', nav_order:2};
  const roots = [
    {...root, channel_id:source.id, replies:1},
    {...root, id:id(6), channel_id:client.id, body:'Other channel root', replies:1}
  ];
  const replies = roots.map((row, i) => ({...row, id:id(7+i), parent_id:row.id,
    created_at:'2026-12-10T00:05:00Z', replies:0, body:'Latest response ' + i}));
  const roster = {channels:[source, business, folder, client],
    capabilities:{channelNavigation:true, editableNavigation:true, messageActions:true, personalWorkspace:true}};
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
    const tree = () => document.querySelector('#workspace-tree [role=treeitem][data-nav="active_cases"]');
    const child = () => document.querySelector('#workspace-tree [data-channel="' + client.id + '"]');
    const initial = location.href;
    check(tree()?.getAttribute('aria-expanded') === 'true' && child(), 'Missing active case folder or client');
    tree().querySelector('.nav-name').click();
    check(tree().getAttribute('aria-expanded') === 'false' && !child() && location.href === initial,
      'Clicking the folder label did not just collapse its children');
    tree().click();
    check(child()?.getAttribute('aria-level') === '3' && location.href === initial, 'Case tree did not reopen in place');

    const sidebar = byId('inbox-threads'), feed = () => byId('thread-feed');
    const shown = () => feed()?.getClientRects().length && byId('thread').hidden && !byId('workspace-dialog').open;
    const entry = i => [...feed().querySelectorAll('.thread-entry')].find(el => el.textContent.includes(roots[i].body));
    sidebar.click();
    await until(shown, 'Threads did not replace the conversation in the main pane');
    check(sidebar.getAttribute('aria-current') === 'page', 'Sidebar does not identify the active threads view');
    await until(() => roots.every((_, i) => entry(i)?.textContent.includes(replies[i].body)), 'Missing latest reply under its own root');
    check(feed().querySelectorAll('.thread-entry').length === 2 && feed().querySelector('.thread-entry') === entry(1),
      'Followed and participating threads were duplicated or the unread conversation did not come first');
    check(!entry(1).querySelector('.thread-entry-new').hidden, 'Missing unread count');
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
  }
  return {roster, response, exercise};
}
