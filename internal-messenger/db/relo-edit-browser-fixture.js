// Loopback-only historical messages, kept independent of production identities.
function reloEditBrowserFixture(person, room, root) {
  const shared = {...room, can_reply_as_relo:true};
  const roster = {staff:{...person, canPostAsRelo:true}, channels:[shared],
    capabilities:{messageActions:true, delegatedChannelPosts:true}};
  const historical = {...root, author_id:'old-bot', author_name:'Relo', display_author:'relo', revision:4, is_own:false, replies:1};
  const reply = {...historical, id:crypto.randomUUID(), parent_id:root.id, body:'이전 답글', replies:0};
  const colleague = {...root, id:crypto.randomUUID(), author_name:'Relo', author_id:'colleague', revision:1, is_own:false};
  const roots = [historical, colleague];
  const edits = [];
  let allowed = true;
  function project(row) {
    return {...row, can_edit_relo:allowed && row.display_author === 'relo'};
  }
  function response(route, params, options) {
    if (params.get('channel') !== room.id) return;
    if (route === 'message-action' && options.method === 'POST') {
      const payload = JSON.parse(options.body);
      const row = [...roots,reply].find(item => item.id === payload.messageId);
      edits.push(payload);
      if (payload.action !== 'edit' || !row || !project(row).can_edit_relo) return Response.json({}, {status:403});
      if (payload.revision !== row.revision) return Response.json({}, {status:409});
      row.body = payload.body;
      row.revision++;
      row.edited_at = new Date().toISOString();
      return Response.json({ok:true});
    }
    if (route !== 'messages') return;
    if (options.method === 'POST') {
      const post = JSON.parse(options.body);
      if (!allowed || post.author !== 'relo' || params.has('parent')) return Response.json({}, {status:403});
      const row = {...historical, id:crypto.randomUUID(), body:post.body, created_at:new Date().toISOString(), revision:0, replies:0};
      roots.push(row);
      return Response.json({id:row.id});
    }
    return Response.json(params.has('parent') ? {root:project(historical), messages:[project(reply)]} :
      {root:null, messages:roots.map(project)});
  }
  async function exercise({until,check,byId}) {
    const article = (holder, row) => byId(holder).querySelector('[data-message-id="' + row.id + '"]');
    const toggle = (element, key) => element.dispatchEvent(new KeyboardEvent('keydown', {key,bubbles:true,cancelable:true}));
    const menu = () => document.querySelector('.message-menu');
    const action = shortcut => menu()?.querySelector('[aria-keyshortcuts="' + shortcut + '"]');
    function open(element, via) {
      if (via === 'contextmenu') {
        window.getSelection().removeAllRanges();
        element.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      } else element.querySelector('.message-more').click();
      check(menu(), 'Message menu did not open');
    }
    function denied(element) {
      open(element);
      check(!action('E') && !action('Delete'), 'Reader received a modification action');
      toggle(menu().firstElementChild,'Escape');
      toggle(element,'e');
      check(!element.querySelector('form'), 'Reader opened the keyboard editor');
    }
    async function edit(holder, row, text, via) {
      const element = article(holder,row), previous = row.revision;
      toggle(element,'Delete');
      toggle(element,'Backspace');
      check(!document.querySelector('.message-change-form'), 'Editing Relo also allowed deleting');
      open(element,via);
      check(action('E') && !action('Delete'), 'Editable Relo message needs an edit-only menu');
      if (via === 'keyboard') toggle(menu().firstElementChild,'e');
      else action('E').click();
      const input = element.querySelector('.message-edit-input');
      check(input && input.value === row.body, 'Original message was missing from editor');
      input.value = text;
      if (row === reply) {
        historical.body = '스레드 새로고침';
        byId('thread-refresh').click();
        await until(() => article(holder,historical)?.querySelector('.message-body').textContent === historical.body,
          'Thread did not rerender during edit');
        check(input.isConnected && input.value === text, 'Polling discarded the operator draft');
      }
      input.closest('form').requestSubmit();
      await until(() => article(holder,row)?.querySelector('.message-body').textContent === text &&
        !article(holder,row).querySelector('form') && row.revision === previous + 1, 'Edit was not applied');
      const request = edits.at(-1);
      check(request.messageId === row.id && request.revision === previous && !('author' in request), 'Edit replaced identity or original revision');
      check(article(holder,row).querySelector('.message-meta strong').textContent === 'Relo' &&
        article(holder,row).querySelector('.avatar[data-tone="relo"]'), 'Edited message lost its Relo byline or avatar');
    }
    await edit('replies',reply,'수정한 답글','icon');
    await edit('replies',historical,'수정한 예전 공지','keyboard');
    byId('thread-close').click();
    await until(() => article('messages',historical)?.querySelector('.message-body').textContent === historical.body,
      'Editing the thread root left stale channel content');
    denied(article('messages',colleague));
    const form = byId('channel-form'), selector = byId('channel-author');
    selector.value = 'relo';
    selector.dispatchEvent(new Event('change',{bubbles:true}));
    form.elements.body.value = '새 공지';
    form.requestSubmit();
    await until(() => roots.length === 3 && article('messages',roots[2]), 'New Relo channel post was missing');
    const posted = roots[2];
    await edit('messages',posted,'수정한 새 공지','contextmenu');
    open(article('messages',historical));
    action('E').click();
    const stale = article('messages',historical).querySelector('form');
    const count = edits.length;
    allowed = shared.can_reply_as_relo = roster.staff.canPostAsRelo = false;
    byId('workspace-refresh').click();
    await until(() => !stale.isConnected, 'Revoking edit access left an open editor');
    stale.requestSubmit();
    denied(article('messages',historical));
    check(edits.length === count, 'Revoked editor submitted an edit');
  }
  return {roster,response,exercise};
}
