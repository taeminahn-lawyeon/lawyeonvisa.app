(() => {
  'use strict';
  const actions = { create: '채널 추가', rename: '이름 변경', move: '채널 이동', invite: '참여자 초대', lifecycle: '보관·참여자 관리', delete: '채널 삭제' };
  const phaseKeys = { inquiry: 'inquiries', active: 'active_cases', closed: 'closed_cases' };
  const serviceAuthor = '626f7400-0000-4000-8000-000000000001';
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
    const matters = app.getChannels().filter(room => room.id && room.kind === 'case' && !room.nav_id &&
      !room.archived_at && Object.hasOwn(phaseKeys, room.case_phase)).sort((a,b) => a.name.localeCompare(b.name, 'ko'));
    const archived = app.getChannels().filter(room => room.id && room.kind === 'case' && room.archived_at &&
      (room.nav_visible === true || (!room.nav_id && Object.hasOwn(phaseKeys,room.case_phase))));
    for (const room of [...matters,...archived]) byId.set(room.id, room);
    const label = room => {
      if (room.archived_at) return room.name + ' (보관됨)';
      if (!room.nav_id) {
        const bucket = byKey.get(phaseKeys[room.case_phase]);
        return [...(bucket ? paths.get(bucket.id).path.map(row => row.name) : []), room.name].join(' › ');
      }
      return paths.get(room.id).path.map(row => row.name).join(' › ');
    };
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
    return { rooms, matters, archived, byKey, byId, label, parents, siblings };
  }

  function permitted(tree, mode) {
    const all = [...tree.rooms, ...tree.matters];
    if (mode === 'lifecycle') return app.manageLifecycle && (!app.canManageLifecycle || app.canManageLifecycle()) ? [...all,...tree.archived].filter(room =>
      room.kind === 'case' && room.sidebar_group !== 'case_root' && room.can_rename === true) : [];
    if (mode === 'delete') return app.removeChannel ? [...all,...tree.archived].filter(room => room.can_delete === true && room.kind !== 'announcement' && room.sidebar_group !== 'case_root') : [];
    if (mode === 'invite') return app.canInvite?.() ? all.filter(room => room.can_add_members === true) : [];
    if (mode === 'rename') return all.filter(room => room.can_rename === true);
    if (mode === 'move') return [...tree.rooms, ...tree.matters.filter(room => room.can_post === true)];
    return [];
  }

  function open(channel = null, initialPhase = 'active') {
    const session = app?.getSession();
    const canOpen = () => app.canManage() && (!app.canOpen || app.canOpen());
    if (!session || !canOpen()) return;
    if (channel && !layout().byId.has(channel.id)) return;
    const modal = app.beginDialog('채널 관리');
    const state = {
      mode: channel?.can_rename ? 'rename' : channel?.can_add_members && app.canInvite?.() ? 'invite' : 'create',
      target: channel?.id || '', kind: 'work',
      name: '', expected: '', parent: '', before: '', phase: initialPhase, expectedPhase: '', version: null
    };
    const selectedPeople = new Set();
    let tree, busy = false, createAttempt, completed;
    const sameActor = () => app.getSession() === session;
    function current() {
      if (!modal.current()) return false;
      if (sameActor() && canOpen()) return true;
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
      state.expectedPhase = room?.case_phase || '';
      state.phase = state.expectedPhase || initialPhase || 'active';
      selectedPeople.clear();
      if (state.mode === 'create' && room && tree.parents(null).includes(room)) state.parent = room.id;
      if (state.mode === 'move' && room?.nav_id) {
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
        if (!info.can_manage) { app.closeDialog(); return; }
        if (!Number.isSafeInteger(info.version) || info.version < 0) throw new Error('채널 목록 버전을 확인할 수 없습니다.');
        state.version = info.version;
        await app.refresh();
        if (!current()) return;
        tree = layout();
        if (state.target && !tree.byId.has(state.target)) {
          state.target = '';
          if (state.mode === 'rename') state.name = state.expected = '';
        }
        if (initial) initialValues();
        else {
          state.expected = tree.byId.get(state.target)?.name || '';
          state.expectedPhase = tree.byId.get(state.target)?.case_phase || '';
        }
        render(notice);
      } catch (error) {
        if (current() && !app.authError(error)) message(error.message, () => void reload(initial, notice));
      }
    }

    function render(notice = '', focusName = '') {
      if (!current()) return;
      const form = element('form', 'dialog-form navigation-admin-form');
      const fields = element('div', 'dialog-fields');
      const choices = Object.entries(actions).filter(([key]) => key === 'create' || permitted(tree,key).length);
      if (!choices.some(([key]) => key === state.mode)) state.mode = 'create';
      const mode = select('action', choices, state.mode);
      fields.append(field('작업', mode));
      const room = tree.byId.get(state.target);
      const moving = state.mode === 'move';
      const creating = state.mode === 'create';
      const renaming = state.mode === 'rename';
      const inviting = state.mode === 'invite';
      const deleting = state.mode === 'delete';
      const managingLifecycle = state.mode === 'lifecycle';
      const creatingMatter = creating && state.kind === 'matter';
      const movingMatter = moving && Boolean(room?.case_phase) && !room?.nav_id;
      const hierarchy = creating && !creatingMatter || moving && Boolean(room?.nav_id);
      const available = permitted(tree,state.mode);
      const validTarget = creating || available.includes(room);
      if (creating && app.createCase) {
        const kind = select('kind',[['work','업무 채널'],['matter','의뢰인 사건 채널']],state.kind);
        fields.append(field('채널 유형',kind));
        kind.addEventListener('change',() => {
          state.kind = kind.value; render('', 'kind');
        });
      }
      if (!creating) {
        const target = select('channel', [['', '채널 선택'], ...available.map(row => [row.id, tree.label(row)])], validTarget ? state.target : '');
        fields.append(field('대상 채널', target));
        target.addEventListener('change', () => {
          state.target = target.value; initialValues(); render('', 'channel');
        });
      }
      let composing = false, compositionEnter = false;
      if (renaming || creating && !creatingMatter) {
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
      let confirmation = null;
      if (deleting && validTarget) {
        fields.append(element('p','channel-deletion-warning','삭제하면 이 채널의 대화, 답글, 첨부파일, 초안과 업무 기록을 복구할 수 없습니다.'));
        confirmation = element('input');
        confirmation.type = 'text'; confirmation.name = 'confirmation'; confirmation.autocomplete = 'off';
        confirmation.spellcheck = false;
        fields.append(field('현재 채널 이름을 그대로 입력하세요',confirmation));
        confirmation.addEventListener('compositionstart',() => { composing = true; });
        confirmation.addEventListener('compositionend',() => { composing = false; });
        confirmation.addEventListener('input',() => { save.disabled = confirmation.value !== state.expected; });
      }
      let validPosition = true;
      if (hierarchy) {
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
      if (movingMatter) {
        const phase = window.WorkspaceTree.phaseSelect(state.phase);
        fields.append(field('이동할 사건 목록',phase));
        phase.addEventListener('change',() => { state.phase = phase.value; render('', 'casePhase'); });
        validPosition = state.phase !== state.expectedPhase;
      }
      if (creatingMatter) fields.append(element('p','field-note','사건 이름과 문의·진행·종결 중 어느 목록에 둘지 다음 화면에서 정합니다.'));
      if (inviting && validTarget) {
        const members = room.members || [];
        const existing = new Set(members.map(person => person.id));
        fields.append(element('h3','field-label','현재 참여자'),
          element('p','field-note',members.map(person => person.name).join(', ') || '현재 참여자가 없습니다.'));
        const people = app.getPeople().filter(person => person.id !== serviceAuthor && !existing.has(person.id));
        for (const id of selectedPeople) if (!people.some(person => person.id === id)) selectedPeople.delete(id);
        if (!people.length) fields.append(element('p','field-note','초대 가능한 승인 팀원이 모두 참여하고 있습니다.'));
        else {
          const group = element('fieldset','member-choices');
          group.append(element('legend','field-label','초대할 팀원'));
          for (const person of people) {
            const label = element('label','member-choice'), check = element('input');
            check.type = 'checkbox'; check.checked = selectedPeople.has(person.id);
            check.addEventListener('change',() => {
              if (check.checked) selectedPeople.add(person.id); else selectedPeople.delete(person.id);
              save.disabled = !selectedPeople.size;
            });
            label.append(check,element('span','',person.name)); group.append(label);
          }
          fields.append(group);
        }
      }
      const error = element('p', 'dialog-error', notice);
      error.setAttribute('role', 'alert');
      const bar = element('div', 'dialog-actions');
      const cancel = element('button', 'secondary', '취소');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { if (current()) app.closeDialog(); });
      const save = element('button', deleting ? 'message-delete-confirm' : 'primary', deleting ? '채널 영구 삭제' : (creatingMatter || managingLifecycle) ? '다음' : actions[state.mode]);
      save.type = deleting ? 'button' : 'submit';
      save.disabled = !validTarget || !validPosition || (inviting && !selectedPeople.size) || deleting;
      bar.append(cancel, save); form.append(fields, error, bar);
      modal.body.replaceChildren(form);
      mode.addEventListener('change', () => {
        state.mode = mode.value; initialValues(); render('', 'action');
      });
      (form.elements.namedItem(focusName || (moving ? 'parent' : 'name')) || mode).focus();
      async function submit(event) {
        event.preventDefault();
        if (busy || save.disabled || composing || compositionEnter || !form.isConnected || !current()) return;
        if (deleting && (!confirmation || confirmation.value !== state.expected)) return;
        if (creatingMatter) { app.createCase(state.phase); return; }
        const live = layout(), liveRoom = live.byId.get(state.target);
        if ((hierarchy && (!app.canManage() || !Number.isSafeInteger(state.version))) ||
            (!creating && !permitted(live,state.mode).includes(liveRoom)) ||
            ((renaming || deleting) && liveRoom.name !== state.expected) ||
            (movingMatter && liveRoom.case_phase !== state.expectedPhase) ||
            (hierarchy && ((state.parent && !live.parents(moving ? liveRoom : null).some(row => row.id === state.parent)) ||
              (state.before && !live.siblings(state.parent, moving ? liveRoom : null).some(row => row.id === state.before))))) {
          await reload(false, '채널 목록이 변경되었습니다. 최신 이름과 위치를 확인한 후 다시 저장해 주세요.');
          return;
        }
        if (managingLifecycle) { app.manageLifecycle(liveRoom); return; }
        const name = form.elements.namedItem('name')?.value.trim() || '';
        if ((creating || renaming) && (!name || [...name].length > 100 || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(name))) {
          error.textContent = '채널 이름은 제어 문자 없이 1~100자로 입력해 주세요.';
          form.elements.namedItem('name').focus(); return;
        }
        let route = app.path('navigation');
        let payload = { action: state.mode, parent: state.parent || null, before: state.before || null, version: state.version };
        if (renaming || deleting) {
          route = app.path('channel-info', { channel: state.target });
          payload = deleting ? {action:'delete',expectedName:state.expected} : {action:'rename',expectedName:state.expected,name};
        } else if (movingMatter) {
          route = app.path('channel-info', { channel: state.target });
          payload = { action: 'phase', phase: state.phase, expectedPhase: state.expectedPhase };
        } else if (inviting) {
          const approved = new Set(app.getPeople().filter(person => person.id !== serviceAuthor).map(person => person.id));
          const members = [...selectedPeople];
          if (!members.length || members.some(id => !approved.has(id))) {
            await reload(false,'초대할 수 있는 팀원이 변경되었습니다. 최신 명단을 확인해 주세요.'); return;
          }
          route = app.path('channel-info',{channel:state.target});
          payload = { action:'invite', members };
        } else if (creating) {
          const draft = JSON.stringify([name, state.parent, state.before]);
          if (createAttempt?.draft !== draft) createAttempt = { draft, id: crypto.randomUUID() };
          Object.assign(payload, { name, requestId: createAttempt.id });
        } else payload.channel = state.target;
        busy = true; error.textContent = '';
        for (const control of form.elements) control.disabled = true;
        try {
          const result = await app.api(route, payload);
          if (deleting && sameActor() && result.id === state.target && result.deleted === true && !result.conflict) {
            if (current()) app.closeDialog();
            app.removeChannel(result.id);
            app.notify('채널을 삭제했습니다.');
            return;
          }
          if (!current()) return;
          if (result.conflict) {
            await reload(false, '다른 곳에서 채널을 변경했습니다. 최신 내용을 확인한 후 다시 저장해 주세요.');
            return;
          }
          if (deleting) throw new Error('채널 삭제 결과를 확인하지 못했습니다.');
          if (inviting) {
            if (!result.ok) throw new Error('초대 결과를 확인할 수 없습니다.');
            completed = { id:state.target, members:payload.members, note:'참여자를 초대했습니다.' };
          } else {
            if (!result.id || (!creating && result.id !== state.target)) throw new Error('채널 변경 결과를 확인할 수 없습니다.');
            completed = { id: result.id, created: creating, note: creating ? '채널을 추가했습니다.' : renaming ? '채널 이름을 변경했습니다.' : result.changed === false ? '채널 위치가 같습니다.' : '채널을 이동했습니다.' };
          }
          await finish();
        } catch (e) {
          if (!current() || app.authError(e)) return;
          if ([403, 404, 409].includes(e.status)) {
            await reload(false, e.status === 409 ? '다른 곳에서 채널을 변경했습니다. 최신 내용을 확인한 후 다시 저장해 주세요.' : '채널 또는 관리 권한이 변경되었습니다. 최신 목록을 확인해 주세요.');
          } else {
            render(e.message);
          }
        } finally { busy = false; }
      }
      if (deleting) {
        form.addEventListener('submit', event => event.preventDefault());
        save.addEventListener('click',submit);
      } else form.addEventListener('submit',submit);
    }
    async function finish() {
      if (!current()) return;
      message('변경된 채널을 불러오는 중입니다.');
      try {
        await app.refresh();
        if (!current()) return;
        const savedRoom = layout().byId.get(completed.id);
        if (completed.members && !completed.members.every(id => savedRoom?.members?.some(person => person.id === id))) {
          completed = null;
          await reload(false,'초대 후 참여자 명단이 변경되었습니다. 최신 명단을 확인해 주세요.');
          return;
        }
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
