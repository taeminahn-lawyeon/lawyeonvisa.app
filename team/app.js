(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const endpoint = 'https://gqistzsergddnpcvuzba.supabase.co/functions/v1/lawyeon-messenger/';
  const channelForm = $('channel-form');
  const replyForm = $('reply-form');
  const dialog = $('workspace-dialog');
  const dayFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  const statuses = ['진행 중', '자료 대기', '제출 완료', '종결'];
  const legacyCenterChannels = ['문의·수임', '센터 회의', '웹사이트·마케팅', '회계·정산'];
  const workspaceTitle = document.title;
  const drafts = new Map();
  const fileDrafts = new Map();
  const deliveries = new Map();
  const readMessages = new Map();
  let token = '', challenge = '', loginVersion = 0, rosterRequest = 0, appliedRoster = 0;
  let staff = null, channels = [], directory = [], active = null, threadId = null;
  let fullWorkspace = false;
  let features = {};
  let fileLimits = null;
  let messageActionsEnabled = false;
  let conversationFilesEnabled = false;
  let channelWorkEnabled = false;
  let timeline = null, discussion = null, polling = false, dialogVersion = 0;
  let openTarget = null, navigationTicket = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(text, className, action) {
    const node = el('button', className, text);
    node.type = 'button';
    if (action) node.addEventListener('click', action);
    return node;
  }
  function path(name, params = {}) {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
    return name + (query.size ? '?' + query : '');
  }
  async function request(route, data, extraHeaders = {}, download = false) {
    const headers = { ...extraHeaders };
    if (token) headers.Authorization = 'Bearer ' + token;
    const controller = new AbortController();
    const options = { cache: 'no-store', credentials: 'omit', headers, signal: controller.signal };
    if (data !== undefined) {
      headers['Content-Type'] = 'application/json';
      Object.assign(options, { method: 'POST', body: JSON.stringify(data) });
    }
    let response, payload;
    const timeout = setTimeout(() => controller.abort(), download || data?.attachments?.length ? 120000 : 15000);
    try {
      response = await fetch(endpoint + route, options);
      payload = download && response.ok ? await response.blob() : await response.json().catch(() => null);
    } catch {
      throw new Error(controller.signal.aborted ? '서버 응답이 지연되고 있습니다. 다시 시도해 주세요.' : '연결이 끊겼습니다. 네트워크 연결을 확인해 주세요.');
    } finally { clearTimeout(timeout); }
    if (!payload || typeof payload !== 'object') {
      throw Object.assign(new Error('서버 응답을 확인할 수 없습니다. 다시 시도해 주세요.'), { status: response.status });
    }
    if (!response.ok) throw Object.assign(new Error(payload.error || '요청을 처리하지 못했습니다.'), { status: response.status });
    return { payload, headers: response.headers };
  }
  async function api(route, data) {
    const order = route === 'channels' && data === undefined ? ++rosterRequest : 0;
    const { payload } = await request(route, data);
    if (order) payload.order = order;
    return payload;
  }
  function clearPrivateState() {
    features = {};
    window.WorkspaceTree?.clear();
    window.MessengerSocial?.setReactionLibrary(null);
    window.PersonalWorkspace?.configure(false,null);
    window.MessengerTeamDirectory?.configure(false,null);
    window.MessengerPush?.reset();
    window.MessengerSharing?.configure(false);
    window.MessengerDelivery?.reset();
    window.MessengerVoice?.cancel();
    window.MessengerDrafts?.reset();
    window.MessengerSocial?.dismiss();
    window.MessengerActions?.clear();
    window.ConversationTabs?.setContext(null, null, false, false);
    fullWorkspace = false;
    fileLimits = null;
    messageActionsEnabled = false;
    conversationFilesEnabled = false;
    channelWorkEnabled = false;
    staff = active = threadId = timeline = discussion = null;
    document.title = workspaceTitle;
    $('thread-channel-name').textContent = '';
    $('case-parent-open').querySelector('.nav-name').textContent = '사건 관리';
    $('case-parent-open').removeAttribute('title');
    $('case-parent-open').disabled = true;
    $('case-parent-unread').hidden = true;
    $('case-parent-unread').removeAttribute('aria-label');
    $('case-tree-toggle').setAttribute('aria-label','사건 관리 하위 채널');
    $('channel-symbol').textContent = '#';
    channelForm.elements.body.placeholder = '메시지 쓰기';
    channels = []; directory = []; drafts.clear(); fileDrafts.clear(); deliveries.clear(); readMessages.clear();
    for (const id of ['announcements', 'center-channels', 'channels', 'closed-channels', 'other-channels', 'archived-channels', 'case-parent-unread', 'direct', 'messages', 'replies', 'staff', 'staff-avatar', 'channel-title', 'channel-subtitle', 'toast']) {
      $(id)?.replaceChildren();
    }
    closeDialog();
    $('workspace').dataset.nav = 'closed';
    $('thread').hidden = true;
    $('manage-members').hidden = true;
    for (const form of [channelForm, replyForm]) {
      form.reset();
      delete form.elements.files.dataset.draft;
      delete form.elements.files.dataset.session;
      form.querySelector('[role=alert]').textContent = '';
      renderFiles(form);
    }
  }
  function authError(error) {
    if (error.status !== 401) return false;
    if (staff) void showLogin('다시 로그인해 주세요.');
    return true;
  }
  async function showLogin(message = '') {
    const version = ++loginVersion;
    clearPrivateState();
    token = challenge = '';
    $('workspace').hidden = true;
    $('boot')?.setAttribute('hidden', '');
    $('login').hidden = false;
    const errorBox = $('login-error');
    errorBox.textContent = message;
    const googleButton = $('google-button');
    googleButton.replaceChildren();
    try {
      const result = await request('sign-in');
      if (version !== loginVersion) return;
      challenge = result.headers.get('x-messenger-challenge') || '';
      const gis = window.google?.accounts?.id;
      if (!gis || !challenge) throw new Error('Google 로그인에 연결할 수 없습니다.');
      let signedOut = Boolean(message);
      try { signedOut ||= sessionStorage.getItem('lawyeon-signed-out') === '1'; } catch {}
      let processing = false;
      gis.initialize({
        client_id: result.payload.clientId, nonce: result.payload.nonce,
        use_fedcm_for_prompt: true, use_fedcm_for_button: false, auto_select: !signedOut,
        callback: async ({ credential }) => {
          if (processing || version !== loginVersion) return;
          processing = true;
          errorBox.textContent = '계정을 확인하고 있습니다.';
          try {
            const auth = await request('sign-in', { credential }, { 'x-messenger-challenge': challenge });
            if (version !== loginVersion) return;
            token = auth.headers.get('x-messenger-session') || '';
            if (!token) throw new Error('로그인 세션을 확인할 수 없습니다.');
            challenge = '';
            const roster = await api('channels');
            if (version !== loginVersion) return;
            try { sessionStorage.removeItem('lawyeon-signed-out'); } catch {}
            $('login').hidden = true;
            $('workspace').hidden = false;
            applyRoster(roster);
            navigateFromUrl();
            if (location.search && !active) writeUrl('replace');
          } catch (e) { if (version === loginVersion) void showLogin(e.message); }
        }
      });
      gis.renderButton(googleButton, { theme: 'outline', size: 'large', text: 'signin_with', locale: 'ko' });
      if (!signedOut) gis.prompt();
    } catch (e) {
      if (version !== loginVersion) return;
      errorBox.textContent = e.message;
      googleButton.replaceChildren(button('다시 연결', 'secondary', () => {
        if (window.google?.accounts?.id) void showLogin();
        else location.reload();
      }));
    }
  }
  function closeDialog() {
    window.MessengerVoice?.closePlayer();
    dialogVersion++;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  let toastTimer;
  function notify(text) {
    $('toast').textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 3200);
  }
  function initial(name) {
    const value = String(name || '').trim();
    return Array.from(value)[0]?.toLocaleUpperCase() || '·';
  }
  function avatar(name, isRelo, klass = 'avatar') {
    const node = el('span', klass, initial(name));
    node.setAttribute('aria-hidden', 'true');
    node.dataset.tone = isRelo ? 'relo' : String(Array.from(name || '').reduce((n, c) => n + c.codePointAt(0), 0) % 6);
    return node;
  }
  function sidebarGroup(c) {
    if (c.sidebar_group) return c.sidebar_group;
    if (c.kind !== 'case') return c.kind;
    if (!c.parent_id) {
      if (c.name === '사건 관리') return 'case_root';
      if (legacyCenterChannels.includes(c.name)) return 'center';
      if (c.name === '메신저 기능 확인') return 'other';
    }
    return 'case';
  }
  function caseParentChannel() { return channels.find(c => sidebarGroup(c) === 'case_root'); }
  function canManageNavigation() {
    return features.editableNavigation===true && staff?.canManageStaff===true && Boolean(window.MessengerNavigationAdmin);
  }
  function renderSidebar() {
    const tree = window.WorkspaceTree?.render({enabled:features.channelNavigation===true && Boolean(staff),
      channels,active,staff,select,create:createChannel,beginDialog,dynamic:features.editableNavigation===true,
      canManage:canManageNavigation(),manage:room=>window.MessengerNavigationAdmin?.open(room)});
    const caseParent = caseParentChannel();
    const parentButton = $('case-parent-open');
    const parentName = caseParent?.name || '사건 관리';
    parentButton.querySelector('.nav-name').textContent = parentName;
    parentButton.title = parentName;
    $('case-tree-toggle').setAttribute('aria-label',parentName+' 하위 채널');
    parentButton.disabled = !caseParent;
    parentButton.setAttribute('aria-current', String(Boolean(caseParent && active?.id === caseParent.id)));
    const parentUnread = $('case-parent-unread');
    const unread = caseParent?.unread || 0;
    parentUnread.hidden = !unread;
    parentUnread.textContent = unread > 99 ? '99+' : String(unread);
    parentUnread.setAttribute('aria-label', '읽지 않은 메시지 ' + unread + '개');
    const groups = { announcements: [], 'center-channels': [], channels: [], 'closed-channels': [], 'other-channels': [], 'archived-channels': [], direct: [] };
    for (const channel of channels) {
      if (channel.id === caseParent?.id) continue;
      const group = sidebarGroup(channel);
      if (channel.archived_at) groups['archived-channels'].push(channel);
      else if (group === 'direct') groups.direct.push(channel);
      else if (tree) continue;
      else if (group === 'announcement') groups.announcements.push(channel);
      else if (group === 'center') groups['center-channels'].push(channel);
      else if (group === 'other') groups['other-channels'].push(channel);
      else if (group === 'case') groups[channel.status === '종결' ? 'closed-channels' : 'channels'].push(channel);
    }
    const centerOrder = c => c.sidebar_order ?? (c.sidebar_group ? Number.MAX_SAFE_INTEGER : legacyCenterChannels.indexOf(c.name) + 1);
    groups['center-channels'].sort((a, b) => centerOrder(a) - centerOrder(b));
    const byName = new Intl.Collator('ko', { numeric: true }).compare;
    for (const rows of [groups.channels, groups['closed-channels']]) rows.sort((a, b) => byName(a.name, b.name));
    for (const [id, rows] of Object.entries(groups)) {
      const direct = id === 'direct';
      const items = rows.map(c => {
        const li = el('li');
        const control = button('', 'nav-item', () => select(c));
        control.title = c.name;
        if (c.id === active?.id) control.setAttribute('aria-current', 'true');
        const symbol = direct ? avatar(c.name, false, 'nav-symbol nav-avatar') : el('span', 'nav-symbol', '#');
        symbol.setAttribute('aria-hidden', 'true');
        control.append(symbol, el('span', 'nav-name', c.name));
        if (c.unread > 0) {
          control.classList.add('unread');
          const badge = el('span', 'unread-count', c.unread > 99 ? '99+' : String(c.unread));
          badge.setAttribute('aria-label', '읽지 않은 메시지 ' + c.unread + '개');
          control.append(badge);
        }
        li.append(control);
        return li;
      });
      if (direct) {
        const known = new Set(rows.filter(row => !row.is_group_dm).flatMap(c => (c.members || []).map(p => p.id)));
        for (const person of directory.filter(p => p.id !== staff.id && !known.has(p.id))) {
          const item = el('li');
          const control = button('', 'nav-item', () => startDirect(person));
          control.title = person.name;
          control.append(avatar(person.name, false, 'nav-symbol nav-avatar'), el('span', 'nav-name', person.name));
          item.append(control); items.push(item);
        }
      }
      const list = $(id);
      list.replaceChildren(...items);
      list.closest('section').hidden = !items.length && id !== 'channels' && !(direct && fullWorkspace);
    }
  }
  function applyRoster(roster) {
    if (roster.order < appliedRoster) return;
    appliedRoster = roster.order;
    const supported = Boolean(roster.staff.id) && Array.isArray(roster.directory);
    const switched = supported !== fullWorkspace;
    fullWorkspace = supported;
    const limits = roster.capabilities?.attachments;
    const nextLimits = Number.isSafeInteger(limits?.max_files) && limits.max_files > 0 &&
      Number.isSafeInteger(limits.max_total_bytes) && limits.max_total_bytes > 0 ? limits : null;
    const filesChanged = JSON.stringify(fileLimits) !== JSON.stringify(nextLimits);
    fileLimits = nextLimits;
    if (!fileLimits) fileDrafts.clear();
    const nextMessageActions = roster.capabilities?.messageActions === true;
    const actionsChanged = messageActionsEnabled !== nextMessageActions;
    messageActionsEnabled = nextMessageActions;
    conversationFilesEnabled = roster.capabilities?.conversationFiles === true;
    channelWorkEnabled = roster.capabilities?.channelWork === true;
    window.MessengerActions?.setEnabled(messageActionsEnabled);
    const changed = switched || Boolean(features.channelNavigation)!==Boolean(roster.capabilities?.channelNavigation) ||
      Boolean(features.editableNavigation)!==Boolean(roster.capabilities?.editableNavigation) ||
      Boolean(staff?.canManageStaff)!==Boolean(roster.staff.canManageStaff) ||
      JSON.stringify([channels, directory]) !== JSON.stringify([roster.channels, roster.directory || []]);
    const lostNavigationAdmin = canManageNavigation() &&
      (roster.staff.canManageStaff!==true || roster.capabilities?.editableNavigation!==true || staff?.id!==roster.staff.id);
    if (switched || lostNavigationAdmin) {
      closeDialog();
      window.MessengerSocial?.dismiss();
    }
    const visibleIds = new Set(roster.channels.map(c => c.id));
    for (const previous of channels) if (!visibleIds.has(previous.id)) discardChannelData(previous.id);
    const refreshPush = staff?.sessionMarker !== roster.staff.sessionMarker || Boolean(features.pushNotifications) !== Boolean(roster.capabilities?.pushNotifications);
    staff = roster.staff;
    features = roster.capabilities || {};
    window.MessengerSharing?.configure(features.sharing === true);
    window.MessengerSocial?.setReactionLibrary(features.reactionLibrary);
    window.PersonalWorkspace?.configure(Boolean(features.personalWorkspace),staff.sessionMarker);
    window.MessengerTeamDirectory?.configure(Boolean(features.teamDirectory),staff);
    if (refreshPush) void window.MessengerPush?.refresh();
    $('personal-open').hidden = !features.personalWorkspace;
    channels = roster.channels;
    window.MessengerDrafts?.configure(roster.capabilities?.privateDrafts ? staff.sessionMarker : null, new Set(channels.map(c => c.id)));
    directory = fullWorkspace ? roster.directory : [];
    $('staff').textContent = staff.name;
    if ($('staff-avatar')) $('staff-avatar').textContent = initial(staff.name);
    $('manage-members').hidden = !fullWorkspace || !staff.canManageStaff;
    for (const id of ['new-direct', 'inbox-threads', 'inbox-mentions', 'channel-details']) $(id).hidden = !fullWorkspace;
    $('new-channel').disabled = !fullWorkspace;
    $('new-channel').title = fullWorkspace ? '사건 채널 만들기' : '운영 서버 적용 후 채널을 만들 수 있습니다.';
    const availability = $('channel-availability');
    availability.hidden = Boolean(fullWorkspace && fileLimits);
    if (!availability.hidden) availability.textContent = (fullWorkspace ? '파일 첨부는' : '채널 만들기와 파일 첨부는') + ' 운영 서버 적용 후 사용할 수 있습니다.';
    $('inbox-threads').parentElement.hidden = !fullWorkspace;
    $('search-open').querySelector('span').textContent = fullWorkspace ? '로연 팀 메신저에서 검색' : '현재 대화와 채널 찾기';
    if (active) {
      const updated = channels.find(c => c.id === active.id);
      if (!updated) {
        closeDialog(); select(safeChannel(), { history: 'replace' });
        return;
      }
      active = updated;
      updateHeader();
      if (switched || filesChanged || actionsChanged) {
        for (const view of [timeline, discussion]) if (view?.ready) renderView(view);
      }
    }
    if (filesChanged || switched) for (const form of [channelForm, replyForm]) renderFiles(form);
    if (changed) renderSidebar();
  }
  function updateHeader() {
    window.MessengerDelivery?.refresh();
    window.MessengerActions?.setEnabled(messageActionsEnabled);
    window.ConversationTabs?.setContext(active, staff?.sessionMarker, conversationFilesEnabled, messageActionsEnabled, channelWorkEnabled, features.personalWorkspace);
    $('channel-title').textContent = active?.name || '업무 대화';
    document.title = active ? active.name + ' · 로연 팀 메신저' : workspaceTitle;
    $('thread-channel-name').textContent = active?.name || '';
    const currentName = dialog.querySelector('[data-current-channel-name]');
    if (currentName && currentName.dataset.currentChannelName === active?.id && currentName.textContent !== active.name) {
      currentName.textContent = active.name;
      dialog.querySelector('[data-confirm-channel-delete]')?.dispatchEvent(new Event('channelnamechange'));
    }
    $('channel-symbol').textContent = active?.kind === 'direct' ? initial(active.name) : '#';
    const count = active?.members?.length;
    const summary = [];
    if (active?.kind === 'case' && !fullWorkspace) summary.push('사건 채널');
    else if (active?.kind === 'case' && !active.nav_id) {
      summary.push(active.status || statuses[0]);
      if (active.next_action) summary.push('다음 업무 · ' + active.next_action);
    } else if (active?.kind === 'direct') summary.push('개인 메시지');
    else if (active?.kind === 'announcement') summary.push('공지 채널');
    if (count && active.kind !== 'direct') summary.push('멤버 ' + count + '명');
    $('channel-subtitle').textContent = summary.join('  ·  ');
    $('channel-details').disabled = !active;
    channelForm.hidden = !active || active.can_post === false;
    replyForm.hidden = !active || active.can_post === false;
    channelForm.elements.body.placeholder = active ? (active.kind === 'direct' ? active.name + '님에게 메시지 보내기' : '# ' + active.name + '에 메시지 보내기') : '메시지 쓰기';
    if (active?.can_post === false) $('channel-subtitle').textContent += '  ·  읽기 전용';
  }
  function writeUrl(mode) {
    if (!mode) return;
    const url = new URL(location.href);
    if (active) url.searchParams.set('channel', active.id); else url.searchParams.delete('channel');
    if (threadId) url.searchParams.set('thread', threadId); else url.searchParams.delete('thread');
    if (threadId && openTarget) url.searchParams.set('message', openTarget); else url.searchParams.delete('message');
    if (url.href !== location.href) history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', url);
  }
  function navigateFromUrl() {
    const params = new URLSearchParams(location.search);
    const found = channels.find(c => c.id === params.get('channel'));
    select(found || channels[0] || null, { root: found ? params.get('thread') : null, target: found ? params.get('message') : null, history: 'replace' });
  }
  function draftKey(form) { return active && (form !== replyForm || threadId) ? active.id + '/' + (form === replyForm ? threadId : '') : ''; }
  function fileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
    return Number((bytes / 1024 / 1024).toFixed(1)) + ' MB';
  }
  function updateSubmit(form) {
    const key = draftKey(form);
    form.querySelector('[type=submit]').disabled = !key || Boolean(deliveries.get(key)?.sending) ||
      (!form.elements.body.value.trim() && !(fileLimits && fileDrafts.get(key)?.length));
  }
  function updateFileStatus(form) {
    const key = draftKey(form), count = fileDrafts.get(key)?.length;
    form.querySelector('.upload-status').textContent = form.classList.contains('is-file-drop') ? '여기에 놓아 첨부' :
      count ? (deliveries.get(key)?.sending ? '파일 전송 중…' : '파일 ' + count + '개 첨부') : '';
  }
  function renderFiles(form) {
    const key = draftKey(form), files = fileDrafts.get(key) || [];
    const pending = Boolean(deliveries.get(key)?.sending);
    const picker = form.querySelector('.attach-button'), list = form.querySelector('.attachment-drafts');
    picker.disabled = !fileLimits || !key || pending || active?.can_post === false;
    window.MessengerVoice?.update(form);
    if (picker.disabled) form.classList.remove('is-file-drop');
    picker.title = fileLimits ? '파일 선택, 끌어 놓기 또는 붙여넣기 · 최대 ' + fileLimits.max_files + '개, 합계 ' + fileSize(fileLimits.max_total_bytes) : '운영 서버 적용 후 파일을 첨부할 수 있습니다.';
    updateFileStatus(form);
    list.hidden = !files.length;
    list.replaceChildren(...files.map((file, index) => {
      const item = el('li', 'draft-file');
      const label = el('span', 'file-name', file.name); label.title = file.name;
      const remove = button('×', 'file-remove', () => {
        if (draftKey(form) !== key || deliveries.get(key)?.sending) return;
        const updated = files.filter((_, position) => position !== index);
        if (updated.length) fileDrafts.set(key, updated); else fileDrafts.delete(key);
        form.querySelector('[role=alert]').textContent = '';
        renderFiles(form);
      });
      remove.disabled = pending;
      remove.setAttribute('aria-label', file.name + ' 첨부 취소');
      item.append(label, el('span', 'file-size', fileSize(file.size)), remove); return item;
    }));
    updateSubmit(form);
  }
  function chooseFiles(form) {
    const picker = form.elements.files;
    const chosen = [...picker.files];
    const intendedDraft = picker.dataset.draft, intendedSession = picker.dataset.session;
    delete picker.dataset.draft; delete picker.dataset.session;
    picker.value = '';
    if (intendedDraft === draftKey(form) && intendedSession === staff?.sessionMarker) stageFiles(form, chosen);
  }
  function stageFiles(form, chosen) {
    const key = draftKey(form);
    if (!chosen.length || !fileLimits || !staff || !key || active?.can_post === false || deliveries.get(key)?.sending) return;
    const files = [...(fileDrafts.get(key) || []), ...chosen];
    const error = form.querySelector('[role=alert]');
    if (files.length > fileLimits.max_files) error.textContent = '파일은 한 번에 ' + fileLimits.max_files + '개까지 첨부할 수 있습니다.';
    else if (files.some(f => !f.size)) error.textContent = '비어 있는 파일은 보낼 수 없습니다.';
    else if (files.some(f => {
      const name = f.name.trim().normalize('NFC');
      return !name || name === '.' || name === '..' || [...name].length > 240 ||
        /[\\/\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name);
    })) error.textContent = '파일 이름을 확인해 주세요. 이름은 240자 이내여야 합니다.';
    else if (files.reduce((sum, f) => sum + f.size, 0) > fileLimits.max_total_bytes) error.textContent = '한 메시지에 첨부하는 파일의 합계는 ' + fileSize(fileLimits.max_total_bytes) + ' 이하여야 합니다.';
    else {
      fileDrafts.set(key, files); error.textContent = ''; renderFiles(form); return true;
    }
  }
  function transferredFiles(data) {
    if (!data) return [];
    if (data.files?.length) return Array.from(data.files);
    return Array.from(data.items || []).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
  }
  function bindFileTransfer(form) {
    const editor = form.elements.body, attach = form.querySelector('.attach-button');
    let drag;
    const isFileDrag = data => data && (Array.from(data.types).includes('Files') ||
      Array.from(data.items || []).some(item => item.kind === 'file'));
    const matches = () => drag && drag.key === draftKey(form) && drag.session === staff?.sessionMarker;
    function highlight(on) {
      if (form.classList.contains('is-file-drop') === on) return;
      form.classList.toggle('is-file-drop', on);
      updateFileStatus(form);
    }
    function dragOver(event) {
      if (!isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      if (!drag) drag = {key:draftKey(form), session:staff?.sessionMarker};
      const accepted = matches() && !attach.disabled;
      event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
      highlight(accepted);
    }
    form.addEventListener('dragenter', dragOver);
    form.addEventListener('dragover', dragOver);
    form.addEventListener('dragleave', event => {
      if (form.contains(event.relatedTarget)) return;
      drag = null; highlight(false);
    });
    form.addEventListener('drop', event => {
      const data = event.dataTransfer;
      if (!isFileDrag(data)) return;
      event.preventDefault();
      const accepted = (!drag || matches()) && !attach.disabled;
      drag = null; highlight(false);
      if (!accepted) return;
      if (Array.from(data.items || []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
        form.querySelector('[role=alert]').textContent = '폴더 안에서 첨부할 파일을 선택해 주세요.'; return;
      }
      stageFiles(form, transferredFiles(data));
    });
    editor.addEventListener('paste', event => {
      if (event.defaultPrevented || attach.disabled) return;
      const data = event.clipboardData;
      const files = transferredFiles(data);
      if (!files.length) return;
      if (!Array.from(data.types).includes('text/plain')) event.preventDefault();
      const extensions = {'image/png':'png', 'image/jpeg':'jpg', 'image/gif':'gif', 'image/webp':'webp', 'image/bmp':'bmp', 'image/tiff':'tiff'};
      const usedNames = new Set([...(fileDrafts.get(draftKey(form)) || []), ...files].map(file => file.name));
      const named = files.map(file => {
        if (file.name) return file;
        const ext = extensions[file.type];
        const prefix = ext ? '붙여넣은 이미지-' : '붙여넣은 파일-';
        let number = 0, name;
        do { name = prefix + (++number) + (ext ? '.' + ext : ''); } while (usedNames.has(name));
        usedNames.add(name);
        return new File([file], name, {type:file.type, lastModified:file.lastModified});
      });
      stageFiles(form, named);
    });
  }
  function encodeFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const value = String(reader.result);
        resolve({ name: file.name, data: value.slice(value.indexOf(',') + 1) });
      };
      reader.onerror = reader.onabort = () => reject(new Error(file.name + ' 파일을 읽을 수 없습니다. 다시 선택해 주세요.'));
      reader.readAsDataURL(file);
    });
  }
  async function readFile(file, channel) {
    if (!staff || !fileLimits || active?.id !== channel) return null;
    const version = loginVersion, session = staff.sessionMarker;
    const { payload } = await request(path('file', { channel, id: file.id }), undefined, {}, true);
    if (version !== loginVersion || session !== staff?.sessionMarker || active?.id !== channel) return null;
    if (payload.size !== file.size) throw new Error('파일 크기를 확인할 수 없습니다. 다시 시도해 주세요.');
    return payload;
  }
  async function saveFile(file, channel, control) {
    if (control.disabled || !staff || !fileLimits) return;
    const version = loginVersion, session = staff.sessionMarker;
    const current = () => version === loginVersion && session === staff?.sessionMarker && active?.id === channel;
    control.disabled = true;
    control.setAttribute('aria-busy', 'true');
    try {
      const payload = await readFile(file, channel);
      if (!payload || !current()) return;
      const href = URL.createObjectURL(payload), link = el('a');
      link.href = href; link.download = file.name;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10000);
    } catch (e) { if (current() && !authError(e)) notify(e.message); }
    finally { control.disabled = false; control.removeAttribute('aria-busy'); }
  }
  function restoreDraft(form) {
    const key = draftKey(form);
    form.classList.remove('is-file-drop');
    form.querySelector('.draft-sync-note')?.remove();
    form.elements.body.value = drafts.get(key) || '';
    form.querySelector('[role=alert]').textContent = '';
    renderFiles(form);
    window.MessengerDrafts?.restore(key, drafts.get(key));
  }
  function setNav(open) {
    $('workspace').dataset.nav = open ? 'open' : 'closed';
    $('nav-open').setAttribute('aria-expanded', String(open));
    if (open) $('nav-close').focus();
  }
  function select(c, options = {}) {
    window.MessengerVoice?.cancel();
    navigationTicket++;
    window.ConversationTabs?.messages();
    window.MessengerSocial?.dismiss();
    closeDialog(); setNav(false);
    active = c; threadId = options.root || null;
    timeline = c ? makeView(c.id, null) : null;
    discussion = c && threadId ? makeView(c.id, threadId) : null;
    openTarget = options.target || null;
    $('thread').hidden = !discussion;
    if (timeline) {
      timeline.fromSearch = Boolean(openTarget);
      timeline.unreadStart = c.first_unread_id || null;
    }
    renderSidebar(); updateHeader();
    restoreDraft(channelForm); restoreDraft(replyForm);
    $('messages').replaceChildren(el('p', 'list-notice', c ? '대화를 불러오는 중…' : '아직 참여 중인 채널이 없습니다.'));
    $('replies').replaceChildren();
    writeUrl(options.history === undefined ? 'push' : options.history);
    if (timeline) void loadPage(timeline);
    if (discussion) void loadPage(discussion);
  }
  function openThread(id, target = null) {
    if (!active) return;
    window.MessengerVoice?.cancel();
    navigationTicket++;
    window.MessengerSocial?.dismiss();
    threadId = id; openTarget = target;
    discussion = makeView(active.id, id);
    $('replies').replaceChildren(el('p', 'list-notice', '스레드를 불러오는 중…'));
    $('thread').hidden = false;
    restoreDraft(replyForm);
    window.MessengerDelivery?.refresh();
    writeUrl('push'); void loadPage(discussion);
  }
  function closeThread() {
    window.MessengerVoice?.cancel();
    window.MessengerSocial?.dismiss();
    threadId = discussion = openTarget = null;
    $('thread').hidden = true; $('replies').replaceChildren(); restoreDraft(replyForm);
    window.MessengerDelivery?.refresh();
    if (timeline) timeline.fromSearch = false;
    writeUrl('push'); $('messages').focus({ preventScroll: true }); void markRead();
  }
  function makeView(channel, root) {
    return { channel, root, parent: null, rows: [], cursor: null, ready: false, loading: false, replay: false, failed: false };
  }
  function isCurrent(view) { return view === timeline || view === discussion; }
  function linkText(node, text) {
    const regex = /https?:\/\/[^\s<>"']+/giu;
    let offset = 0;
    for (const match of text.matchAll(regex)) {
      let value = match[0].replace(/[.,;!?。，]+$/u, '');
      while (value.endsWith(')') && (value.match(/\)/g) || []).length > (value.match(/\(/g) || []).length) value = value.slice(0, -1);
      let url;
      try { url = new URL(value); } catch { continue; }
      if (!url.hostname || url.username || url.password) continue;
      node.append(text.slice(offset, match.index));
      const a = el('a', '', value);
      a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      node.append(a); offset = match.index + value.length;
    }
    node.append(text.slice(offset));
  }
  function messageNode(row, root = false, showReply = false) {
    const name = row.author_name || '팀원';
    const article = el('article', root ? 'message thread-root' : 'message');
    article.dataset.messageId = row.id;
    article.tabIndex = 0;
    const content = el('div', 'message-content');
    const meta = el('div', 'message-meta');
    const date = new Date(row.created_at);
    const stamp = el('time', '', timeFormat.format(date));
    stamp.dateTime = row.created_at; stamp.title = dayFormat.format(date) + ' ' + timeFormat.format(date);
    meta.append(el('strong', '', name), stamp);
    const body = el('div', 'message-body');
    if (row.deleted_at) body.textContent = '삭제한 메시지입니다.';
    else {
      const appendText = (parent, text) => {
        if (text.includes('@') && window.MessengerSocial) {
          const run = el('span');
          linkText(run, text); window.MessengerSocial.highlight(run, active?.members || []); parent.append(run);
        } else linkText(parent, text);
      };
      if (window.MessengerFormatting) window.MessengerFormatting.render(body, row.body || '', appendText);
      else appendText(body, row.body || '');
    }
    content.append(meta, body);
    if (row.forwarded && !row.deleted_at) window.MessengerSharing?.preview(content,row);
    const channel = active.id, session = staff.sessionMarker, version = loginVersion;
    if (!row.deleted_at && fileLimits && row.attachments?.length) {
      const list = el('ul', 'message-files'); list.setAttribute('aria-label', '첨부 파일');
      for (const file of row.attachments) {
        const item = el('li');
        const download = button('', 'file-download', () => saveFile(file, channel, download));
        download.setAttribute('aria-label', file.name + ' 다운로드');
        download.append(el('span', 'file-name', file.name), el('span', 'file-size', fileSize(file.size)), el('span', 'download-label', '다운로드'));
        item.append(download);
        window.MessengerVoice?.addPlayer(item, file, () => readFile(file, channel));
        list.append(item);
      }
      content.append(list);
    }
    window.MessengerActions?.attach(meta, row, active);
    if (!row.deleted_at && fullWorkspace && window.MessengerSocial && active.can_post !== false) {
      const reactions = window.MessengerSocial.reactions(row, { onChange: async (emoji, enabled) => {
        try {
          const result = await api(path('reaction', { channel }), { messageId: row.id, emoji, active: enabled });
          if (loginVersion !== version || staff?.sessionMarker !== session) return [];
          if (active?.id === channel) {
            for (const view of [timeline, discussion].filter(Boolean)) {
              const item = view.rows.find(m => m.id === row.id);
              if (item) item.reactions = result.reactions;
              if (view.parent?.id === row.id) view.parent.reactions = result.reactions;
              if (item || view.parent?.id === row.id) renderView(view);
            }
          }
          return result.reactions;
        } catch (e) {
          if (version === loginVersion && staff?.sessionMarker === session && !authError(e)) notify(e.message);
          throw e;
        }
      } });
      content.append(reactions);
    } else if (!row.deleted_at && row.reactions?.length) {
      content.append(el('div', 'reaction-summary', row.reactions.map(r => r.emoji + ' ' + r.count).join('  ')));
    }
    if (showReply) {
      const reply = button(row.replies ? '답글 ' + row.replies + '개' : '답글 쓰기', 'reply-link', () => openThread(row.id));
      reply.classList.add(row.replies ? 'has-replies' : 'is-empty');
      content.append(reply);
    }
    article.append(avatar(name, row.display_author === 'relo'), content);
    return article;
  }
  function renderView(view, mode = '') {
    const holder = view.root ? $('replies') : $('messages');
    const atBottom = holder.scrollHeight - holder.clientHeight - holder.scrollTop < 80;
    const top = holder.scrollTop, height = holder.scrollHeight;
    const focused = document.activeElement;
    const focusRow = holder.contains(focused) ? focused.closest('[data-message-id]')?.dataset.messageId : null;
    const editingId = window.MessengerActions?.editingId?.(holder);
    const editing = editingId && Array.from(holder.querySelectorAll('article')).find(article => article.dataset.messageId === editingId);
    function renderMessage(row, root, reply) {
      if (editing && row.id === editingId && row.is_own && !row.deleted_at && messageActionsEnabled && active.can_post !== false) return editing;
      return messageNode(row, root, reply);
    }
    const children = [];
    if (view.parent) children.push(renderMessage(view.parent, true, false), el('div', 'thread-divider', '답글'));
    if (view.cursor) children.push(button('이전 ' + (view.root ? '답글' : '메시지') + ' 보기', 'history-button', () => loadPage(view, true)));
    let lastDay = null;
    for (const row of view.rows) {
      const day = dayFormat.format(new Date(row.created_at));
      if (lastDay !== day) { children.push(el('div', 'day-divider', day)); lastDay = day; }
      if (!view.root && view.unreadStart === row.id) children.push(el('div', 'unread-divider', '새 메시지'));
      children.push(renderMessage(row, false, !view.root));
    }
    if (!view.rows.length) children.push(el('p', 'list-notice', view.root ? '첫 답글을 남겨 주세요.' : '첫 메시지를 남겨 주세요.'));
    const editIndex = editing ? children.indexOf(editing) : -1;
    if (editIndex >= 0) {
      // Keep the composing textarea connected so polling cannot interrupt a Korean IME session or selection.
      while (editing.previousSibling) editing.previousSibling.remove();
      while (editing.nextSibling) editing.nextSibling.remove();
      editing.before(...children.slice(0, editIndex));
      editing.after(...children.slice(editIndex + 1));
    } else holder.replaceChildren(...children);
    if (mode === 'older') holder.scrollTop = top + holder.scrollHeight - height;
    else if (mode === 'first' || (atBottom && editIndex < 0)) holder.scrollTop = holder.scrollHeight;
    else holder.scrollTop = top;
    if (focusRow && !focused.isConnected) {
      const found = [...holder.querySelectorAll('article')].find(node => node.dataset.messageId === focusRow);
      found?.focus({ preventScroll: true });
    }
    if (view.root && openTarget) {
      const match = [...holder.querySelectorAll('article')].find(n => n.dataset.messageId === openTarget);
      if (match) {
        match.scrollIntoView({ block: 'nearest' }); match.classList.add('search-target'); openTarget = null;
      } else if (!view.cursor) openTarget = null;
    }
  }
  function refreshView(holderId) {
    const view = holderId === 'messages' ? timeline : holderId === 'replies' ? discussion : null;
    if (view?.ready) renderView(view);
  }
  function messageChanged(id, revision, patch) {
    const update = patch.deleted_at ? {
      deleted_at: patch.deleted_at, body: '', attachment_only: false,
      attachments: [], reactions: [], pinned: false, saved: false
    } : { body: patch.body, attachment_only: patch.attachment_only, edited_at: patch.edited_at || new Date().toISOString() };
    update.revision = patch.revision ?? revision + 1;
    for (const view of [timeline, discussion]) {
      if (!view) continue;
      const row = view.parent?.id === id ? view.parent : view.rows.find(item => item.id === id);
      if (row?.revision !== revision) continue;
      Object.assign(row, update);
      view.changeVersion = (view.changeVersion || 0) + 1;
      renderView(view);
    }
  }
  function loadPage(view, older = false) {
    if (!view || !isCurrent(view) || (older && !view.cursor)) return;
    if (view.loading) { if (!older) view.replay = true; return view.loading; }
    view.loading = fetchPage(view, older);
    return view.loading;
  }
  async function fetchPage(view, older) {
    const changeVersion = view.changeVersion;
    const holder = view.root ? $('replies') : $('messages');
    const historyButton = older ? holder.querySelector('.history-button') : null;
    if (historyButton) historyButton.disabled = true;
    try {
      const data = await api(path('messages', { channel: view.channel, parent: view.root, before: older ? view.cursor : null }));
      if (!isCurrent(view)) return;
      if (view.changeVersion !== changeVersion) { view.replay = true; return; }
      const first = !view.ready;
      const incomingIds = new Set(data.messages.map(m => m.id));
      const overlap = view.rows.findIndex(m => incomingIds.has(m.id));
      let rows = data.messages;
      let cursor = data.nextCursor || null;
      if (older) {
        const existingIds = new Set(view.rows.map(m => m.id));
        rows = [...data.messages.filter(m => !existingIds.has(m.id)), ...view.rows];
      } else if (cursor && overlap >= 0) {
        rows = [...view.rows.slice(0, overlap), ...data.messages];
        cursor = view.cursor;
      }
      const changed = first || view.failed || view.cursor !== cursor || JSON.stringify([view.parent, view.rows]) !== JSON.stringify([data.root || null, rows]);
      view.cursor = cursor; view.parent = data.root || null; view.rows = rows; view.ready = true; view.failed = false;
      if (changed) renderView(view, older ? 'older' : first ? 'first' : '');
      if (!view.root) void markRead();
      else if (features.personalWorkspace && changed && !document.hidden) {
        const latest = rows.at(-1)?.created_at || view.parent?.created_at;
        if (latest) void window.PersonalWorkspace?.markRead(view.channel,view.root,latest);
      }
      if (view.root && openTarget && view.cursor && (first || older)) {
        // Search can point to a reply outside the first page of its thread.
        setTimeout(() => { if (openTarget && isCurrent(view)) void loadPage(view, true); }, 0);
      }
    } catch (e) {
      if (!isCurrent(view) || authError(e)) return;
      if (e.status === 403 || e.status === 404) {
        if (view.root) { closeThread(); notify('이 스레드에 접근할 수 없습니다.'); }
        else { select(null, { history: 'replace' }); notify('이 대화에 접근할 수 없습니다.'); void sync(); }
      } else {
        if (!view.ready) holder.replaceChildren(el('p', 'list-notice', e.message), button('다시 시도', 'history-button', () => loadPage(view)));
        if (older) notify(e.message);
        view.failed = true; setConnection(false);
      }
    } finally {
      if (historyButton) historyButton.disabled = false;
      view.loading = false;
      if (view.replay && isCurrent(view)) { view.replay = false; void loadPage(view); }
    }
  }

  async function markRead() {
    const view = timeline;
    if (!fullWorkspace || !staff || !view?.ready || view.fromSearch || document.hidden || !document.hasFocus() || dialog.open) return;
    if (matchMedia('(max-width: 760px)').matches && (discussion || $('workspace').dataset.nav === 'open')) return;
    const holder = $('messages');
    if (!holder.clientHeight || holder.scrollHeight - holder.scrollTop - holder.clientHeight > 24) return;
    const last = view.rows.at(-1);
    if (!last || readMessages.get(view.channel) === last.id) return;
    const version = loginVersion;
    readMessages.set(view.channel, last.id);
    try { await api(path('read', { channel: view.channel }), { messageId: last.id }); }
    catch (error) {
      if (version !== loginVersion) return;
      if (readMessages.get(view.channel) === last.id) readMessages.delete(view.channel);
      authError(error);
    }
  }

  function setConnection(connected) {
    const status = $('connection');
    if (!status) return;
    status.textContent = connected ? '' : '연결을 다시 시도하고 있습니다.';
    status.dataset.state = connected ? 'online' : 'offline';
  }
  async function sync() {
    if (!staff || polling || document.hidden) return;
    polling = true;
    const version = loginVersion;
    try {
      const roster = await api('channels');
      if (!staff || version !== loginVersion) return;
      if (roster.staff.sessionMarker !== staff.sessionMarker) {
        closeDialog(); drafts.clear(); fileDrafts.clear(); deliveries.clear(); readMessages.clear(); active = threadId = timeline = discussion = null;
        applyRoster(roster); navigateFromUrl(); return;
      }
      applyRoster(roster); setConnection(true);
      if (!active && channels.length) select(channels[0], { history: 'replace' });
      else await Promise.all([loadPage(timeline), loadPage(discussion), window.ConversationTabs?.refresh()]);
    } catch (e) {
      if (version !== loginVersion || !staff || authError(e)) return;
      if (e.status === 403) { void showLogin('이 계정의 메신저 접근 권한을 확인해 주세요.'); return; }
      setConnection(false);
    } finally { polling = false; }
  }

  function beginDialog(title) {
    window.MessengerVoice?.cancel();
    navigationTicket++;
    closeDialog();
    const version = dialogVersion;
    const heading = el('div', 'dialog-heading');
    const label = el('h2', 'dialog-title', title);
    label.id = 'workspace-dialog-title';
    const close = button('×', 'dialog-close', closeDialog);
    close.setAttribute('aria-label', '닫기');
    heading.append(label, close);
    const body = el('div', 'dialog-body');
    dialog.setAttribute('aria-labelledby', label.id);
    dialog.append(heading, body);
    dialog.showModal();
    return { body, version, current: () => dialog.open && dialogVersion === version };
  }
  function field(label, control) {
    const group = el('label', 'field');
    group.append(el('span', 'field-label', label), control);
    return group;
  }
  function input(type, max, required = false) {
    const node = el('input'); node.type = type; node.required = required;
    if (max) node.maxLength = max;
    return node;
  }
  function modalForm(modal, submitLabel, onSubmit) {
    const form = el('form', 'dialog-form'), content = el('div', 'dialog-fields');
    const errorBox = el('p', 'dialog-error');
    errorBox.setAttribute('role', 'alert');
    const actions = el('div', 'dialog-actions'), submit = el('button', 'primary', submitLabel);
    submit.type = 'submit'; actions.append(button('취소', 'secondary', closeDialog), submit);
    form.append(content, errorBox, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      errorBox.textContent = ''; submit.disabled = true;
      try { await onSubmit(); }
      catch (e) { if (modal.current() && !authError(e)) errorBox.textContent = e.message; }
      finally { submit.disabled = false; }
    });
    modal.body.append(form); return content;
  }
  function peopleList(members) {
    const box = el('ul', 'member-list');
    for (const person of members) {
      const item = el('li', 'member-item');
      item.append(avatar(person.name), el('span', '', person.name + (person.id === staff.id ? ' (나)' : '')));
      box.append(item);
    }
    return box;
  }
  async function enterCreated(id, modal) {
    const roster = await api('channels');
    if (!modal.current()) return;
    applyRoster(roster);
    const channel = channels.find(c => c.id === id);
    if (!channel) throw new Error('새 대화를 불러올 수 없습니다.');
    select(channel);
    channelForm.elements.body.focus();
  }
  async function startDirect(person) {
    if (!staff || !fullWorkspace) return;
    const existing = channels.find(c => c.kind === 'direct' && !c.is_group_dm && c.members?.some(member => member.id === person.id));
    if (existing) { select(existing); return; }
    const ticket = ++navigationTicket, version = loginVersion;
    const current = () => staff && loginVersion === version && ticket === navigationTicket;
    try {
      const { id } = await api('channels', { kind: 'direct', members: [person.id] });
      if (current()) await enterCreated(id, { current });
    } catch (error) { if (current() && !authError(error)) notify(error.message); }
  }
  function createChannel(initialPhase) {
    if (!fullWorkspace) return;
    const modal = beginDialog('사건 채널 만들기');
    const name = input('text', 100, true); name.placeholder = '사건명'; name.autocomplete = 'off';
    const phase = features.channelNavigation ? window.WorkspaceTree?.phaseSelect(initialPhase) : null;
    const automaticMembers = new Set(features.defaultChannelMembers || []);
    const chosen = new Set([staff.id, ...automaticMembers]);
    const content = modalForm(modal, '채널 만들기', async () => {
      if (!name.value.trim()) throw new Error('사건명을 입력해 주세요.');
      const result = await api('channels', { kind: 'case', name: name.value.trim(), members: [...chosen],
        ...(phase ? {casePhase:phase.value} : {}) });
      await enterCreated(result.id, modal);
    });
    content.append(field('채널 이름', name));
    if (phase) content.append(field('사건 목록',phase));
    const members = el('fieldset', 'member-choices');
    members.append(el('legend', 'field-label', '참여할 팀원'));
    if (automaticMembers.size) members.append(el('p', 'field-note', '승인된 팀원은 새 채널에 자동으로 참여합니다.'));
    for (const person of directory) {
      const label = el('label', 'member-choice');
      const check = input('checkbox'); check.checked = check.disabled = chosen.has(person.id);
      check.addEventListener('change', () => { if (check.checked) chosen.add(person.id); else chosen.delete(person.id); });
      label.append(check, el('span', '', person.name + (person.id === staff.id ? ' (나)' : ''))); members.append(label);
    }
    content.append(members); name.focus();
  }
  function createDirect() {
    if (!fullWorkspace) return;
    if (features.sharing && window.MessengerSharing) return window.MessengerSharing.groupDialog(directory.filter(p => p.id !== staff.id && p.id !== '626f7400-0000-4000-8000-000000000001'));
    const modal = beginDialog('새 개인 메시지');
    const filter = input('search', 100);
    filter.placeholder = '이름으로 찾기';
    const choices = el('div', 'picker-list');
    const errorBox = el('p', 'dialog-error'); errorBox.setAttribute('role', 'alert');
    const people = directory.filter(p => p.id !== staff.id);
    let opening = false;
    function draw() {
      const matches = people.filter(p => p.name.toLocaleLowerCase().includes(filter.value.trim().toLocaleLowerCase()));
      choices.replaceChildren(...matches.map(person => {
        const choice = button('', 'picker-item', async () => {
          if (opening) return;
          opening = true;
          errorBox.textContent = '';
          try {
            const result = await api('channels', { kind: 'direct', members: [person.id] });
            await enterCreated(result.id, modal);
          } catch (e) { if (modal.current() && !authError(e)) errorBox.textContent = e.message; }
          finally { opening = false; }
        });
        choice.append(avatar(person.name), el('span', '', person.name)); return choice;
      }));
      if (!matches.length) choices.append(el('p', 'list-notice', people.length ? '일치하는 팀원이 없습니다.' : '개인 메시지를 보낼 다른 승인 팀원이 없습니다.'));
    }
    modal.body.append(field('받는 사람', filter), choices, errorBox);
    filter.addEventListener('input', draw); draw(); filter.focus();
  }
  function safeChannel() {
    return channels.find(c => c.kind === 'announcement') || channels[0] || null;
  }
  function discardChannelData(id) {
    for (const store of [drafts,fileDrafts,deliveries]) {
      for (const key of store.keys()) if (key.startsWith(id+'/')) store.delete(key);
    }
    readMessages.delete(id);
    window.MessengerDrafts?.forgetChannel?.(id);
    window.ChannelWork?.forgetChannel?.(id);
  }
  function applyChannelName(id, name) {
    const row = channels.find(c => c.id === id);
    if (!row || typeof name !== 'string') return;
    // A roster request issued before the server confirmed this edit may still be in flight.
    appliedRoster = ++rosterRequest;
    row.name = name;
    if (active?.id === id) { active = row; updateHeader(); }
    renderSidebar();
  }
  function removeChannel(id) {
    appliedRoster = ++rosterRequest;
    channels = channels.filter(c => c.id !== id);
    discardChannelData(id);
    if (active?.id === id) select(safeChannel(), {history:'replace'});
    else renderSidebar();
  }
  function channelNameControls(modal, channel, properties) {
    const id = channel.id, session = staff.sessionMarker;
    const live = () => channels.find(c => c.id === id);
    const section = el('section','channel-name-section');
    const row = el('div','channel-name-row');
    const copy = el('div','channel-name-copy');
    const name = el('strong','channel-display-name',channel.name);
    name.dataset.currentChannelName = id;
    copy.append(el('span','field-label','채널 이름'),name); row.append(copy);
    const rename = button('이름 변경','secondary',() => start(false));
    rename.hidden = channel.can_rename !== true;
    row.append(rename); section.append(row);
    const dangerZone = el('div','channel-danger-zone');
    const remove = button('채널 삭제','channel-remove',() => start(true));
    if (channel.can_delete === true && channel.kind !== 'announcement' && sidebarGroup(channel) !== 'case_root') {
      dangerZone.append(remove); properties.append(dangerZone);
    }
    function start(deleting) {
      const original = live();
      if (!modal.current() || !original || !(deleting ? original.can_delete : original.can_rename)) return;
      let expected = original.name, pending = false, composing = false, composingEnter = false;
      const form = el('form','dialog-form channel-name-form');
      const entry = input('text');
      entry.autocomplete = 'off'; entry.spellcheck = false;
      entry.value = deleting ? '' : expected;
      const prompt = field(deleting ? '현재 채널 이름을 그대로 입력하세요' : '새 채널 이름',entry);
      const warn = el('p',deleting ? 'channel-deletion-warning' : 'rail-note',
        deleting ? '이 채널의 메시지, 스레드 답글, 첨부파일, 임시 보관함 초안, 캔버스와 업무 목록이 모든 참여자에게서 영구 삭제됩니다. 삭제 후에는 복구할 수 없습니다.' : '1~100자로 입력하세요.');
      const error = el('p','dialog-error'); error.setAttribute('role','alert');
      const actions = el('div','dialog-actions');
      const cancel = button('취소','secondary',finish);
      const submit = el('button',deleting ? 'message-delete-confirm' : 'primary',deleting ? '채널 영구 삭제' : '저장');
      // A confirmation-name field must not delete the room through an implicit Enter submit.
      submit.type = deleting ? 'button' : 'submit';
      function validateDelete() { if (deleting) submit.disabled = pending || entry.value !== expected; }
      function refreshDeleteName() {
        const latest = live()?.name;
        if (!deleting || !latest || latest === expected) return false;
        expected = latest; entry.value = ''; validateDelete();
        error.textContent = '채널 이름이 변경되었습니다. 위에 표시된 최신 이름을 다시 입력해 주세요.';
        return true;
      }
      if (deleting) {
        form.dataset.confirmChannelDelete = '';
        form.addEventListener('channelnamechange',refreshDeleteName);
      }
      function finish() {
        if (pending) return;
        form.remove(); properties.hidden = false;
        rename.hidden = live()?.can_rename !== true;
        (deleting && remove.isConnected ? remove : rename).focus();
      }
      async function send() {
        if (pending || composing || composingEnter || !modal.current()) return;
        const proposed = entry.value.trim();
        if (deleting) { if (refreshDeleteName() || entry.value !== expected) return; }
        else if (!proposed || [...proposed].length > 100 || /[\u0000-\u001f\u007f-\u009f]/u.test(proposed)) {
          error.textContent = '채널 이름은 줄바꿈이나 제어 문자 없이 1~100자로 입력해 주세요.'; entry.focus(); return;
        } else if (proposed === expected) { finish(); return; }
        pending = cancel.disabled = submit.disabled = entry.readOnly = true; error.textContent = '';
        try {
          const payload = deleting ? {action:'delete',expectedName:expected} : {action:'rename',name:proposed,expectedName:expected};
          const result = await api(path('channel-info',{channel:id}),payload);
          if (staff?.sessionMarker !== session) return;
          if (result.id !== id || typeof result.name !== 'string') throw new Error('채널 변경 결과를 확인하지 못했습니다.');
          if (deleting && result.deleted === true && !result.conflict) {
            removeChannel(id); notify('채널을 삭제했습니다.'); void sync(); return;
          }
          applyChannelName(id,result.name); expected = result.name;
          if (!modal.current()) return;
          if (result.conflict) {
            error.textContent = deleting ? '채널 이름이 변경되었습니다. 위에 표시된 최신 이름을 다시 입력해 주세요.' :
              '다른 팀원이 이름을 변경했습니다. 최신 채널 이름을 확인하고 입력한 이름을 저장해 주세요.';
            if (!deleting) submit.textContent = '입력한 이름으로 저장';
            entry.focus(); return;
          }
          if (deleting) throw new Error('채널 삭제 결과를 확인하지 못했습니다.');
          pending = false; finish(); notify('채널 이름을 변경했습니다.'); void sync();
        } catch (err) {
          if (staff?.sessionMarker !== session || authError(err)) return;
          if (modal.current()) { error.textContent = err.message; entry.focus(); }
          if (err.status === 403 || err.status === 404) void sync();
        } finally {
          pending = false; entry.readOnly = cancel.disabled = submit.disabled = false; validateDelete();
        }
      }
      entry.addEventListener('input',validateDelete);
      entry.addEventListener('compositionstart',()=>{composing=true;});
      entry.addEventListener('compositionend',()=>{composing=false;});
      form.addEventListener('keydown',event=>{
        if (event.isComposing || composing || event.keyCode === 229) {
          if (event.key === 'Enter') { composingEnter=true; setTimeout(()=>{composingEnter=false;},0); }
          if (event.key === 'Escape') event.stopPropagation();
          return;
        }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
        if (deleting && event.key === 'Enter' && event.target === entry) event.preventDefault();
      });
      form.addEventListener('submit',event=>{event.preventDefault(); if (!deleting) void send();});
      if (deleting) submit.addEventListener('click',()=>void send());
      actions.append(cancel,submit); form.append(warn,prompt,error,actions);
      properties.hidden = rename.hidden = true; section.append(form);
      validateDelete(); entry.focus(); if (!deleting) entry.select();
    }
    return section;
  }
  function details() {
    if (!active || !fullWorkspace) return;
    const channel = active;
    const modal = beginDialog(channel.kind === 'direct' ? channel.name : '채널 정보');
    const properties = el('div','channel-properties');
    if (channel.kind !== 'direct') modal.body.append(channelNameControls(modal,channel,properties));
    modal.body.append(properties);
    if(canManageNavigation() && channel.nav_visible===true && channel.nav_id && !channel.archived_at) {
      properties.append(button('채널 위치·이름 관리','secondary',()=>window.MessengerNavigationAdmin.open(channel)));
    }
    if (features.channelLifecycle && window.MessengerLifecycle) {
      void window.MessengerLifecycle.mount(properties,{
        channel,staffId:staff.id,isCurrent:modal.current,
        request:data => api(path('channel-lifecycle',{channel:channel.id}),data),
        onChanged:async () => {
          const roster = await api('channels');
          if (!modal.current()) return;
          applyRoster(roster);
          if (modal.current()) closeDialog();
        }
      });
    }
    if (features.delivery && window.MessengerDelivery) properties.append(button('채널 알림 설정','secondary',() => window.MessengerDelivery.preferences()));
    if (features.personalWorkspace) properties.append(button('즐겨찾기·개인 섹션','secondary',() => window.PersonalWorkspace.room(channel)));
    if (features.governance && staff.canManageStaff && channel.kind !== 'direct') {
      properties.append(button('사건 기록 관리','secondary',() => window.MessengerGovernance.open({api,path,beginDialog,notify,getChannel:() => active,authError})));
    }
    if (features.workflows && window.MessengerWorkflows) {
      properties.append(button('워크플로', 'secondary', () => window.MessengerWorkflows.open({
        api,path,beginDialog,notify,getChannel:() => active,authError
      })));
    }
    if (features.channelNavigation && channel.case_phase && window.WorkspaceTree) {
      properties.append(window.WorkspaceTree.phaseForm(channel,{
        current:modal.current,authError,notify,
        change:(phase,expectedPhase) => api(path('channel-info',{channel:channel.id}),{action:'phase',phase,expectedPhase}),
        reload:async()=>{
          const roster=await api('channels');
          if(!modal.current())return null;
          applyRoster(roster);
          const latest=channels.find(c=>c.id===channel.id);
          const status=properties.querySelector('[name="caseStatus"]');
          if(latest && status) {
            if(status.value===status.dataset.original)status.value=latest.status||statuses[0];
            status.dataset.original=latest.status||statuses[0];
          }
          return latest;
        }
      }));
    }
    if (channel.kind === 'case') {
      const addedMembers = new Set();
      const next = el('textarea'); next.maxLength = 500; next.rows = 3; next.value = channel.next_action || '';
      const status = el('select');
      for (const s of statuses) status.append(new Option(s, s));
      status.value = channel.status || statuses[0];
      status.name='caseStatus';status.dataset.original=status.value;
      const editable = channel.can_post !== false;
      const structural = features.channelNavigation && Boolean(channel.nav_id);
      const current = new Set((channel.members || []).map(p => p.id));
      const available = directory.filter(person => !current.has(person.id));
      const invite = editable && channel.can_add_members && available.length;
      let content = properties;
      if (editable && (!structural || invite)) {
        content = modalForm({...modal,body:properties}, '저장', async () => {
          const changes = { status: status.value, next_action: next.value.trim() };
          if (addedMembers.size) changes.add_members = [...addedMembers];
          if (structural && !addedMembers.size) throw new Error('추가할 참여자를 선택해 주세요.');
          await api(path('channel-info', { channel: channel.id }), changes);
          const roster = await api('channels');
          if (!modal.current()) return;
          applyRoster(roster);
          const updated = channels.find(c => c.id === channel.id);
          if ([...addedMembers].some(id => !updated?.members?.some(m => m.id === id))) throw new Error('참여자 추가를 완료하지 못했습니다.');
          closeDialog(); notify('채널 정보를 저장했습니다.');
        });
      }
      next.readOnly = status.disabled = !editable;
      if (!structural) content.append(field('진행 상태', status), field('후속 업무', next));
      content.append(el('h3', 'field-label', '참여자'), peopleList(channel.members || []));
      if (invite) {
        const extra = el('fieldset', 'member-choices');
        extra.append(el('legend', 'field-label', '참여자 추가'));
        for (const person of available) {
          const label = el('label', 'member-choice');
          const check = input('checkbox');
          check.addEventListener('change', () => { if (check.checked) addedMembers.add(person.id); else addedMembers.delete(person.id); });
          label.append(check, el('span', '', person.name)); extra.append(label);
        }
        content.append(extra);
      }
      if (editable && !structural) status.focus();
    } else properties.append(el('h3', 'field-label', '참여자'), peopleList(channel.members || []));
    const danger = properties.querySelector('.channel-danger-zone');
    if (danger) properties.append(danger);
  }
  function manageStaff() {
    if (!fullWorkspace || !staff?.canManageStaff) return;
    const modal = beginDialog('팀원 관리');
    modal.body.append(el('h3', 'field-label', '승인된 팀원'), peopleList(directory));
    const name = input('text', 80, true), email = input('email', 254, true), subject = input('text', 255);
    name.autocomplete = email.autocomplete = subject.autocomplete = 'off';
    subject.pattern = '[0-9]+';
    const content = modalForm(modal, '접속 승인', async () => {
      if (!name.value.trim()) throw new Error('표시 이름을 입력해 주세요.');
      const data = { email: email.value.trim(), name: name.value.trim() };
      if (subject.value.trim()) data.google_subject = subject.value.trim();
      await api('staff', data);
      const roster = await api('channels');
      if (!modal.current()) return;
      applyRoster(roster); closeDialog(); notify('팀원의 메신저 접속을 승인했습니다.');
    });
    content.append(el('h3', 'field-label', '팀원 추가'), field('표시 이름', name), field('Google 계정 이메일', email));
    const advanced = el('details', 'advanced');
    advanced.append(el('summary', '', 'Google 계정 식별자 지정'), field('Google 계정 식별자 (숫자)', subject),
      el('p', 'field-note', 'Gmail 또는 Google Workspace에서 관리하지 않는 이메일은 검증된 Google 계정 식별자가 필요합니다.'));
    content.append(advanced); name.focus();
  }
  function resultButton(message, inboxThreads = false) {
    const channel = channels.find(c => c.id === message.channel_id);
    const result = button('', 'picker-item search-result', () => {
      if (channel) select(channel, { root: message.root_id || message.parent_id || message.id, target: message.id });
    });
    const channelLabel = (channel?.kind === 'direct' ? '' : '# ') + (channel?.name || message.channel_name || '');
    const posted = new Date(message.last_activity_at || message.created_at);
    result.append(el('strong', 'result-meta', channelLabel + ' · ' + (message.author_name || '팀원')),
      el('span', 'result-body', message.deleted_at ? '삭제한 메시지입니다.' : message.body || message.attachments?.map(file => file.name).join(', ') || '첨부 파일'),
      el('span', 'result-meta', dayFormat.format(posted) + (inboxThreads ? ' · 답글 ' + message.replies + '개' : '')));
    return result;
  }
  async function inbox(view) {
    if (!fullWorkspace) return;
    const threads = view === 'threads';
    const modal = beginDialog(threads ? '스레드' : '내 멘션');
    const status = el('p', 'search-status', '불러오는 중…');
    status.setAttribute('role', 'status');
    const list = el('div', 'picker-list');
    modal.body.append(status, list);
    try {
      const data = await api(path('inbox', { view }));
      if (!modal.current()) return;
      status.textContent = threads ? '내가 작성하거나 답글을 남긴 스레드' : '팀원이 나를 언급한 메시지';
      if (data.messages.length) list.append(...data.messages.map(m => resultButton(m, threads)));
      else list.append(el('p', 'list-notice', threads ? '아직 참여한 스레드가 없습니다.' : '아직 받은 멘션이 없습니다.'));
    } catch (e) { if (modal.current() && !authError(e)) status.textContent = e.message; }
  }
  function searchDialog() {
    if (fullWorkspace && features.advancedSearch && window.MessengerAdvancedSearch) {
      return window.MessengerAdvancedSearch.open({api,path,beginDialog,resultButton,channels,select,authError});
    }
    const modal = beginDialog(fullWorkspace ? '업무공간 검색' : '현재 대화와 채널 찾기');
    const query = input('search', 200);
    query.placeholder = fullWorkspace ? '메시지 또는 채널 이름 검색' : '불러온 메시지 또는 채널 이름 검색';
    const channelsBox = el('div', 'picker-list'), hits = el('div', 'picker-list');
    const status = el('p', 'search-status'); status.setAttribute('role', 'status');
    modal.body.append(field('검색어', query));
    if (fullWorkspace) {
      const help = el('details', 'advanced');
      help.append(el('summary', '', '검색 필터 사용법'),
        el('p', 'field-note', '채널은 in:"채널 이름", 작성자는 from:이름으로 지정하세요. 이름에 공백이 있으면 따옴표로 묶습니다.'),
        el('p', 'field-note', '파일 첨부는 has:file, 링크는 has:link로 찾습니다. 검색어나 다른 필터와 함께 쓸 수 있습니다.'),
        el('p', 'field-note', '서울 기준으로 after:2026-01-01은 1월 1일부터, before:2026-02-01은 2월 1일 전까지 검색합니다.'));
      modal.body.append(help);
    }
    modal.body.append(channelsBox, status, hits);
    let timer, generation = 0;
    function draw() {
      const value = query.value.trim();
      const current = ++generation;
      clearTimeout(timer);
      hits.replaceChildren(); status.textContent = '';
      const matching = channels.filter(c => c.name.toLocaleLowerCase().includes(value.toLocaleLowerCase())).slice(0, 8);
      channelsBox.replaceChildren(...matching.map(c => button((c.kind === 'direct' ? '' : '# ') + c.name, 'picker-item', () => select(c))));
      if (!value) return;
      if (!fullWorkspace) {
        const loaded = new Map();
        for (const view of [timeline, discussion].filter(Boolean)) {
          for (const row of view.rows) {
            if (row.body.toLocaleLowerCase().includes(value.toLocaleLowerCase())) {
              loaded.set(row.id, { ...row, channel_id: view.channel, parent_id: view.root });
            }
          }
        }
        const matches = [...loaded.values()].reverse();
        status.textContent = matches.length ? '현재 대화에서 ' + matches.length + '개 찾음' : '불러온 메시지에 검색어가 없습니다.';
        hits.replaceChildren(...matches.map(message => resultButton(message)));
        return;
      }
      status.textContent = '메시지를 찾는 중…';
      timer = setTimeout(async () => {
        if (!modal.current()) return;
        try {
          const result = await api(path('search', { q: value }));
          if (!modal.current() || current !== generation) return;
          status.textContent = result.messages.length ? '메시지 ' + result.messages.length + '개' : '일치하는 메시지가 없습니다.';
          hits.replaceChildren(...result.messages.map(m => resultButton(m)));
        } catch (e) {
          if (!modal.current() || current !== generation || authError(e)) return;
          status.textContent = e.status === 400 ? '날짜 필터에는 YYYY-MM-DD 형식의 실제 날짜를 입력해 주세요.' : e.message;
        }
      }, 220);
    }
    query.addEventListener('input', draw); draw(); query.focus();
  }

  async function editLatest(form) {
    const view = form === replyForm ? discussion : timeline;
    const key = draftKey(form), editor = form.elements.body;
    const eligible = () => isCurrent(view) && messageActionsEnabled && active?.can_post !== false &&
      document.activeElement === editor && !editor.value && !fileDrafts.get(key)?.length && !deliveries.get(key)?.sending;
    if (!view || !key || view.findingEdit || !eligible()) return;
    view.findingEdit = true;
    try {
      if (!view.ready || view.loading) await (view.loading || loadPage(view));
      while (eligible() && view.ready && !view.failed) {
        const row = view.rows.findLast(item => item.is_own && !item.deleted_at && Number.isInteger(item.revision));
        if (row) {
          const holder = view.root ? $('replies') : $('messages');
          const article = [...holder.querySelectorAll('article')].find(item => item.dataset.messageId === row.id);
          if (article) window.MessengerActions?.editMessage?.(article);
          return;
        }
        if (!view.cursor) { notify(view.root ? '이 스레드에는 수정할 내 답글이 없습니다.' : '이 대화에는 수정할 내 메시지가 없습니다.'); return; }
        const previous = view.cursor;
        await loadPage(view, true);
        if (view.cursor === previous) return;
      }
    } finally { view.findingEdit = false; }
  }

  for (const form of [channelForm, replyForm]) {
    const editor = form.elements.body, submit = form.querySelector('[type=submit]');
    const picker = form.elements.files;
    form.querySelector('.attach-button').addEventListener('click', () => {
      const key = draftKey(form);
      if (!fileLimits || !key || active?.can_post === false || deliveries.get(key)?.sending) return;
      picker.dataset.draft = key; picker.dataset.session = staff.sessionMarker;
      picker.click();
    });
    picker.addEventListener('change', () => chooseFiles(form));
    bindFileTransfer(form);
    window.MessengerSocial?.bindMentions(editor, () => fullWorkspace ? active?.members || [] : []);
    window.MessengerFormatting?.bind(form);
    editor.addEventListener('input', () => {
      const key = draftKey(form); if (!key) return;
      if (editor.value) drafts.set(key, editor.value); else drafts.delete(key);
      window.MessengerDrafts?.typed(key, editor.value);
      updateSubmit(form);
    });
    editor.addEventListener('blur', () => { void window.MessengerDrafts?.flushAll(); });
    editor.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || window.MessengerSocial?.isSelecting(editor)) return;
      if (event.key === 'ArrowUp' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !editor.value) {
        event.preventDefault(); void editLatest(form);
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!submit.disabled) form.requestSubmit();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const key = draftKey(form), body = editor.value.trim(), channel = active?.id;
      const parent = form === replyForm ? threadId : null, version = loginVersion;
      if (!key || (!body && !(fileLimits && fileDrafts.get(key)?.length)) || active?.can_post === false || deliveries.get(key)?.sending) return;
      const files = fileDrafts.get(key), session = staff.sessionMarker, rawText = editor.value;
      const previous = deliveries.get(key);
      const delivery = { body, files, id: previous?.body === body && previous.files === files ? previous.id : crypto.randomUUID(), sending: true };
      deliveries.set(key, delivery); renderFiles(form);
      form.querySelector('[role=alert]').textContent = '';
      let draftToken, draftAcknowledged = false, acknowledgedDraft;
      try {
        const payload = { body, author: 'staff' };
        draftToken = await window.MessengerDrafts?.prepare(key, rawText);
        if (version !== loginVersion || staff?.sessionMarker !== session) return;
        if (draftToken?.version !== undefined) payload.draft_version = draftToken.version;
        if (fullWorkspace) payload.request_id = delivery.id;
        if (files?.length) {
          payload.attachments = await Promise.all(files.map(encodeFile));
          if (!fileLimits || version !== loginVersion || staff?.sessionMarker !== session) throw new Error('세션이 변경되었습니다. 파일을 다시 선택해 주세요.');
          if (!channels.some(c => c.id === channel && c.can_post !== false)) throw new Error('대화에 파일을 보낼 권한이 없습니다.');
        }
        const sent = await api(path('messages', { channel, parent }), payload);
        if (!sent.id) throw new Error('메시지 전송을 확인할 수 없습니다. 다시 시도해 주세요.');
        if (!staff || version !== loginVersion || staff.sessionMarker !== session) return;
        draftAcknowledged = true; acknowledgedDraft = sent.draft;
        if (drafts.get(key)?.trim() === body) drafts.delete(key);
        if (fileDrafts.get(key) === files) fileDrafts.delete(key);
        deliveries.delete(key);
        if (key === draftKey(form) && editor.value.trim() === body) editor.value = '';
        if (active?.id === channel) {
          if (parent && threadId === parent) void loadPage(discussion);
          void loadPage(timeline);
        }
      } catch (e) {
        if (version !== loginVersion || session !== staff?.sessionMarker || authError(e)) return;
        delivery.sending = false;
        if (key === draftKey(form)) form.querySelector('[role=alert]').textContent = e.message;
        if (e.status === 403 || e.status === 404) void sync();
      } finally {
        window.MessengerDrafts?.finish(draftToken,draftAcknowledged,acknowledgedDraft);
        if (key === draftKey(form)) renderFiles(form);
      }
    });
  }
  $('case-parent-open').addEventListener('click', () => {
    const parent = caseParentChannel();
    if (parent) select(parent);
  });
  $('case-tree-toggle').addEventListener('click', event => {
    const children = $('case-children');
    children.hidden = !children.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!children.hidden));
  });
  $('new-channel').addEventListener('click', createChannel);
  $('new-direct').addEventListener('click', createDirect);
  $('manage-members').addEventListener('click', manageStaff);
  $('channel-details').addEventListener('click', details);
  $('search-open').addEventListener('click', searchDialog);
  $('inbox-threads').addEventListener('click', () => inbox('threads'));
  $('inbox-mentions').addEventListener('click', () => inbox('mentions'));
  $('nav-open').addEventListener('click', () => setNav(true));
  $('nav-close').addEventListener('click', () => setNav(false));
  $('nav-shade').addEventListener('click', () => setNav(false));
  $('thread-close').addEventListener('click', closeThread);
  $('thread-link').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); notify('스레드 링크를 복사했습니다.'); }
    catch { notify('주소창에서 스레드 링크를 복사해 주세요.'); }
  });
  $('sign-out').addEventListener('click', async () => {
    window.MessengerVoice?.cancel();
    window.MessengerVoice?.closePlayer();
    const [draftsSaved] = await Promise.all([window.MessengerDrafts?.flushAll(),window.MessengerPush?.signOut()]);
    try { sessionStorage.setItem('lawyeon-signed-out', '1'); } catch {}
    window.google?.accounts?.id?.disableAutoSelect();
    const signOut = request('sign-out', {}).catch(() => {});
    const signedOutUrl = new URL(location.href);
    signedOutUrl.searchParams.delete('channel'); signedOutUrl.searchParams.delete('thread'); signedOutUrl.searchParams.delete('message');
    history.replaceState(null, '', signedOutUrl);
    void showLogin(draftsSaved === false ? '로그아웃했습니다. 동기화가 끝나지 않은 초안은 이 기기에서 지웠습니다.' : ''); await signOut;
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeDialog();
  });
  document.addEventListener('keydown', event => {
    if (!staff) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault(); searchDialog();
    } else if (event.key === 'Escape' && !dialog.open && !event.defaultPrevented) {
      if ($('workspace').dataset.nav === 'open') setNav(false);
      else if (discussion) closeThread();
    }
  });
  window.addEventListener('popstate', () => { if (staff) navigateFromUrl(); });
  $('messages').addEventListener('scroll', markRead, { passive: true });
  window.addEventListener('focus', markRead);
  setInterval(sync, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync(); });
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => setConnection(false));
  function openOriginal(channelId,root,target) {
    const destination = channels.find(c => c.id === channelId);
    if (destination) select(destination,{root,target});
  }
  window.MessengerNavigationAdmin?.init({api,path,beginDialog,closeDialog,notify,authError,
    getSession:()=>staff?.sessionMarker,getChannels:()=>channels,canManage:canManageNavigation,
    refresh:async()=>{const session=staff?.sessionMarker,roster=await api('channels');if(session&&session===staff?.sessionMarker)applyRoster(roster);},
    openChannel:room=>{const current=channels.find(c=>c.id===room?.id);if(current)select(current);}
  });
  window.MessengerPush?.init({api,path,beginDialog,closeDialog,notify,authError,
    getContext:() => ({session:staff?.sessionMarker,enabled:features.pushNotifications === true}),
    openMessage:(channelId,messageId,parentId) => openOriginal(channelId,parentId || messageId,messageId)
  });
  window.MessengerTeamDirectory?.init({api,path,beginDialog,getSession:()=>staff?.sessionMarker,getPeople:()=>directory,startDirect,notify,authError});
  window.PersonalWorkspace?.init({api,path,beginDialog,closeDialog,getSession:()=>staff?.sessionMarker,getChannels:()=>channels,
    openKey:(channelId,root)=>openOriginal(channelId,root,root),notify,authError});
  $('personal-open').addEventListener('click',() => window.PersonalWorkspace?.show());
  window.MessengerSharing?.init({api,beginDialog,closeDialog,getSession:() => staff?.sessionMarker,
    getChannels:() => channels,getPeople:() => directory.filter(p => p.id !== staff?.id),
    enterCreated,openOriginal,notify,authError});
  window.MessengerDelivery?.init({api,path,beginDialog,closeDialog,notify,authError,encodeFile,
    getContext(form) {
      const files = form ? fileDrafts.get(draftKey(form)) || [] : [];
      return {session:staff?.sessionMarker,channel:active?.id,parent:form === replyForm ? threadId : null,
        canPost:Boolean(staff && active && active.can_post !== false),hasFiles:files.length > 0,files,
        enabled:features.delivery === true};
    },
    onScheduled(form,snapshot) {
      const key = draftKey(form);
      if (!key || snapshot.session !== staff?.sessionMarker || snapshot.channel !== active?.id ||
          snapshot.parent !== (form === replyForm ? threadId : null)) return;
      if (form.elements.body.value === snapshot.body) {
        form.elements.body.value = '';
        drafts.delete(key);
        window.MessengerDrafts?.typed(key,'');
        void window.MessengerDrafts?.flushAll();
      }
      const files=fileDrafts.get(key) || [];
      if (files.length === snapshot.files.length && files.every((file,i)=>file === snapshot.files[i])) fileDrafts.delete(key);
      renderFiles(form);
      updateSubmit(form);
    },
    openMessage:(channelId,messageId,parentId) => openOriginal(channelId,parentId || messageId,messageId)
  });
  window.MessengerWorkItems?.init({api,path,authError,notify,beginDialog,closeDialog,linkText,
    enabled:() => features.workItems === true});
  window.MessengerActions?.init({api, path, beginDialog, closeDialog, resultButton, notify, sync, refreshView, messageChanged, getChannel: () => active, getSession: () => staff?.sessionMarker, authError});
  function formForDraft(key) { return [channelForm, replyForm].find(form => draftKey(form) === key); }
  window.MessengerDrafts?.init({api,path,beginDialog,closeDialog,authError,formFor:formForDraft,
    channelName: id => channels.find(c => c.id === id)?.name,
    display(key,text) {
      if (text) drafts.set(key,text); else drafts.delete(key);
      const form = formForDraft(key);
      if (form && form.elements.body.value !== text) { form.elements.body.value = text; updateSubmit(form); }
    },
    openKey(key) {
      const [id, root] = key.split('/'), channel = channels.find(c => c.id === id);
      if (!channel) return;
      select(channel,{root}); formForDraft(key)?.elements.body.focus();
    }
  });
  window.ConversationTabs?.init({api, path, saveFile, fileSize, resultButton, authError, openThread, linkText, notify, beginDialog, closeDialog});
  window.MessengerVoice?.init({forms:[channelForm, replyForm], beginDialog, authError, stage:stageFiles,
    context(form) {
      const key = draftKey(form);
      if (!key || !fileLimits || !staff) return null;
      const files = fileDrafts.get(key) || [];
      return {key:staff.sessionMarker + '/' + key, active:active?.can_post !== false && !deliveries.get(key)?.sending,
        remaining:fileLimits.max_total_bytes - files.reduce((size, file) => size + file.size, 0), hasSlot:files.length < fileLimits.max_files};
    }
  });
  void showLogin();
})();
