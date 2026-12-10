(() => {
  'use strict';
  const actions = { create: '채널 추가', rename: '이름 변경', move: '채널 이동' };
  const maxLevels = 3;
  let app;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function field(label, control) {
    const node = element('label', 'field');
    node.append(element('span', 'field-label', label), control);
    return node;
  }

  function select(name, options, selected) {
    const node = element('select');
    node.name = name;
    for (const [value, label] of options) node.add(new Option(label, value));
    node.value = selected;
    return node;
  }

  function layout() {
    const rooms = app.getChannels().filter(room =>
      room.id && room.nav_id && room.nav_visible === true && !room.archived_at && room.kind !== 'direct'
    ).sort((a,b) => a.nav_order - b.nav_order || a.id.localeCompare(b.id));
    const byKey = new Map(rooms.map(room => [room.nav_id, room]));
    const byId = new Map(rooms.map(room => [room.id, room]));
    const paths = new Map();
    for (const room of rooms) {
      const path = [room];
      let parent = room.nav_parent;
      while (parent && path.length <= maxLevels) {
        const next = byKey.get(parent);
        if (!next || path.includes(next)) break;
        path.unshift(next);
        parent = next.nav_parent;
      }
      paths.set(room.id, { path, complete: !parent });
    }
    const label = room => paths.get(room.id).path.map(row => row.name).join(' › ');
    // Sort by each branch's sibling position, leaving a parent immediately above its children.
    rooms.sort((a,b) => {
      const left = paths.get(a.id).path, right = paths.get(b.id).path;
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        if (left[i].id !== right[i].id) return left[i].nav_order - right[i].nav_order || left[i].id.localeCompare(right[i].id);
      }
      return left.length - right.length;
    });
    function parents(moving) {
      let height = 1;
      if (moving) for (const { path } of paths.values()) {
        const start = path.indexOf(moving);
        if (start >= 0) height = Math.max(height, path.length - start);
      }
      return rooms.filter(room => {
        const { path, complete } = paths.get(room.id);
        return complete && !path.includes(moving) && path.length + height <= maxLevels;
      });
    }
    const siblings = (parentId, moving) => rooms.filter(room => room !== moving &&
      (room.nav_parent || null) === (parentId ? byId.get(parentId)?.nav_id : null));
    return { rooms, byKey, byId, label, parents, siblings };
  }

  function open(channel = null) {
    const session = app?.getSession();
    if (!session || !app.canManage()) return;
    if (channel && !layout().byId.has(channel.id)) return;
    const modal = app.beginDialog('업무 채널 관리');
    const state = {
      mode: channel ? 'rename' : 'create', target: channel?.id || '',
      name: '', expected: '', parent: '', before: '', version: null
    };
    let tree, busy = false, createAttempt, completed;
    const sameActor = () => app.getSession() === session;
    function current() {
      if (!modal.current()) return false;
      if (sameActor() && app.canManage()) return true;
      app.closeDialog();
      return false;
    }
    function message(text, retry) {
      if (!current()) return;
      const note = element('p', 'field-note', text);
      note.setAttribute('role', 'status');
      modal.body.replaceChildren(note);
      if (retry) {
        const button = element('button', 'secondary', '다시 불러오기');
        button.type = 'button';
        button.addEventListener('click', retry, { once: true });
        modal.body.append(button);
        button.focus();
      }
    }
    function initialValues() {
      const room = tree.byId.get(state.target);
      state.expected = room?.name || '';
      state.name = state.mode === 'rename' ? state.expected : '';
      state.parent = '';
      state.before = '';
      if (state.mode === 'create' && room && tree.parents(null).includes(room)) state.parent = room.id;
      if (state.mode === 'move' && room) {
        state.parent = room.nav_parent ? tree.byKey.get(room.nav_parent)?.id || 'unavailable' : '';
        const peers = tree.siblings(state.parent, null);
        state.before = peers[peers.indexOf(room) + 1]?.id || '';
      }
    }
    async function reload(initial, notice = '') {
      if (!current()) return;
      message('채널 목록을 불러오는 중입니다.');
      try {
        const info = await app.api(app.path('navigation'));
        if (!current()) return;
        if (!info.can_manage) { message('업무 채널을 관리할 권한이 없습니다.'); return; }
        if (!Number.isSafeInteger(info.version) || info.version < 0) throw new Error('채널 목록 버전을 확인할 수 없습니다.');
        await app.refresh();
        if (!current()) return;
        tree = layout();
        state.version = info.version;
        if (state.target && !tree.byId.has(state.target)) {
          state.target = '';
          if (state.mode === 'rename') state.name = state.expected = '';
        }
        if (initial) initialValues();
        else if (state.mode === 'rename') state.expected = tree.byId.get(state.target)?.name || '';
        render(notice);
      } catch (error) {
        if (current() && !app.authError(error)) message(error.message, () => void reload(initial, notice));
      }
    }

    function render(notice = '', focusName = '') {
      if (!current()) return;
      const form = element('form', 'dialog-form navigation-admin-form');
      const fields = element('div', 'dialog-fields');
      const mode = select('action', Object.entries(actions), state.mode);
      fields.append(field('작업', mode));
      const room = tree.byId.get(state.target);
      const moving = state.mode === 'move';
      const creating = state.mode === 'create';
      const renaming = state.mode === 'rename';
      const available = renaming ? tree.rooms.filter(row => row.can_rename === true) : tree.rooms;
      const validTarget = creating || available.includes(room);
      if (!creating) {
        const target = select('channel', [['', '채널 선택'], ...available.map(row => [row.id, tree.label(row)])], validTarget ? state.target : '');
        fields.append(field('대상 채널', target));
        target.addEventListener('change', () => {
          state.target = target.value; initialValues(); render('', 'channel');
        });
      }
      let composing = false, compositionEnter = false;
      if (!moving) {
        const name = element('input');
        name.type = 'text'; name.name = 'name'; name.autocomplete = 'off'; name.required = true;
        name.value = state.name;
        name.addEventListener('input', () => { state.name = name.value; });
        name.addEventListener('compositionstart', () => { composing = true; });
        name.addEventListener('compositionend', () => { composing = false; });
        name.addEventListener('keydown', event => {
          if (event.key === 'Enter' && (composing || event.isComposing || event.keyCode === 229)) {
            compositionEnter = true; setTimeout(() => { compositionEnter = false; }, 0);
          }
        });
        fields.append(field(creating ? '채널 이름' : '새 채널 이름', name));
      }
      let validPosition = true;
      if (!renaming) {
        const parentRows = tree.parents(moving ? room : null);
        const parentOptions = [['', '최상위'], ...parentRows.map(row => [row.id, tree.label(row)])];
        const hasParent = parentOptions.some(([id]) => id === state.parent);
        if (!hasParent) parentOptions.unshift([state.parent, '상위 채널을 다시 선택하세요']);
        const parent = select('parent', parentOptions, state.parent);
        if (!hasParent) parent.options[0].disabled = true;
        fields.append(field('상위 채널', parent));
        const peers = hasParent ? tree.siblings(state.parent, moving ? room : null) : [];
        const beforeOptions = [['', '맨 뒤'], ...peers.map(row => [row.id, row.name + ' 앞'])];
        const hasBefore = beforeOptions.some(([id]) => id === state.before);
        if (!hasBefore) beforeOptions.unshift([state.before, '순서를 다시 선택하세요']);
        const before = select('before', beforeOptions, state.before);
        if (!hasBefore) before.options[0].disabled = true;
        fields.append(field('표시 순서', before));
        validPosition = hasParent && hasBefore;
        parent.addEventListener('change', () => {
          state.parent = parent.value; state.before = ''; render('', 'parent');
        });
        before.addEventListener('change', () => {
          state.before = before.value; render('', 'before');
        });
      }
      const error = element('p', 'dialog-error', notice);
      error.setAttribute('role', 'alert');
      const bar = element('div', 'dialog-actions');
      const cancel = element('button', 'secondary', '취소');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { if (current()) app.closeDialog(); });
      const save = element('button', 'primary', actions[state.mode]);
      save.type = 'submit'; save.disabled = !validTarget || !validPosition;
      bar.append(cancel, save); form.append(fields, error, bar);
      modal.body.replaceChildren(form);
      mode.addEventListener('change', () => {
        state.mode = mode.value; initialValues(); render('', 'action');
      });
      (form.elements.namedItem(focusName || (moving ? 'parent' : 'name')) || mode).focus();
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || save.disabled || composing || compositionEnter || !form.isConnected || !current()) return;
        const live = layout(), liveRoom = live.byId.get(state.target);
        if ((!creating && (!liveRoom || (renaming && liveRoom.can_rename !== true))) ||
            (renaming && liveRoom.name !== state.expected) ||
            (!renaming && ((state.parent && !live.parents(moving ? liveRoom : null).some(row => row.id === state.parent)) ||
              (state.before && !live.siblings(state.parent, moving ? liveRoom : null).some(row => row.id === state.before))))) {
          await reload(false, '채널 목록이 변경되었습니다. 최신 이름과 위치를 확인한 후 다시 저장해 주세요.');
          return;
        }
        const name = form.elements.namedItem('name')?.value.trim() || '';
        if (!moving && (!name || [...name].length > 100 || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(name))) {
          error.textContent = '채널 이름은 제어 문자 없이 1~100자로 입력해 주세요.';
          form.elements.namedItem('name').focus(); return;
        }
        let route = app.path('navigation');
        let payload = { action: state.mode, parent: state.parent || null, before: state.before || null, version: state.version };
        if (renaming) {
          route = app.path('channel-info', { channel: state.target });
          payload = { action: 'rename', expectedName: state.expected, name };
        } else if (creating) {
          const draft = JSON.stringify([name, state.parent, state.before]);
          if (createAttempt?.draft !== draft) createAttempt = { draft, id: crypto.randomUUID() };
          Object.assign(payload, { name, requestId: createAttempt.id });
        } else payload.channel = state.target;
        busy = true; error.textContent = '';
        for (const control of form.elements) control.disabled = true;
        try {
          const result = await app.api(route, payload);
          if (!current()) return;
          if (result.conflict) {
            await reload(false, '다른 곳에서 채널을 변경했습니다. 최신 내용을 확인한 후 다시 저장해 주세요.');
            return;
          }
          if (!result.id || (!creating && result.id !== state.target)) throw new Error('채널 변경 결과를 확인할 수 없습니다.');
          completed = { id: result.id, created: creating, note: creating ? '채널을 추가했습니다.' : renaming ? '채널 이름을 변경했습니다.' : result.changed === false ? '채널 위치가 같습니다.' : '채널을 이동했습니다.' };
          await finish();
        } catch (e) {
          if (!current() || app.authError(e)) return;
          if ([403, 404, 409].includes(e.status)) {
            await reload(false, e.status === 409 ? '다른 곳에서 채널 순서를 변경했습니다. 상위 채널과 순서를 확인한 후 다시 저장해 주세요.' : '채널 또는 관리 권한이 변경되었습니다. 최신 목록을 확인해 주세요.');
          } else {
            render(e.message);
          }
        } finally { busy = false; }
      });
    }
    async function finish() {
      if (!current()) return;
      message('변경된 채널을 불러오는 중입니다.');
      try {
        await app.refresh();
        if (!current()) return;
        const savedRoom = layout().byId.get(completed.id);
        app.closeDialog(); app.notify(completed.note);
        if (completed.created && savedRoom) app.openChannel(savedRoom);
      } catch (e) {
        if (current() && !app.authError(e)) message(completed.note + ' 채널 목록을 다시 불러와 주세요.', () => void finish());
      }
    }
    void reload(true);
  }
  window.MessengerNavigationAdmin = { init(hooks) { app = hooks; }, open };
})();
