(() => {
  'use strict';
  const states = new Map();
  const sidebar = document.getElementById('drafts-open');
  const date = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  let app, session = null;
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
  async function showList() {
    if (!session) return;
    const marker = session, modal = app.beginDialog('임시 보관함');
    const rows = new Map();
    const holder = node('div','picker-list');
    const status = node('p','search-status','초안 불러오는 중…'); status.setAttribute('role','status');
    const more = button('더 보기', () => void page(), 'history-button');
    more.hidden = true; modal.body.append(holder,status,more);
    let next = 0, loading = false;
    const valid = () => marker === session && modal.current();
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
      holder.replaceChildren();
      for (const [key, draft] of [...all].sort((a,b) => String(b[1].updated_at || '').localeCompare(String(a[1].updated_at || '')))) {
        const [channel,parent] = key.split('/');
        const channelName = app.channelName(channel);
        if (!channelName || !draft.body) continue;
        const line = node('div','draft-list-row');
        const jump = button('', () => { app.closeDialog(); app.openKey(key); },'picker-item');
        jump.append(node('strong','',channelName + (parent ? ' · 스레드' : '')));
        if (draft.updated_at) jump.append(node('span','search-status',date.format(new Date(draft.updated_at))));
        jump.append(node('span','draft-preview',draft.body.slice(0,160)));
        const remove = button('삭제',async () => {
          remove.disabled = true;
          try {
            const s = entry(key);
            if (!s.remote && Number.isSafeInteger(draft.version)) s.remote = draft;
            if (s.conflict) { app.closeDialog(); app.openKey(key); notice(s); return; }
            typed(key,''); app.display(key,'');
            await flush(s);
            if (!valid()) return;
            if (s.error || s.conflict || s.dirty) {
              status.textContent = '초안을 삭제하지 못했습니다. 대화에서 저장 상태를 확인해 주세요.'; return;
            }
            rows.delete(key); draw();
          } finally {remove.disabled = false;}
        });
        remove.setAttribute('aria-label',channelName+' 초안 삭제'); line.append(jump,remove); holder.append(line);
      }
      status.textContent = holder.childElementCount ? '' : '저장된 초안이 없습니다.';
    }
    async function page() {
      if (loading || next === null) return;
      more.disabled = loading = true;
      try {
        const result = await app.api(app.path('drafts',{offset:next}));
        if (!valid()) return;
        for (const row of result.drafts) rows.set(row.channel_id+'/'+(row.parent_id || ''),row);
        next = result.next; more.hidden = next === null; more.textContent = '더 보기'; draw();
      } catch (e) {
        if (valid() && !app.authError(e)) { draw(); status.textContent = e.message; more.hidden = false; more.textContent = '다시 시도'; }
      } finally {more.disabled = loading = false;}
    }
    await page();
  }
  function init(hooks) {
    app = hooks; sidebar?.addEventListener('click', () => void showList());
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
  }
  window.MessengerDrafts = {init, reset, configure, restore, typed, prepare, finish, flushAll, forgetChannel};
})();
