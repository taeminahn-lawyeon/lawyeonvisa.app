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
  let inbox = [], followed = [], next = null, mode = 'threads';
  const navigation = Object.freeze({'inbox-threads':'threads', 'inbox-mentions':'mentions', 'saved-open':'saved', 'drafts-open':'drafts'});
  const nav = () => $(Object.keys(navigation).find(id => navigation[id] === mode));
  const title = () => nav().textContent.trim();
  const empty = () => ({threads:'참여하거나 팔로우한 스레드가 없습니다.', mentions:'아직 받은 멘션이 없습니다.',
    saved:'저장한 메시지가 없습니다.', drafts:'저장된 초안이 없습니다.'})[mode];
  // Several individual replies can match a single conversation.
  const keyOf = row => mode === 'threads' ? row.root_id || row.id : row.id;

  function timestamp(value, fallback) {
    // Preserve the original timestamp and its precision in pagination cursors.
    const iso = String(value || '').replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
    return Number.isFinite(Date.parse(iso)) ? iso : fallback;
  }

  function init(hooks) {
    app = hooks;
    reload.addEventListener('click', () => refresh(true));
    more.addEventListener('click', () => { if (mode !== 'drafts') void refresh(true, true); });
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

  function show(root, view = mode, target = null) {
    if (mode !== view) hide();
    mode = view;
    const first = pane.hidden;
    const previous = entries.get(selected);
    selected = mode === 'threads' ? root : (target || root);
    pane.hidden = false;
    $('channel-pane').hidden = true;
    nav().setAttribute('aria-current','page');
    previous?.node.removeAttribute('aria-current');
    entries.get(selected)?.node.setAttribute('aria-current','true');
    if (first) {
      $('thread-feed-title').textContent = title();
      list.parentElement.setAttribute('aria-label', title() + ' 목록');
      reload.title = title() + ' 새로고침';
      reload.setAttribute('aria-label',reload.title);
      more.textContent = title() + ' 더 보기';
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
    more.disabled = reload.disabled = false;
    nav().removeAttribute('aria-current');
  }

  function unavailable(row) {
    for (const file of row?.attachments || []) window.MessengerFilePreview?.unavailable(file.id);
  }
  const visible = row => Boolean(row && !row.deleted_at && !row.parent_deleted_at && (!app.visibleMessage || app.visibleMessage(row)));
  function removeMessages(ids) {
    if (pane.hidden || mode==='drafts') return;
    const keep = row => !ids.has(row.id) && !ids.has(row.root_id || row.parent_id);
    inbox = inbox.filter(keep);
    followed = followed.filter(keep);
    for (const item of entries.values()) {
      if (ids.has(item.root) || ids.has(item.key)) {remove(item);continue;}
      const deleted=item.rows.filter(row=>ids.has(row.id));
      if (!deleted.length) continue;
      deleted.forEach(unavailable);
      item.rows=item.rows.filter(keep);
      if (item.total!=null) item.total=Math.max(0,item.total-deleted.length);
      render(item);
    }
  }
  function remove(item) {
    observer.unobserve(item.node);
    item.job?.abort();
    pending.delete(item);
    for (const row of item.rows) unavailable(row);
    item.node.remove();
    entries.delete(item.key);
    if (!list.childElementCount) status.textContent = empty();
  }
  function discard(channel) {
    if (pane.hidden) return;
    inbox = inbox.filter(row => row.channel_id !== channel);
    followed = followed.filter(row => row.channel_id !== channel);
    for (const item of entries.values()) if (item.channel === channel) remove(item);
    if (!list.childElementCount) status.textContent = empty();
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
    const key = keyOf(row), channel = row.channel_id, root = row.root_id || row.parent_id || row.id;
    const node = el('section','thread-entry');
    node.dataset.root = key;
    const head = el('div','thread-entry-head');
    const link = button('', 'thread-entry-channel', () => visit('channel'));
    link.title = '원래 대화에서 스레드 열기';
    const badge = el('span','thread-entry-new unread-dot');
    badge.setAttribute('role','img');
    badge.setAttribute('aria-label','안 읽은 답글 있음');
    badge.hidden = true;
    const time = el('time','thread-entry-time');
    head.append(link, badge, time);
    const body = el('div','thread-entry-body');
    const open = button('', 'thread-entry-open', () => visit('compose'));
    const foot = el('div','thread-entry-foot');
    const count = button('', 'thread-entry-count', () => visit('detail'));
    foot.append(count, open);
    node.append(head, body, foot);
    const item = {key, root, channel, node, link, badge, time, open, count, body, rows:[], loaded:false, visible:false};
    entries.set(key, item);
    if (mode === 'saved') {
      const unsave = button('저장 취소', 'thread-entry-unsave', async () => {
        if (unsave.disabled || entries.get(key) !== item) return;
        unsave.disabled = true;
        try {
          await app.api(app.path('message-action',{channel}), {action:'save',messageId:key,active:false});
          if (entries.get(key) !== item) return;
          inbox = inbox.filter(message => message.id !== key);
          remove(item);
          app.notify('저장 목록에서 제거했습니다.');
          void app.sync();
        } catch (err) {
          if (entries.get(key) === item && !app.authError(err)) app.notify('저장을 취소하지 못했습니다. 다시 시도해 주세요.');
        } finally { unsave.disabled = false; }
      });
      foot.append(unsave);
    }
    function visit(where) {
      const room = app.getChannel(channel);
      if (!room) return;
      const target = mode === 'threads' ? null : key;
      if (where === 'channel') app.original(room, root, target);
      else app.open(room, root, where === 'compose', target);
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
    item.count.textContent = item.total == null ? '스레드 보기' : '답글 ' + item.total + '개';
    item.count.title = '전체 스레드 열기';
    const nodes = [];
    for (const [i,row] of item.rows.entries()) {
      const article = app.messageNode(row, i === 0, false, room);
      if (item.key !== item.root && row.id === item.key) article.classList.add('feed-match');
      if (i === 1 && item.key === item.root && item.total > item.rows.length - 1) {
        const n = item.total - (item.rows.length - 1);
        nodes.push(app.button('이전 답글 ' + n + '개 보기','thread-earlier', () => item.count.click()));
      }
      nodes.push(article);
    }
    item.body.replaceChildren(...nodes);
  }
  function apply(item, parent, replies, total, paged) {
    if (!visible(parent) || parent.id !== item.root || !app.getChannel(item.channel)) {remove(item);return;}
    const match = replies.find(reply => reply.id === item.key);
    // A saved hit or mention may predate the loaded reply page. Only use
    // its snapshot when the page genuinely leaves that range unexamined.
    const olderHit = paged && (!replies.length || Date.parse(item.hit.created_at)<=Date.parse(replies[0].created_at));
    const target = item.root === item.key ? parent : match || (olderHit && item.hit);
    if (!visible(target) || (mode === 'saved' && target.saved === false)) {
      remove(item); return;
    }
    const rows = item.root === item.key ? [parent, ...replies.filter(visible).slice(-2)] : [parent, target];
    for (const old of item.rows) {
      if (old.id !== parent.id && !rows.some(row=>row.id===old.id)) unavailable(old);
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
      const data = await app.read(app.path('messages',{channel:item.channel,parent:item.root}), job.signal);
      if (job.signal.aborted || entries.get(item.key) !== item) return;
      if (data.root?.id !== item.root) { remove(item); return; }
      apply(item, data.root, data.messages, data.nextCursor ? item.total : data.messages.filter(visible).length, data.nextCursor);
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
    for (const row of inbox.filter(visible)) merged.set(keyOf(row), {...row, activity:timestamp(row.marked_at || row.last_activity_at, row.created_at)});
    for (const row of followed.filter(visible)) {
      const original = merged.get(row.root_id);
      merged.set(row.root_id, {...row, ...original, unread:row.unread, activity:row.last_activity || original?.activity});
    }
    const ordered = [...merged.values()].filter(r => app.getChannel(r.channel_id));
    ordered.sort((a,b) => Number(b.unread > 0) - Number(a.unread > 0) || Date.parse(b.activity) - Date.parse(a.activity));
    for (const item of entries.values()) if (!merged.has(item.key) || !app.getChannel(item.channel)) remove(item);
    let position = list.firstElementChild;
    for (const row of ordered) {
      const key = keyOf(row);
      const item = entries.get(key) || create(row);
      const room = app.getChannel(item.channel);
      item.link.textContent = (room.kind === 'direct' ? '' : '# ') + room.name;
      item.badge.hidden = !(row.unread > 0) || item.readThrough >= Date.parse(row.activity);
      item.time.dateTime = row.activity;
      item.time.textContent = date.format(new Date(row.activity));
      const changed = item.activity !== row.activity || (row.replies != null && item.total !== row.replies) ||
        (mode !== 'threads' && JSON.stringify(item.hit) !== JSON.stringify(row));
      item.hit = row;
      item.activity = row.activity;
      if (!item.rows.length || (mode !== 'threads' && changed)) {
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
    status.textContent = ordered.length ? '' : empty();
  }

  async function refresh(force = false, append = false) {
    if (pane.hidden || busy || (!force && Date.now() - lastFetch < 20000)) return;
    if (mode === 'drafts') {
      if (force) window.MessengerDrafts.mountList({list, status, more, signal:life.signal});
      return;
    }
    busy = more.disabled = reload.disabled = true;
    const signal = life.signal;
    if (!list.childElementCount) status.textContent = '불러오는 중…';
    lastFetch = Date.now();
    try {
      if (mode !== 'threads') {
        const route = mode === 'saved' ? app.path('message-list', {view:mode, ...(append ? next : {})}) : app.path('inbox',{view:mode});
        const page = await app.read(route,signal);
        if (signal.aborted) return;
        // Preserve already paged older saves while polling the newest page.
        const keep = !append && !force && page.next && next !== undefined && inbox.length > page.messages.length;
        const older = keep ? inbox.filter(row => Date.parse(timestamp(row.marked_at,row.created_at)) <= Date.parse(timestamp(page.next.before))) : [];
        inbox = append ? inbox.concat(page.messages) : page.messages.concat(older.filter(row => !page.messages.some(m => m.id === row.id)));
        if (!keep) next = page.next ?? null;
        reconcile(force && !append);
        return;
      }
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
      status.textContent = '목록을 불러오지 못했습니다. 새로고침해 주세요.';
    } finally {
      if (!signal.aborted) {
        busy = more.disabled = reload.disabled = false;
        more.hidden = next === null;
      }
    }
  }
  function acknowledge(channel, root, through) {
    const item = entries.get(root);
    if (mode !== 'threads' || item?.channel !== channel) return;
    item.readThrough = Math.max(item.readThrough || 0, Date.parse(through));
    if (item.readThrough >= Date.parse(item.activity)) item.badge.hidden = true;
  }
  function update(view, waitForReceipt) {
    if (!view.parent) return;
    for (const item of entries.values()) {
      if (item.root !== view.root || item.channel !== view.channel) continue;
      item.job?.abort();
      pending.delete(item);
      if (mode === 'threads') {
        const newest = view.rows.findLast(row => !row.deleted_at)?.created_at || view.parent.created_at;
        if (!waitForReceipt) acknowledge(view.channel, view.root, newest);
        item.time.dateTime = newest;
        item.time.textContent = date.format(new Date(newest));
      }
      apply(item, view.parent, view.rows, view.cursor ? item.total : view.rows.filter(visible).length, view.cursor);
    }
  }
  function react(id, reactions, fromFeed) {
    for (const item of entries.values()) {
      const row = item.rows.find(r => r.id === id);
      if (!row) continue;
      row.reactions = reactions;
      if (!fromFeed || mode !== 'threads') render(item);
    }
  }
  window.MessengerThreads = {init, show, hide, checkAccess, discard, removeMessages, update, acknowledge, react, refresh, containsFile,
    navigation, get mode() { return mode; }, get title() { return title(); },
    get visible() { return !pane.hidden; }};
})();
