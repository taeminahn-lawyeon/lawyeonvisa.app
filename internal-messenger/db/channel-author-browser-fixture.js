// Served only by the loopback browser test alongside the production messenger.
function channelAuthorBrowserFixture(person, room, root, scenario) {
  const allowed = scenario !== 'channel-author-denied';
  const supported = scenario !== 'channel-author-legacy';
  const shared = {...room, can_reply_as_relo:true};
  const second = {...shared, id:crypto.randomUUID(), name:'Another shared channel'};
  const other = {...shared, id:crypto.randomUUID(), name:'Staff-only channel', can_reply_as_relo:false};
  const peer = {id:crypto.randomUUID(), name:'Test colleague'};
  const direct = {id:crypto.randomUUID(), name:peer.name, kind:'direct', can_post:true, members:[person,peer]};
  const roster = {
    staff:{...person, canPostAsRelo:allowed}, directory:[person,peer], channels:[shared,second,other,direct],
    capabilities:{
      ...(supported ? {delegatedChannelPosts:true} : {}),
      attachments:{max_files:4, max_total_bytes:10485760}
    }
  };
  const posts = new Map([[shared.id,[root]], [second.id,[]], [other.id,[]], [direct.id,[]]]);
  const replies = [];
  const attempts = [];
  let failNext = false;
  let revokeNext = false;

  function response(route, params, options) {
    if (route !== 'messages') return;
    const roomId = params.get('channel'), parent = params.get('parent');
    const rows = parent === root.id && roomId === shared.id ? replies : posts.get(roomId);
    if (!rows || (parent && rows !== replies)) return Response.json({}, {status:404});
    if (options.method !== 'POST') return Response.json({root:parent ? root : null, messages:rows});
    const data = JSON.parse(options.body);
    attempts.push({roomId,parent,...data});
    if (revokeNext) {
      revokeNext = false;
      shared.can_reply_as_relo = false;
      return Response.json({error:'Relo posting permission was revoked'}, {status:403});
    }
    if (failNext) {
      failNext = false;
      return Response.json({error:'Please retry'}, {status:503});
    }
    if (data.author === 'relo' && (!allowed || ![shared.id,second.id].includes(roomId) || (!parent && !supported))) {
      return Response.json({}, {status:403});
    }
    const id = crypto.randomUUID();
    rows.push({...root, id, body:data.body, channel_id:roomId, parent_id:parent, created_at:new Date().toISOString(),
      display_author:data.author, author_name:data.author === 'relo' ? 'Relo' : person.name,
      attachments:(data.attachments || []).map(file => ({id:crypto.randomUUID(), name:file.name, size:atob(file.data).length})),
      attachment_only:!data.body && Boolean(data.attachments?.length)});
    return Response.json({id});
  }

  async function exercise({until,check,byId}) {
    const form = byId('channel-form'), reply = byId('reply-form');
    const author = byId('channel-author'), threadAuthor = byId('reply-author');
    const control = byId('channel-author-control');
    function choose(field, value) {
      field.value = value;
      field.dispatchEvent(new Event('change', {bubbles:true}));
    }
    function write(target, text) {
      target.elements.body.value = text;
      target.elements.body.dispatchEvent(new Event('input', {bubbles:true}));
    }
    async function send(target, text, roomId, parent, expectedAuthor) {
      write(target,text);
      target.requestSubmit();
      const container = byId(parent ? 'replies' : 'messages');
      let message;
      await until(() => {
        message = [...container.querySelectorAll('.message')].find(row => row.querySelector('.message-body')?.textContent === text);
        return message && !target.elements.body.value;
      }, 'Sent message missing from conversation: ' + text);
      const request = attempts.at(-1);
      check(request.roomId === roomId && request.parent === parent && request.author === expectedAuthor,
        'Unexpected destination or author for ' + text);
      check(message.querySelector('.message-meta strong').textContent === (expectedAuthor === 'relo' ? 'Relo' : person.name) &&
        Boolean(message.querySelector('.avatar[data-tone="relo"]')) === (expectedAuthor === 'relo'),
        'Incorrect timeline author or avatar for ' + text);
    }
    async function openRoom(next) {
      const button = [...document.querySelectorAll('.nav-item')].find(item => item.title === next.name);
      check(button, 'Missing room in navigation: ' + next.name);
      button.click();
      await until(() => byId('channel-title').textContent === next.name, 'Room switch failed: ' + next.name);
    }
    function unavailable() {
      check(control.hidden && author.disabled && author.value === 'staff','Unavailable identity was selectable');
    }

    if (!allowed || !supported) {
      unavailable();
      check(byId('reply-author-control').hidden === !allowed && threadAuthor.disabled === !allowed,
        'Existing reply permission changed on an older server or for ordinary staff');
      byId('thread-close').click();
      await send(form, 'Ordinary channel post', shared.id, null, 'staff');
      return;
    }
    check(!control.hidden && !author.disabled && author.value === 'staff' &&
      author.selectedOptions[0].textContent === person.name, 'Channel did not default to signed-in staff');
    check(!byId('reply-author-control').hidden && !threadAuthor.disabled && threadAuthor.value === 'staff',
      'Authorized staff lost the thread author selector');
    choose(author, 'relo');
    await send(reply, 'Independent thread reply', shared.id, root.id, 'staff');
    check(author.value === 'relo', 'Sending a reply changed the channel author');
    choose(threadAuthor, 'relo');
    await send(reply, 'Existing Relo reply', shared.id, root.id, 'relo');
    check(threadAuthor.value === 'staff', 'Successful reply did not reset its author');
    byId('thread-close').click();

    failNext = true;
    write(form, 'Delegated channel post');
    form.requestSubmit();
    await until(() => form.querySelector('[role=alert]').textContent && !form.querySelector('[type=submit]').disabled,
      'Failed send did not permit a retry');
    const failed = attempts.at(-1);
    check(failed.request_id && failed.author === 'relo' && author.value === 'relo' &&
      form.elements.body.value === 'Delegated channel post', 'Retry lost the selected identity or draft');
    await send(form, 'Delegated channel post', shared.id, null, 'relo');
    check(attempts.at(-1).request_id === failed.request_id && author.value === 'staff',
      'Retry changed the request ID or successful post did not restore the default');
    await send(form, 'Personal channel post', shared.id, null, 'staff');

    choose(author, 'relo');
    const files = new DataTransfer();
    files.items.add(new File(['One'], 'notice.txt', {type:'text/plain'}));
    form.querySelector('.attach-button').click();
    form.elements.files.files = files.files;
    form.elements.files.dispatchEvent(new Event('change'));
    form.requestSubmit();
    await until(() => {
      const file = [...byId('messages').querySelectorAll('.file-name')].find(item => item.textContent === 'notice.txt');
      return file?.closest('.message').querySelector('.message-meta strong').textContent === 'Relo';
    }, 'Attachment-only Relo post did not render');
    const upload = attempts.at(-1);
    check(upload.author === 'relo' && !upload.body && upload.attachments[0].data === btoa('One') && author.value === 'staff',
      'Attachment-only post lost its identity or file contents');

    choose(author, 'relo');
    await openRoom(second);
    check(!control.hidden && !author.disabled && author.value === 'staff',
      'A second Relo-enabled channel inherited the previous channel author');
    choose(author, 'relo');
    await openRoom(other);
    unavailable();
    await send(form, 'Restricted room post', other.id, null, 'staff');
    await openRoom(shared);
    check(!control.hidden && author.value === 'staff', 'Switching rooms retained a previous Relo selection');
    choose(author, 'relo');
    await openRoom(direct);
    unavailable();
    await send(form, 'Direct message', direct.id, null, 'staff');

    await openRoom(shared);
    choose(author, 'relo');
    revokeNext = true;
    const previousCount = posts.get(shared.id).length;
    write(form, 'Unsent after permission change');
    form.requestSubmit();
    await until(() => control.hidden && author.disabled && author.value === 'staff',
      'Author did not reset after permission was revoked');
    check(posts.get(shared.id).length === previousCount && form.elements.body.value === 'Unsent after permission change',
      'Revoked send lost the draft or silently posted it as staff');
    await send(form, 'Unsent after permission change', shared.id, null, 'staff');
  }
  return {roster,response,exercise};
}
