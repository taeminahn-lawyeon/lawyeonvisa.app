(() => {
  'use strict';
  const actions = { create: '채널 추가', rename: '이름 변경', move: '채널 이동', invite: '참여자 초대', lifecycle: '참여자 관리', archive: '채널 보관', archived: '보관한 채널', delete: '채널 삭제' };
  const phaseKeys = { inquiry: 'inquiries', active: 'active_cases', closed: 'closed_cases' };
  const serviceAuthor = '626f7400-0000-4000-8000-000000000001';
  const maxLevels = 3;
  const collator = new Intl.Collator('ko', {numeric: true});
  let savingMove = false;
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

  function button(label, onClick, className = 'secondary') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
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
      !room.archived_at && Object.hasOwn(phaseKeys, room.case_phase)).sort((a,b) =>
        (a.case_order ?? Infinity) - (b.case_order ?? Infinity) || collator.compare(a.name,b.name) || a.id.localeCompare(b.id));
    const archived = app.getChannels().filter(room => room.id && room.kind === 'case' && room.archived_at &&
      (room.nav_visible === true || (!room.nav_id && Object.hasOwn(phaseKeys,room.case_phase))));
    for (const room of [...matters,...archived]) byId.set(room.id, room);
    const label = room => {
      if (room.archived_at && room.nav_id) {
        const parent = byKey.get(room.nav_parent);
        return [...(parent ? paths.get(parent.id).path.map(row => row.name) : []), room.name].join(' › ');
      }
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
    const folders = new Set([phaseKeys.active, ...rooms.map(row => row.nav_parent), ...matters.map(row => phaseKeys[row.case_phase])]);
    const isFolder = room => Boolean(room?.nav_id && folders.has(room.nav_id));
    // Case lists accept new conversations independently of the navigation depth limit.
    function destinations(moving) {
      const options = parents(moving);
      if (!moving) for (const key of Object.values(phaseKeys)) {
        const bucket = byKey.get(key);
        if (bucket && !options.includes(bucket)) options.push(bucket);
      }
      return options;
    }
    return { rooms, matters, archived, byKey, byId, label, parents, destinations, siblings, isFolder };
  }

  function invitees(room) {
    const existing = new Set((room.members || []).map(person => person.id));
    return app.getPeople().filter(person => person.id !== serviceAuthor && !existing.has(person.id));
  }

  function permitted(tree, mode, room) {
    if (mode === 'create') return true;
    if (!room || tree.byId.get(room.id) !== room) return false;
    if (mode === 'archive' || mode === 'archived' || mode === 'lifecycle') {
      if (!app.manageLifecycle || !app.canManageLifecycle?.() || room.kind !== 'case' ||
          room.sidebar_group === 'case_root' || tree.isFolder(room)) return false;
      if (mode === 'archived') return Boolean(room.archived_at);
      if (room.archived_at || room.can_rename !== true) return false;
      if (mode === 'archive') return !room.nav_id || (!Object.values(phaseKeys).includes(room.nav_id) &&
        !tree.archived.some(row => row.nav_parent === room.nav_id));
      return (room.members || []).some(person => person.id !== serviceAuthor && person.id !== app.getStaffId?.());
    }
    if (mode === 'delete') return app.removeChannel && room.can_delete === true &&
      room.kind !== 'announcement' && room.sidebar_group !== 'case_root';
    if (room.archived_at) return false;
    if (mode === 'invite') return !tree.isFolder(room) && app.canInvite?.() &&
      room.can_add_members === true && invitees(room).length > 0;
    if (mode === 'rename') return room.can_rename === true;
    if (mode === 'move') return Boolean(room.nav_id) || room.can_post === true;
    return false;
  }

  const nextId = (rows, room) => rows[rows.indexOf(room) + 1]?.id || '';
  const casesIn = (tree, phase) => tree.matters.filter(room => room.case_phase === phase);

  // Always describe the final position using stable channel IDs, never row indexes.
  function planMove(tree, id, targetId, zone) {
    const room = tree.byId.get(id), target = tree.byId.get(targetId);
    if (!permitted(tree, 'move', room) || !target || room === target || target.archived_at) return null;
    const inside = zone === 'inside';
    let parent, peers, previous, phase = '';
    if (!room.nav_id) {
      phase = inside ? window.WorkspaceTree.phaseOf(target.nav_id) : target.case_phase;
      if (!phase || (!app.canOrderCases?.() && (!inside || phase === room.case_phase))) return null;
      parent = tree.byKey.get(phaseKeys[phase]);
      previous = casesIn(tree, room.case_phase);
      peers = casesIn(tree, phase);
    } else {
      if (!target.nav_id) return null;
      parent = inside ? target : tree.byKey.get(target.nav_parent);
      if ((!inside && target.nav_parent && !parent) || (parent && !tree.parents(room).includes(parent))) return null;
      previous = tree.siblings(tree.byKey.get(room.nav_parent)?.id, null);
      peers = tree.siblings(parent?.id, null);
    }
    const remaining = peers.filter(row => row !== room);
    const before = inside ? '' : zone === 'before' ? target.id : nextId(remaining, target);
    const from = nextId(previous, room);
    if (previous.includes(target) || inside) {
      const sameParent = phase ? phase === room.case_phase : (parent?.nav_id || null) === (room.nav_parent || null);
      if (sameParent && before === from) return null;
    }
    return { targetId, zone, phase, parent: parent?.id || '', before, from,
      origin: room.nav_parent || room.case_phase || '', convert: Boolean(parent && !tree.isFolder(parent)) };
  }

  function moveRequest(room, phase, parent, before, version) {
    if (!room.nav_id) {
      const transition = {phase, expectedPhase:room.case_phase};
      if (!app.canOrderCases?.()) return [app.path('channel-info',{channel:room.id}), {action:'phase', ...transition}];
      return [app.path('navigation'), {action:'move_case',channel:room.id,...transition,before:before || null,version}];
    }
    return [app.path('navigation'), {action:'move',channel:room.id,parent:parent || null,before:before || null,version}];
  }

  function beginMove(id) {
    const session = app?.getSession();
    const current = () => session && app.getSession() === session && app.canManage() && (!app.canOpen || app.canOpen());
    if (savingMove || !current()) return null;
    const tree = layout(), room = tree.byId.get(id);
    if (!permitted(tree, 'move', room)) return null;
    const preview = (targetId, zone) => current() && planMove(tree, id, targetId, zone);
    async function drop(targetId, zone) {
      const plan = preview(targetId, zone);
      if (!plan || savingMove) return;
      if (plan.convert) return open(room, 'active', 'move', plan);
      savingMove = true;
      let saved = false;
      try {
        const info = await app.api(app.path('navigation'));
        if (!current()) return;
        await app.refresh();
        if (!current()) return;
        const live = layout();
        if (!info.can_manage || !Number.isSafeInteger(info.version) ||
            JSON.stringify(planMove(live, id, targetId, zone)) !== JSON.stringify(plan)) {
          app.notify('채널 목록이 바뀌었습니다. 위치를 다시 확인해 주세요.'); return;
        }
        const response = await app.api(...moveRequest(live.byId.get(id), plan.phase, plan.parent, plan.before, info.version));
        if (!current()) return;
        if (response.conflict || response.id !== id) throw Object.assign(new Error(), {status:409});
        saved = true;
        await app.refresh();
        if (!current()) return;
        window.WorkspaceTree.reveal?.(id);
        app.notify(response.changed === false ? '채널 위치가 같습니다.' : '채널을 이동했습니다.');
      } catch (error) {
        if (!current() || app.authError(error)) return;
        if (!saved && [403,404,409].includes(error.status)) {
          await app.refresh().catch(() => {});
          if (current()) app.notify('채널 목록이나 권한이 바뀌었습니다. 위치를 다시 확인해 주세요.');
        } else app.notify(saved ? '이동했습니다. 목록을 다시 불러와 주세요.' : '채널을 이동하지 못했습니다. 위치를 확인해 주세요.');
      } finally { savingMove = false; }
    }
    return {preview, drop};
  }

  function open(channel = null, initialPhase = 'active', action = 'overview', plan = null) {
    const session = app?.getSession();
    const canOpen = () => app.canManage() && (!app.canOpen || app.canOpen());
    if (!session || !canOpen()) return;
    const active = app.getActive?.(), selected = channel || active;
    const modal = app.beginDialog('채널 관리');
    const state = {
      mode: action, target: selected?.kind === 'direct' ? '' : selected?.id || '',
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
      state.phase = state.expectedPhase || window.WorkspaceTree?.phaseOf?.(room?.nav_id) || initialPhase || 'active';
      selectedPeople.clear();
      // Creating next to a conversation must never silently turn it into a folder.
      if (state.mode === 'create' && room) {
        const parent = !room.nav_id ? tree.byKey.get(phaseKeys[room.case_phase]) :
          tree.isFolder(room) ? room : tree.byKey.get(room.nav_parent);
        if (parent && tree.destinations(null).includes(parent)) state.parent = parent.id;
      }
      if (state.mode === 'move' && room?.nav_id) {
        state.parent = room.nav_parent ? tree.byKey.get(room.nav_parent)?.id || 'unavailable' : '';
        const peers = tree.siblings(state.parent, null);
        state.before = peers[peers.indexOf(room) + 1]?.id || '';
      }
      if (state.mode === 'move' && room?.case_phase && app.canOrderCases?.()) {
        state.before = nextId(casesIn(tree, room.case_phase), room);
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
          if (state.mode !== 'create') state.mode = 'overview';
        }
        if (initial) {
          initialValues();
          if (plan) {
            if (JSON.stringify(planMove(tree, state.target, plan.targetId, plan.zone)) === JSON.stringify(plan)) {
              state.before = plan.before;
              if (plan.phase) state.phase = plan.phase;
              else state.parent = plan.parent;
            } else {
              notice = '채널 목록이 바뀌었습니다. 위치를 다시 확인해 주세요.';
            }
          }
        }
        else {
          state.expected = tree.byId.get(state.target)?.name || '';
          state.expectedPhase = tree.byId.get(state.target)?.case_phase || '';
        }
        render(notice);
      } catch (error) {
        if (current() && !app.authError(error)) message(error.message, () => void reload(initial, notice));
      }
    }

    function chooseAction(action) {
      if (!current() || busy) return;
      state.mode = action;
      initialValues();
      render();
    }

    function command(key, label, run = () => chooseAction(key), css) {
      const control = button(label || actions[key], run, css);
      control.dataset.action = key;
      return control;
    }

    function manage(room, key) {
      if (busy || !current()) return;
      const live = layout(), selected = live.byId.get(room.id);
      if (!permitted(live, key, selected) || selected.name !== room.name) {
        void reload(false, '채널 정보가 변경되었습니다. 최신 목록을 확인해 주세요.');
        return;
      }
      app.manageLifecycle(selected, key === 'lifecycle' ? undefined : key === 'archived' ? 'unarchive' : 'archive');
    }

    function roomPicker(form, fields) {
      const mode = state.mode, browsing = mode === 'overview';
      const rows = mode === 'archived' ? tree.archived : window.WorkspaceTree.inSidebarOrder([...tree.rooms, ...tree.matters]);
      const choices = rows.filter(room => browsing || permitted(tree, mode, room));
      const search = element('input');
      search.type = 'search'; search.name = 'channelSearch'; search.autocomplete = 'off';
      search.placeholder = '채널 이름이나 상위 경로 검색';
      search.setAttribute('aria-label', '채널 검색');
      const matches = element('div', 'navigation-admin-results');
      function draw() {
        const words = search.value.trim().toLocaleLowerCase().split(/\s+/);
        matches.replaceChildren();
        for (const room of choices) {
          const path = tree.label(room);
          if (!words.every(word => path.toLocaleLowerCase().includes(word))) continue;
          const result = button(path + (tree.isFolder(room) ? ' (폴더)' : ''), () => {
            if (!current() || busy) return;
            if (!browsing) { manage(room, mode); return; }
            state.target = room.id;
            initialValues();
            render('', 'selected');
          }, 'navigation-admin-result');
          result.dataset.channel = room.id;
          if (room.id === state.target) result.setAttribute('aria-current', 'true');
          matches.append(result);
        }
        if (!matches.childElementCount) matches.append(element('p', 'field-note', search.value.trim() ?
          '일치하는 채널이 없습니다.' : mode === 'archived' ? '보관한 채널이 없습니다.' :
          browsing ? '관리할 채널이 없습니다.' : '보관할 수 있는 채널이 없습니다.'));
        fields.hidden = Boolean(search.value.trim());
      }
      search.addEventListener('input', draw);
      search.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter' || event.key === 'ArrowDown') {
          event.preventDefault();
          const first = matches.querySelector('button');
          if (event.key === 'Enter' && first && matches.childElementCount === 1) first.click();
          else first?.focus();
        }
      });
      draw();
      form.append(search, matches);
    }

    function canNotify(tree, room) {
      return room && !room.archived_at && !tree.isFolder(room) && (!app.isChannel || app.isChannel(room)) &&
        (!app.canNotify || app.canNotify()) && window.MessengerDelivery?.preferences;
    }

    function overview(fields, room, enabled) {
      if (!room) return;
      const folder = tree.isFolder(room);
      const type = room.archived_at ? '보관한 채널' : folder ? '폴더' : room.kind === 'announcement' ? '공지 채널' : '채널';
      const info = element('section', 'navigation-admin-info');
      info.dataset.channel = room.id;
      info.tabIndex = -1;
      const currentRoom = room.id === active?.id;
      info.append(element('span', 'field-label', currentRoom && type === '채널' ? '현재 채널' : type),
        element('strong', '', tree.label(room)));
      if (folder) {
        info.append(element('p', 'field-note', '폴더는 목록을 펼치고 접는 용도입니다. 참여자와 알림은 하위 채널별로 관리하세요.'));
      } else {
        const names = (room.members || []).map(person => person.id === serviceAuthor ? 'Relo (자동 참여)' :
          person.name + (person.id === app.getStaffId?.() ? ' (나)' : ''));
        info.append(element('p', 'field-note', names.length ? '참여자 · ' + names.join(', ') : '현재 참여자가 없습니다.'));
        if (room.can_add_members && app.canInvite?.() && !enabled('invite')) {
          info.append(element('p', 'field-note', '초대 가능한 팀원이 모두 참여하고 있습니다.'));
        }
      }
      const quick = element('div', 'navigation-admin-quick');
      for (const key of ['rename', 'move', 'invite']) if (enabled(key)) quick.append(command(key));
      if (enabled('lifecycle')) quick.append(command('lifecycle', null, () => manage(room, 'lifecycle')));
      if (enabled('archived')) quick.append(command('archived', '보관 해제', () => manage(room, 'archived')));
      if (canNotify(tree, room)) quick.append(command('notify', '내 알림 설정', () => {
        if (busy || !current()) return;
        const live = layout(), selected = live.byId.get(room.id);
        if (canNotify(live, selected)) window.MessengerDelivery.preferences(false, selected);
        else void reload(false, '알림 설정을 변경할 채널을 다시 확인해 주세요.');
      }));
      if (!folder && app.canPurge?.() && app.openDeleted) quick.append(command('purge', '삭제한 메시지', () => {
        if (busy || !current() || !app.canPurge()) return;
        const selected = layout().byId.get(room.id);
        if (selected) app.openDeleted(selected);
      }));
      if (enabled('delete')) quick.append(command('delete', null, undefined, 'secondary navigation-remove'));
      if (quick.childElementCount) info.append(quick);
      fields.append(info);
    }

    function render(notice = '', focusName = '') {
      if (!current()) return;
      const form = element('form', 'dialog-form navigation-admin-form');
      const fields = element('div', 'dialog-fields');
      const room = tree.byId.get(state.target);
      const enabled = key => permitted(tree, key, room);
      const archiving = state.mode === 'archive' || state.mode === 'archived';
      if (!archiving && !enabled(state.mode)) state.mode = 'overview';
      const moving = state.mode === 'move';
      const creating = state.mode === 'create';
      const renaming = state.mode === 'rename';
      const inviting = state.mode === 'invite';
      const deleting = state.mode === 'delete';
      const newPhase = creating && window.WorkspaceTree.phaseOf(tree.byId.get(state.parent)?.nav_id);
      const movingMatter = moving && Boolean(room?.case_phase) && !room?.nav_id;
      const hierarchy = creating || moving && Boolean(room?.nav_id);
      const validTarget = enabled(state.mode);
      const error = element('p', 'dialog-error', notice);
      error.setAttribute('role', 'alert');
      if (state.mode === 'overview' || archiving) {
        const shortcuts = element('div', 'navigation-admin-create');
        form.addEventListener('submit', event => event.preventDefault());
        form.append(shortcuts);
        if (archiving) {
          const restoring = state.mode === 'archived';
          shortcuts.append(command('overview', '채널 관리'), restoring ? command('archive') : command('archived'));
          form.append(element('strong', '', restoring ? '보관을 해제할 채널 선택' : '보관할 채널 선택'));
        } else {
          shortcuts.append(command('create', null, undefined, 'primary'));
          if (app.canManageLifecycle?.()) shortcuts.append(command('archive'));
          overview(fields, room, enabled);
        }
        roomPicker(form, fields);
        form.append(fields, error);
        modal.body.replaceChildren(form);
        const selected = form.querySelector('[aria-current="true"]');
        if (selected) selected.parentNode.scrollTop = selected.offsetTop - selected.parentNode.offsetTop;
        const focus = focusName === 'selected' && form.querySelector('.navigation-admin-info');
        (focus || shortcuts.firstChild).focus();
        return;
      }
      fields.append(element('strong', '', creating ? actions.create : actions[state.mode] + ' · ' + tree.label(room)));
      let composing = false, compositionEnter = false;
      if (renaming || creating) {
        const name = element('input');
        name.type = 'text'; name.name = 'name'; name.autocomplete = 'off'; name.required = true;
        name.value = state.name;
        name.addEventListener('input', () => { state.name = name.value; updateSave(); });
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
        confirmation.addEventListener('input', updateSave);
      }
      let validPosition = true, folderConsent = null;
      function confirmConversion(destination) {
        if (!destination || tree.isFolder(destination)) return;
        const warning = element('label', 'navigation-admin-warning');
        folderConsent = element('input');
        folderConsent.name = 'confirmFolder'; folderConsent.type = 'checkbox';
        folderConsent.addEventListener('change', updateSave);
        warning.append(folderConsent, element('span', '',
          '‘' + destination.name + '’을 폴더로 전환합니다. 기존 대화와 초안은 삭제되지 않지만 목록에서 열 수 없게 됩니다.'));
        fields.append(warning);
      }
      if (hierarchy) {
        const parentRows = window.WorkspaceTree.inSidebarOrder(tree.destinations(moving ? room : null));
        const parentOptions = [['', '최상위'], ...parentRows.map(row =>
          [row.id, tree.label(row) + (tree.isFolder(row) ? '' : ' (폴더로 전환)')])];
        const hasParent = parentOptions.some(([id]) => id === state.parent);
        if (!hasParent) parentOptions.unshift([state.parent, '상위 채널을 다시 선택하세요']);
        const parent = select('parent', parentOptions, state.parent);
        if (!hasParent) parent.options[0].disabled = true;
        fields.append(field('위치', parent));
        const destination = tree.byId.get(state.parent);
        const peers = hasParent ? tree.siblings(state.parent, moving ? room : null) : [];
        const beforeOptions = [['', '맨 뒤'], ...peers.map(row => [row.id, row.name + ' 앞'])];
        const hasBefore = beforeOptions.some(([id]) => id === state.before);
        if (!hasBefore) beforeOptions.unshift([state.before, '순서를 다시 선택하세요']);
        const before = select('before', beforeOptions, state.before);
        if (!hasBefore) before.options[0].disabled = true;
        if (moving) fields.append(field('표시 순서', before));
        if (hasParent) confirmConversion(destination);
        validPosition = hasParent && hasBefore;
        if (moving && validPosition && (room.nav_parent || '') === (destination?.nav_id || '')) {
          const siblings = tree.siblings(state.parent, null);
          validPosition = state.before !== (siblings[siblings.indexOf(room) + 1]?.id || '');
        }
        parent.addEventListener('change', () => {
          state.parent = parent.value; state.before = ''; render('', 'parent');
        });
        before.addEventListener('change', () => {
          state.before = before.value; render('', 'before');
        });
      }
      if (movingMatter) {
        const phase = window.WorkspaceTree.phaseSelect(state.phase, key => {
          const destination = tree.byKey.get(key);
          return destination && tree.label(destination);
        });
        fields.append(field('위치',phase));
        phase.addEventListener('change',() => { state.phase = phase.value; state.before = ''; render('', 'casePhase'); });
        validPosition = state.phase !== state.expectedPhase;
        if (app.canOrderCases?.()) {
          const rows = casesIn(tree, state.phase);
          const choices = [['', '맨 뒤'], ...rows.filter(row => row !== room).map(row => [row.id, row.name + ' 앞'])];
          const before = select('before', choices, state.before);
          before.addEventListener('change', () => { state.before = before.value; render('', 'before'); });
          fields.append(field('표시 순서', before));
          validPosition = choices.some(([id]) => id === state.before) &&
            (validPosition || state.before !== nextId(rows,room));
        }
        confirmConversion(tree.byKey.get(phaseKeys[state.phase]));
      }
      if (inviting && validTarget) {
        const members = room.members || [];
        fields.append(element('h3','field-label','현재 참여자'),
          element('p','field-note',members.map(person => person.name).join(', ') || '현재 참여자가 없습니다.'));
        const people = invitees(room);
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
              updateSave();
            });
            label.append(check,element('span','',person.name)); group.append(label);
          }
          fields.append(group);
        }
      }
      const bar = element('div', 'dialog-actions');
      const cancel = command('overview', '취소');
      const save = element('button', deleting ? 'message-delete-confirm' : 'primary', deleting ? '채널 영구 삭제' : actions[state.mode]);
      save.type = deleting ? 'button' : 'submit';
      function updateSave() {
        const name = state.name.trim();
        save.disabled = !validTarget || !validPosition || (inviting && !selectedPeople.size) ||
          (deleting && confirmation?.value !== state.expected) ||
          (renaming && name === state.expected.trim()) || ((renaming || creating) && !name) ||
          (folderConsent && !folderConsent.checked);
      }
      updateSave();
      bar.append(cancel, save); fields.append(error, bar); form.append(fields);
      modal.body.replaceChildren(form);
      (form.elements.namedItem(focusName || (movingMatter ? 'casePhase' : moving ? 'parent' : deleting ? 'confirmation' : 'name')) || cancel).focus();
      if (renaming && !focusName) form.elements.namedItem('name').select();
      async function submit(event) {
        event.preventDefault();
        if (busy || fields.hidden || save.disabled || composing || compositionEnter || !form.isConnected || !current()) return;
        if (deleting && (!confirmation || confirmation.value !== state.expected)) return;
        const live = layout(), liveRoom = live.byId.get(state.target);
        const bucket = movingMatter && live.byKey.get(phaseKeys[state.phase]);
        if ((hierarchy && (!app.canManage() || !Number.isSafeInteger(state.version))) ||
            !permitted(live, state.mode, liveRoom) ||
            ((renaming || deleting) && liveRoom.name !== state.expected) ||
            (movingMatter && (liveRoom.case_phase !== state.expectedPhase ||
              (bucket && !live.isFolder(bucket) && !folderConsent?.checked) ||
              (state.before && (!app.canOrderCases?.() || !casesIn(live,state.phase).some(c => c.id === state.before))))) ||
            (hierarchy && ((state.parent && !live.destinations(moving ? liveRoom : null).some(row => row.id === state.parent)) ||
              (state.parent && !live.isFolder(live.byId.get(state.parent)) && !folderConsent?.checked) ||
              (state.before && !live.siblings(state.parent, moving ? liveRoom : null).some(row => row.id === state.before))))) {
          await reload(false, '채널 목록이 변경되었습니다. 최신 이름과 위치를 확인한 후 다시 저장해 주세요.');
          return;
        }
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
        } else if (moving) {
          [route,payload] = moveRequest(liveRoom,state.phase,state.parent,state.before,state.version);
        } else if (inviting) {
          const approved = new Set(invitees(liveRoom).map(person => person.id));
          const members = [...selectedPeople];
          if (!members.length || members.some(id => !approved.has(id))) {
            await reload(false,'초대할 수 있는 팀원이 변경되었습니다. 최신 명단을 확인해 주세요.'); return;
          }
          route = app.path('channel-info',{channel:state.target});
          payload = { action:'invite', members };
        } else if (newPhase) {
          route = 'channels';
          payload = { kind: 'case', casePhase: newPhase, name,
            members: [...new Set([app.getStaffId(), ...app.getDefaultMembers()])] };
        } else if (creating) {
          const draft = JSON.stringify([name, state.parent, state.before]);
          if (createAttempt?.draft !== draft) createAttempt = { draft, id: crypto.randomUUID() };
          Object.assign(payload, { name, requestId: createAttempt.id });
        }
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
        if (state.mode === 'move' && savedRoom) window.WorkspaceTree.reveal?.(savedRoom.id);
        if (completed.created && savedRoom && (!app.isChannel || app.isChannel(savedRoom))) app.openChannel(savedRoom);
      } catch (e) {
        if (current() && !app.authError(e)) message(completed.note + ' 채널 목록을 다시 불러와 주세요.', () => void finish());
      }
    }
    void reload(true);
  }
  window.MessengerNavigationAdmin = { init(hooks) { app = hooks; }, open, beginMove };
})();
