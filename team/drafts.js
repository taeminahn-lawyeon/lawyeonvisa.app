(() => {
  'use strict';
  const states = new Map();
  const sidebar = document.getElementById('drafts-open');
  const date = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  let app, session = null, mounted = null;
  const current = s => !!session && session === s.session && states.get(s.key) === s;
  function node(tag, cls, value) {
    const el = document.createElement(tag); el.className = cls;
    if (value !== undefined) el.textContent = value;
    return el;
  }
  function button(label, action, cls = 'secondary') {
    const element = node('button', cls, label); element.type = 'button';
    element.addEventListener('click', action); return element;
  }
  function path(key) {
    const [channel, parent] = key.split('/');
    return app.path('drafts', {channel,parent});
  }
  function entry(key) {
    if (!states.has(key)) states.set(key, {key, session, text:'', dirty:false, change:0});
    return states.get(key);
  }
  function reset() {
    mounted?.dispose();
    session = null;
    for (const s of states.values()) clearTimeout(s.timer);
    states.clear();
    if (sidebar) sidebar.hidden = true;
    document.querySelectorAll('.draft-sync-note').forEach(el => el.remove());
  }
  function configure(marker, allowedChannels) {
    if (marker !== session) { reset(); session = marker; }
    if (sidebar) sidebar.hidden = !session;
    for (const [key, s] of states) {
      if (!allowedChannels.has(key.split('/')[0])) {
        clearTimeout(s.timer); states.delete(key); app.display(key,'');
      }
    }
    mounted?.restrict(allowedChannels);
  }
  function notice(s) {
    if (!current(s)) return;
    const form = app.formFor(s.key);
    if (!form) return;
    form.querySelector('.draft-sync-note')?.remove();
    if (!s.conflict && !s.error) return;
    const box = node('div', 'draft-sync-note');
    const message = node('span', '', s.conflict ? '다른 기기에 저장된 초안이 있습니다.' : '초안을 저장소와 동기화하지 못했습니다.');
    message.setAttribute('role','status'); box.append(message);
    if (s.conflict) {
      box.append(button('저장된 내용 열기', () => {
        s.text = s.remote.body; s.dirty = s.conflict = false; s.change++;
        app.display(s.key,s.text); notice(s);
      }), button('입력한 내용 저장', () => { s.conflict = false; s.dirty = true; void flush(s); }));
    } else {
      box.append(button('다시 시도', () => { void flush(s); }));
    }
    form.append(box);
  }
  function adopt(s, remote) {
    const baseline = s.remote;
    s.remote = remote;
    if (s.dirty && s.text !== remote.body && (baseline ? baseline.version !== remote.version : !!remote.body)) s.conflict = true;
    if (!s.dirty) {
      s.text = remote.body; app.display(s.key,s.text);
    } else if (s.text === remote.body) s.dirty = false;
    s.error = false; notice(s);
  }
  async function load(s, refresh = false) {
    if (s.read) return s.read;
    if (s.remote && !refresh) return;
    if (!s.read) {
      s.read = app.api(path(s.key)).then(remote => { if (current(s)) adopt(s,remote); })
        .finally(() => { s.read = null; });
    }
    await s.read;
  }
  function queue(s, delay = 400) {
    clearTimeout(s.timer);
    if (current(s) && s.dirty && !s.hold && !s.conflict) s.timer = setTimeout(() => void flush(s),delay);
  }
  async function flush(s) {
    clearTimeout(s.timer);
    if (!current(s) || s.hold || s.conflict) return;
    if (s.write) return s.write;
    s.write = (async () => {
      try {
        await load(s, s.error && !s.dirty);
        while (current(s) && s.dirty && !s.hold && !s.conflict) {
          const text = s.text;
          const remote = await app.api(path(s.key), {body:text, version:s.remote.version});
          if (!current(s)) return;
          s.remote = remote; s.conflict = !!remote.conflict && s.text !== remote.body;
          s.dirty = s.text !== remote.body; s.error = false;
          notice(s);
          if (s.conflict) return;
        }
      } catch (e) {
        if (current(s) && !app.authError(e)) { s.error = true; notice(s); }
      }
    })().finally(() => { s.write = null; });
    return s.write;
  }
  function restore(key, local) {
    if (!session || !key) return;
    const s = entry(key);
    if (!s.remote && !s.read && local && !s.dirty) { s.text = local; s.dirty = true; }
    if (s.remote && !s.dirty && !s.hold && !s.write) {
      app.display(key,s.text);
      void load(s,true).catch(e => { if (current(s) && !app.authError(e)) { s.error = true; notice(s); } });
    } else void flush(s);
    notice(s);
  }
  function typed(key, text) {
    if (!session || !key) return;
    const s = entry(key);
    s.text = text; s.dirty = true; s.error = false; s.change++; s.modified = new Date().toISOString();
    queue(s); notice(s);
  }
  async function prepare(key, text) {
    if (!session) return null;
    const s = entry(key), change = s.change, knownVersion = s.remote?.version;
    s.hold = true; clearTimeout(s.timer);
    try {
      if (s.write) await s.write;
      await load(s);
      if (!current(s)) throw new Error('초안을 사용하던 계정이 변경되었습니다.');
      const knownDraft = s.remote.version === knownVersion || !s.remote.body || s.remote.body === text ||
        (s.dirty && s.change === change && s.text === text);
      return {s,change,version:s.conflict || !knownDraft ? undefined : s.remote.version};
    } catch (e) { s.hold = false; queue(s); throw e; }
  }
  function finish(token, acknowledged, remote) {
    if (!token || !current(token.s)) return;
    const s = token.s;
    s.hold = false;
    if (acknowledged) {
      if (remote) s.remote = remote;
      if (s.change === token.change) {
        s.text = s.remote?.body || ''; s.dirty = s.conflict = false;
      } else {
        s.dirty = s.text !== s.remote?.body;
        if (remote?.conflict) s.conflict = s.dirty;
      }
      app.display(s.key,s.text);
    }
    queue(s); notice(s);
  }
  async function flushAll() {
    await Promise.all([...states.values()].filter(s => s.dirty || s.write).map(flush));
    return ![...states.values()].some(s => s.dirty);
  }
  function mountList({list, status, more, signal}) {
    mounted?.dispose();
    if (!session || signal.aborted) return;
    const marker = session, requests = new AbortController();
    const rows = new Map();
    let next = 0, loading = false, deleting = false;
    const view = {dispose, restrict, forget};
    const valid = () => mounted === view && marker === session && !signal.aborted;
    function dispose() {
      if (mounted !== view) return;
      mounted = null;
      requests.abort();
      signal.removeEventListener('abort', dispose);
      rows.clear();
      list.replaceChildren();
      status.textContent = '';
      more.disabled = false; more.hidden = true;
    }
    function forget(channel) {
      for (const key of rows.keys()) if (key.startsWith(channel+'/')) rows.delete(key);
      for (const line of list.children) if (line.dataset.channel === channel) { draw(); break; }
    }
    function restrict(allowed) {
      for (const key of rows.keys()) if (!allowed.has(key.split('/')[0])) rows.delete(key);
      for (const line of list.children) {
        if (!allowed.has(line.dataset.channel) || line.dataset.name !== app.channelName(line.dataset.channel)) {
          draw(); break;
        }
      }
    }
    async function discard(key, draft) {
      if (!valid() || deleting || loading || !app.channelName(key.split('/')[0])) return;
      deleting = more.disabled = true;
      const s = entry(key);
      try {
        if (s.hold) { status.textContent = '메시지 전송 후 다시 시도해 주세요.'; return; }
        if (s.dirty || s.write || s.read) await flush(s);
        if (!valid() || !current(s) || s.hold) return;
        if (s.conflict) { app.openKey(key); notice(s); return; }
        if (s.error || s.dirty) { status.textContent = '저장 상태를 확인한 후 다시 시도해 주세요.'; return; }
        // Delete only the revision shown to the user. Never blank a local draft
        // until the server has confirmed the deletion.
        const version = draft.version ?? s.remote?.version;
        if (!Number.isSafeInteger(version) || (draft.version == null && s.remote?.body !== draft.body)) {
          status.textContent = '초안이 변경됐습니다. 새로고침해 주세요.'; return;
        }
        const change = s.change;
        const result = await app.api(path(key), {body:'', version});
        if (!current(s)) return;
        if (s.change === change && !s.dirty && !s.write && !s.hold && (!s.remote || s.remote.version <= result.version)) {
          adopt(s, result);
        }
        if (!valid()) return;
        if (result.conflict || result.body !== '') {
          rows.set(key,result); draw();
          status.textContent = '다른 곳에서 수정한 초안이 있어 삭제하지 않았습니다.'; return;
        }
        if (rows.delete(key) && next !== null) next = Math.max(0, next - 1);
        draw();
      } catch (e) {
        if (valid() && !app.authError(e)) status.textContent = '초안을 삭제하지 못했습니다. 다시 시도해 주세요.';
      } finally {
        if (valid()) deleting = more.disabled = false;
      }
    }
    function draw() {
      const all = new Map(rows);
      for (const [key,s] of states) {
        if (s.dirty) {
          if (s.text) all.set(key,{body:s.text,updated_at:s.modified || s.remote?.updated_at});
          else all.delete(key);
        } else if (all.has(key) && s.remote && all.get(key).version <= s.remote.version) {
          if (s.remote.body) all.set(key,s.remote); else all.delete(key);
        }
      }
      list.replaceChildren();
      for (const [key, draft] of [...all].sort((a,b) => String(b[1].updated_at || '').localeCompare(String(a[1].updated_at || '')))) {
        const [channel,parent] = key.split('/');
        const channelName = app.channelName(channel);
        if (!channelName || !draft.body) continue;
        const line = node('section','draft-entry');
        line.dataset.channel = channel; line.dataset.name = channelName;
        const folder = !parent && app.isFolder(channel);
        const jump = folder ? node('div','draft-entry-open draft-folder') : button('', () => { if (valid()) app.openKey(key); },'draft-entry-open');
        const head = node('span','draft-entry-head');
        const prefix = app.channelKind?.(channel) === 'direct' ? '' : '# ';
        head.append(node('strong','draft-entry-channel',prefix + channelName + (parent ? ' · 스레드' : '')));
        if (draft.updated_at) {
          const stamp = node('time','draft-entry-time',date.format(new Date(draft.updated_at)));
          stamp.dateTime = draft.updated_at; head.append(stamp);
        }
        const text = window.MessengerRichText.plainText(draft.body);
        jump.append(head,node('span','draft-entry-preview',folder ? text : text.slice(0,240)));
        if (folder) jump.append(node('span','draft-entry-time','하위 채널이 생겨 이곳에 작성할 수 없습니다. 초안을 복사해 하위 채널에서 이어 쓰세요.'));
        const actions = node('div','draft-entry-actions');
        const remove = button('삭제', () => {
          if (!valid() || deleting || loading) return;
          const confirm = button('삭제 확인',async () => {
            confirm.disabled = cancel.disabled = true;
            await discard(key,draft);
            if (valid() && actions.isConnected) actions.replaceChildren(remove);
          },'secondary draft-entry-confirm');
          const cancel = button('취소',() => { actions.replaceChildren(remove); remove.focus(); },'secondary draft-entry-cancel');
          actions.replaceChildren(confirm,cancel); cancel.focus();
        },'secondary draft-entry-delete');
        remove.setAttribute('aria-label',channelName+(parent ? ' 스레드' : '')+' 초안 삭제');
        actions.append(remove); line.append(jump,actions); list.append(line);
      }
      status.textContent = list.childElementCount ? '' : '저장된 초안이 없습니다.';
    }
    async function page() {
      if (!valid() || loading || deleting || next === null) return;
      more.disabled = loading = true;
      try {
        // Let a pending composer blur finish saving before querying the first page.
        if (next === 0) await flushAll();
        if (!valid()) return;
        const route = app.path('drafts',{offset:next});
        const result = await (app.read ? app.read(route,requests.signal) : app.api(route));
        if (!valid()) return;
        for (const row of result.drafts) {
          if (app.channelName(row.channel_id)) rows.set(row.channel_id+'/'+(row.parent_id || ''),row);
        }
        next = result.next ?? null; more.hidden = next === null; more.textContent = '더 보기'; draw();
      } catch (e) {
        if (valid() && !app.authError(e)) { draw(); status.textContent = e.message; more.hidden = false; more.textContent = '다시 시도'; }
      } finally {if (valid()) more.disabled = loading = false;}
    }
    mounted = view;
    signal.addEventListener('abort',dispose,{once:true});
    list.replaceChildren();
    status.textContent = '초안을 불러오는 중…';
    more.hidden = true;
    more.addEventListener('click',page,{signal:requests.signal});
    void page();
  }
  function init(hooks) {
    app = hooks;
    document.addEventListener('visibilitychange', () => { if (document.hidden) void flushAll(); });
    window.addEventListener('online', () => void flushAll());
    window.addEventListener('beforeunload', event => {
      if ([...states.values()].some(s => s.dirty || s.write && s.hold)) { event.preventDefault(); event.returnValue = ''; }
    });
  }
  function forgetChannel(id) {
    for (const [key, s] of states) if (key.startsWith(id+'/')) {
      clearTimeout(s.timer); states.delete(key); app.display(key,'');
    }
    mounted?.forget(id);
  }
  window.MessengerDrafts = {init, reset, configure, restore, typed, prepare, finish, flushAll, forgetChannel, mountList};
})();
