// The feed owns its list only. Reading or replying to a whole thread uses the
// existing thread pane so files, drafts, permissions and the author stay scoped.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const pane = $('thread-feed'), list = $('thread-feed-list');
  const status = $('thread-feed-status'), more = $('feed-more'), reload = $('feed-refresh');
  const date = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
  const entries = new Map(), pending = new Set();
  let app, observer, life, selected = null, lastFetch = 0, busy = false;
  let inbox = [], followed = [], next = null;

  function init(hooks) {
    app = hooks;
    reload.addEventListener('click', () => refresh(true));
    more.addEventListener('click', () => refresh(true, true));
    observer = new IntersectionObserver(changes => {
      for (const change of changes) {
        const item = entries.get(change.target.dataset.root);
        if (item?.node !== change.target) continue;
        item.visible = change.isIntersecting;
        if (item.visible && !item.loaded) queue(item);
        if (!item.visible) pending.delete(item);
      }
    }, {root:list.parentElement, rootMargin:'160px 0px'});
  }

  function show(root) {
    const first = pane.hidden;
    const previous = entries.get(selected);
    selected = root;
    pane.hidden = false;
    $('channel-pane').hidden = true;
    $('inbox-threads').setAttribute('aria-current','page');
    previous?.node.removeAttribute('aria-current');
    entries.get(root)?.node.setAttribute('aria-current','true');
    if (first) {
      life = new AbortController();
      list.parentElement.scrollTop = 0;
      void refresh(true);
    }
    if (!selected) (previous?.open || $('thread-feed-title')).focus({preventScroll:true});
  }
  function hide() {
    if (pane.hidden) return;
    life.abort();
    observer.disconnect();
    for (const item of entries.values()) item.job?.abort();
    pending.clear(); entries.clear();
    selected = next = null; busy = false; lastFetch = 0;
    inbox = []; followed = [];
    list.replaceChildren();
    status.textContent = '';
    more.hidden = pane.hidden = true;
    $('channel-pane').hidden = false;
    $('inbox-threads').removeAttribute('aria-current');
  }

  function unavailable(row) {
    for (const file of row?.attachments || []) window.MessengerFilePreview?.unavailable(file.id);
  }
  function remove(item) {
    observer.unobserve(item.node);
    item.job?.abort();
    pending.delete(item);
    for (const row of item.rows) unavailable(row);
    item.node.remove();
    entries.delete(item.key);
  }
  function discard(channel) {
    if (pane.hidden) return;
    inbox = inbox.filter(row => row.channel_id !== channel);
    followed = followed.filter(row => row.channel_id !== channel);
    for (const item of entries.values()) if (item.channel === channel) remove(item);
    if (!list.childElementCount) status.textContent = '표시할 스레드가 없습니다.';
  }
  function checkAccess(filesChanged) {
    for (const item of entries.values()) {
      const room = app.getChannel(item.channel);
      if (!room) { remove(item); continue; }
      item.link.textContent = (room.kind === 'direct' ? '' : '# ') + room.name;
      if (filesChanged || item.canPost !== room.can_post) render(item);
    }
  }
  function containsFile(id, channel) {
    for (const item of entries.values()) {
      if (item.channel === channel && item.rows.some(row => row.attachments?.some(file => file.id === id))) return true;
    }
    return false;
  }

  function create(row) {
    const {el, button} = app;
    const key = row.root_id || row.id, channel = row.channel_id;
    const node = el('section','thread-entry');
    node.dataset.root = key;
    const head = el('div','thread-entry-head');
    const link = button('', 'thread-entry-channel', () => visit('channel'));
    link.title = '원래 대화에서 스레드 열기';
    const badge = el('span','thread-entry-new');
    const time = el('time','thread-entry-time');
    head.append(link, badge, time);
    const body = el('div','thread-entry-body');
    const open = button('', 'thread-entry-open', () => visit('compose'));
    const foot = el('div','thread-entry-foot');
    const count = button('', 'thread-entry-count', () => visit('detail'));
    foot.append(count, open);
    node.append(head, body, foot);
    const item = {key, channel, node, link, badge, time, open, count, body, rows:[], loaded:false, visible:false};
    entries.set(key, item);
    function visit(where) {
      const room = app.getChannel(channel);
      if (!room) return;
      if (where === 'channel') app.original(room, key);
      else app.open(room, key, where === 'compose');
    }
    node.addEventListener('click', event => {
      if (event.target.closest('a,button,input,textarea,audio,video') || !window.getSelection()?.isCollapsed) return;
      visit('detail');
    });
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target.matches('article')) {
        event.preventDefault(); visit('detail');
      }
    });
    if (key === selected) node.setAttribute('aria-current','true');
    observer.observe(node);
    return item;
  }

  function render(item) {
    const room = app.getChannel(item.channel);
    if (!room) return;
    item.canPost = room.can_post;
    item.open.textContent = item.canPost === false ? '스레드 열기' : '답글 달기';
    const icon = $('inbox-threads').querySelector('.icon');
    if (icon) item.open.prepend(icon.cloneNode(true));
    item.open.setAttribute('aria-label', room.name + ' 스레드 ' + item.open.textContent);
    item.count.textContent = '답글 ' + item.total + '개';
    item.count.title = '전체 스레드 열기';
    const nodes = [];
    for (const [i,row] of item.rows.entries()) {
      const article = app.messageNode(row, i === 0, false, room);
      if (i === 1 && item.total > item.rows.length - 1) {
        const n = item.total - (item.rows.length - 1);
        nodes.push(app.button('이전 답글 ' + n + '개 보기','thread-earlier', () => item.count.click()));
      }
      nodes.push(article);
    }
    item.body.replaceChildren(...nodes);
  }
  function apply(item, parent, replies, total) {
    if (parent?.id !== item.key || !app.getChannel(item.channel)) return;
    const rows = [parent, ...replies.filter(reply => !reply.deleted_at).slice(-2)];
    for (const old of item.rows) {
      if (old.id === parent.id ? parent.deleted_at : replies.some(row => row.id === old.id && row.deleted_at)) unavailable(old);
    }
    const changed = item.total !== total || JSON.stringify(item.rows) !== JSON.stringify(rows);
    item.total = total;
    item.rows = rows;
    item.loaded = true;
    item.checked = Date.now();
    if (changed || item.failed) render(item);
    item.failed = false;
  }
  // Prefetch only nearby threads. Two concurrent requests bound the cost of a
  // long list even when scrolling quickly or loading many old conversations.
  function queue(item) {
    if (!item.job && !pane.hidden) pending.add(item);
    pump();
  }
  let running = 0;
  function pump() {
    while (!pane.hidden && pending.size && running < 2) {
      const item = pending.values().next().value;
      pending.delete(item);
      if (!item.visible || entries.get(item.key) !== item || item.job) continue;
      running++;
      void load(item).finally(() => { running--; pump(); });
    }
  }
  async function load(item) {
    const job = new AbortController();
    item.job = job;
    try {
      const data = await app.read(app.path('messages',{channel:item.channel,parent:item.key}), job.signal);
      if (job.signal.aborted || entries.get(item.key) !== item) return;
      if (data.root?.id !== item.key) { remove(item); return; }
      apply(item, data.root, data.messages, data.nextCursor ? item.total : data.messages.filter(row => !row.deleted_at).length);
    } catch (err) {
      if (job.signal.aborted || app.authError(err)) return;
      if ([403,404].includes(err.status)) { remove(item); return; }
      item.failed = true;
      if (!item.body.querySelector('.thread-retry')) {
        item.body.append(app.button('답글 다시 불러오기','history-button thread-retry', () => queue(item)));
      }
    } finally { if (item.job === job) item.job = null; }
  }

  function reconcile(force) {
    const merged = new Map();
    for (const row of inbox) merged.set(row.root_id || row.id, {...row, activity:row.last_activity_at || row.created_at});
    for (const row of followed) {
      const original = merged.get(row.root_id);
      merged.set(row.root_id, {...row, ...original, unread:row.unread, activity:row.last_activity || original?.activity});
    }
    const ordered = [...merged.values()].filter(r => app.getChannel(r.channel_id));
    ordered.sort((a,b) => Number(b.unread > 0) - Number(a.unread > 0) || Date.parse(b.activity) - Date.parse(a.activity));
    for (const item of entries.values()) if (!merged.has(item.key) || !app.getChannel(item.channel)) remove(item);
    let position = list.firstElementChild;
    for (const row of ordered) {
      const key = row.root_id || row.id;
      const item = entries.get(key) || create(row);
      const room = app.getChannel(item.channel);
      item.link.textContent = (room.kind === 'direct' ? '' : '# ') + room.name;
      item.badge.hidden = !(row.unread > 0) || (key === selected && item.readThrough >= Date.parse(row.activity));
      item.badge.textContent = row.unread > 0 ? '새 답글 ' + row.unread + '개' : '';
      item.time.dateTime = row.activity;
      item.time.textContent = date.format(new Date(row.activity));
      const changed = item.activity !== row.activity || item.total !== row.replies;
      item.activity = row.activity;
      if (!item.rows.length) {
        item.total = row.replies;
        item.rows = [{...row, id:key}];
        render(item);
      }
      if (item.node !== position) list.insertBefore(item.node,position);
      position = item.node.nextElementSibling;
      if (force || changed || Date.now() - item.checked > 60000) {
        item.loaded = false;
        if (item.visible) queue(item);
      }
    }
    status.textContent = ordered.length ? '' : '참여하거나 팔로우한 스레드가 없습니다.';
  }

  async function refresh(force = false, append = false) {
    if (pane.hidden || busy || (!force && Date.now() - lastFetch < 20000)) return;
    busy = more.disabled = reload.disabled = true;
    const signal = life.signal;
    if (!list.childElementCount) status.textContent = '스레드를 불러오는 중…';
    lastFetch = Date.now();
    try {
      const [recent, personal] = await Promise.all([
        append ? null : app.read(app.path('inbox',{view:'threads'}),signal),
        app.personalized() ? app.read(app.path('personal-workspace',{view:'threads',offset:append ? next : 0}),signal)
          .catch(err => { if (signal.aborted || err.status === 401) throw err; return null; }) : {threads:[],next:null}
      ]);
      if (signal.aborted) return;
      if (recent) inbox = recent.messages;
      if (personal) {
        // Preserve older pages during automatic refreshes.
        const keep = append ? followed : (force || personal.next == null) ? [] : followed.slice(personal.threads.length);
        followed = append ? keep.concat(personal.threads) : personal.threads.concat(keep);
        if (append || force || !keep.length) next = personal.next ?? null;
      }
      reconcile(force && !append);
      if (!personal) status.textContent = '팔로우한 스레드를 불러오지 못했습니다. 새로고침해 주세요.';
    } catch (err) {
      if (signal.aborted || app.authError(err)) return;
      status.textContent = '스레드를 불러오지 못했습니다. 새로고침해 주세요.';
    } finally {
      if (!signal.aborted) {
        busy = more.disabled = reload.disabled = false;
        more.hidden = next === null;
      }
    }
  }
  function update(view) {
    const item = entries.get(view.root);
    if (!item || !view.parent || item.channel !== view.channel) return;
    item.job?.abort();
    pending.delete(item);
    item.badge.hidden = true;
    item.badge.textContent = '';
    const newest = view.rows.findLast(row => !row.deleted_at)?.created_at || view.parent.created_at;
    item.readThrough = Date.parse(newest);
    item.time.dateTime = newest;
    item.time.textContent = date.format(new Date(newest));
    apply(item, view.parent, view.rows, view.cursor ? item.total : view.rows.filter(row => !row.deleted_at).length);
  }
  function react(id, reactions, fromFeed) {
    for (const item of entries.values()) {
      const row = item.rows.find(r => r.id === id);
      if (!row) continue;
      row.reactions = reactions;
      if (!fromFeed) render(item);
      break;
    }
  }
  window.MessengerThreads = {init, show, hide, checkAccess, discard, update, react, refresh, containsFile,
    get visible() { return !pane.hidden; }};
})();
