(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const endpoint = 'https://gqistzsergddnpcvuzba.supabase.co/functions/v1/lawyeon-messenger/';
  const channelForm = $('channel-form');
  const replyForm = $('reply-form');
  const dialog = $('workspace-dialog');
  const mobileLayout = matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)');
  const dayFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  const statuses = ['진행 중', '자료 대기', '제출 완료', '종결'];
  const legacyCenterChannels = ['문의·수임', '센터 회의', '웹사이트·마케팅', '회계·정산'];
  const feed = window.MessengerThreads;
  const inFeed = () => Boolean(feed?.visible);
  function canOpenFeed(view) {
    if (!fullWorkspace || !feed) return false;
    if (view === 'drafts') return Boolean(features.privateDrafts && window.MessengerDrafts?.mountList);
    if (view === 'saved') return messageActionsEnabled;
    return view === 'threads' || view === 'mentions';
  }
  const isChannel = c => !window.WorkspaceTree?.isFolder?.(c);
  const workspaceTitle = document.title;
  const drafts = new Map();
  const fileDrafts = new Map();
  const deliveries = new Map();
  const readMessages = new Map();
  const removedMessages = new Set();
  const isRemoved = (id,root) => removedMessages.has(id) || removedMessages.has(root);
  const visibleMessage = row => Boolean(row && !row.deleted_at && !row.parent_deleted_at &&
    !isRemoved(row.id,row.parent_id || row.root_id));
  const sessionKey = 'lawyeon.team.session.v1';
  const signedOutKey = 'lawyeon-signed-out';
  let token = '', loginVersion = 0, rosterRequest = 0, appliedRoster = 0;
  let googleLoading, signingOut = false, explicitLogout = false;
  let staff = null, channels = [], directory = [], active = null, threadId = null;
  let fullWorkspace = false;
  let features = {};
  let fileLimits = null;
  let messageActionsEnabled = false;
  let conversationFilesEnabled = false;
  let channelWorkEnabled = false;
  let timeline = null, discussion = null, polling = null, dialogVersion = 0;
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
  async function request(route, data, extraHeaders = {}, download = false, signal) {
    const version = loginVersion;
    const headers = { ...extraHeaders };
    if (token) headers.Authorization = 'Bearer ' + token;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, {once:true});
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
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
    if (version !== loginVersion) throw Object.assign(new Error('이전 로그인 요청이 종료되었습니다.'), { authVersion: version });
    if (!payload || typeof payload !== 'object') {
      throw Object.assign(new Error('서버 응답을 확인할 수 없습니다. 다시 시도해 주세요.'), { status: response.status, authVersion: version, rosterDenied: route === 'channels' && data === undefined });
    }
    if (!response.ok) throw Object.assign(new Error(payload.error || '요청을 처리하지 못했습니다.'), { status: response.status, authVersion: version, rosterDenied: route === 'channels' && data === undefined });
    return { payload, headers: response.headers };
  }
  async function api(route, data) {
    const order = route === 'channels' && data === undefined ? ++rosterRequest : 0;
    const { payload } = await request(route, data);
    if (Array.isArray(payload.messages) && /^(?:search|inbox|message-list)\?/.test(route))
      payload.messages = payload.messages.filter(visibleMessage);
    if (order) payload.order = order;
    return payload;
  }
  function clearPrivateState() {
    removedMessages.clear();
    feed?.hide();
    window.MessengerFileThumbnails?.clear();
    features = {};
    window.WorkspaceTree?.clear();
    window.MessengerSocial?.setReactionLibrary(null);
    window.PersonalWorkspace?.configure(false,null);
    window.MessengerTeamDirectory?.configure(false,null);
    window.MessengerPush?.reset();
    window.MessengerSharing?.configure(false);
    window.MessengerDelivery?.reset();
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
    $('case-parent-open').removeAttribute('aria-label');
    $('case-parent-open').classList.remove('unread');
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
    $('notification-settings').hidden = $('notification-inbox').hidden = $('unread-replies').hidden = true;
    for (const form of [channelForm, replyForm]) {
      form.reset();
      delete form.elements.files.dataset.draft;
      delete form.elements.files.dataset.session;
      form.querySelector('[role=alert]').textContent = '';
      renderFiles(form);
    }
  }
  function readTab(key, fallback = null) {
    try { return window.sessionStorage.getItem(key); }
    catch { return fallback; }
  }
  function writeTab(key, value) {
    try {
      if (value === null) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, value);
    } catch { /* The active document still works with tab storage disabled. */ }
  }
  // The static site and the API have different origins. Save only a wrapped
  // messenger credential; Google credentials are never written to storage.
  const deviceKey = 'lawyeon.team.device.v2';
  const tabDeviceKey = 'lawyeon.team.tab-device.v2';
  let deviceId = '', lastNotice = '', sessionBus;
  try { sessionBus = new BroadcastChannel(deviceKey); } catch { /* Optional in restricted browsers. */ }

  function deviceNotice() {
    try { return localStorage.getItem(deviceKey) || ''; } catch { return ''; }
  }
  function announceSession(kind, id) {
    lastNotice = kind + ':' + id;
    try { localStorage.setItem(deviceKey, lastNotice); } catch { /* IndexedDB remains authoritative. */ }
    try { sessionBus?.postMessage(lastNotice); } catch { /* Storage events cover other tabs. */ }
  }
  async function deviceRecord(update) {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open(deviceKey, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('session');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('기기 저장소를 열 수 없습니다.'));
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('session', update ? 'readwrite' : 'readonly');
        const store = tx.objectStore('session');
        let record;
        const read = store.get('current');
        read.onsuccess = () => {
          record = read.result;
          if (update) {
            const next = update(record);
            if (next !== undefined) { store.put(next, 'current'); record = next; }
          }
        };
        tx.oncomplete = () => resolve(record);
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('기기 저장소를 사용할 수 없습니다.'));
      });
    } finally { db.close(); }
  }
  async function rememberSession(value, version, migrate = false) {
    const id = crypto.randomUUID();
    let durable = false;
    try {
      const key = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, new TextEncoder().encode(value));
      const stored = await deviceRecord(old =>
        version === loginVersion && !(migrate && old) ? {id, key, iv, ciphertext} : undefined);
      if (stored?.id !== id) return false;
      durable = true;
    } catch { /* Private browsing can disallow CryptoKey persistence. Keep that login in its tab. */ }
    if (version !== loginVersion) return false;
    deviceId = id;
    token = value;
    writeTab(sessionKey, durable ? null : value);
    writeTab(tabDeviceKey, durable ? null : id);
    writeTab(signedOutKey, null);
    explicitLogout = false;
    announceSession(durable ? 'active' : 'tab', id);
    return true;
  }
  function forgetSession(kind) {
    const id = deviceId, notice = deviceNotice();
    writeTab(sessionKey, null);
    writeTab(tabDeviceKey, null);
    writeTab(signedOutKey, '1');
    explicitLogout = true;
    if (!notice || notice.endsWith(':' + id)) announceSession(kind, id);
    // A delayed 401 from another login must never erase the new account.
    return deviceRecord(old => (!old || old.id === id) ? {id, ended:true} : undefined).catch(() => {});
  }
  function removePrivateLink() {
    const url = new URL(location.href);
    for (const key of ['channel', 'thread', 'message', 'view']) url.searchParams.delete(key);
    history.replaceState(null, '', url);
  }
  function receiveSessionNotice(notice) {
    if (typeof notice !== 'string' || !notice || notice === lastNotice) return;
    const current = deviceNotice();
    if (current && current !== notice) return;
    lastNotice = notice;
    if (signingOut) return;
    const [kind, id] = notice.split(':');
    if (kind === 'active' && id !== deviceId) { void startSession(); return; }
    if (kind === 'tab' || ((kind === 'out' || kind === 'invalid') && (!deviceId || deviceId === id))) {
      if (kind === 'tab' && id === deviceId) return;
      writeTab(sessionKey, null); writeTab(tabDeviceKey, null); writeTab(signedOutKey, '1');
      explicitLogout = true;
      if (kind === 'out') removePrivateLink();
      void showLogin();
    }
  }
  window.addEventListener('storage', event => {
    if (event.key === deviceKey) receiveSessionNotice(event.newValue);
  });
  sessionBus?.addEventListener('message', event => receiveSessionNotice(event.data));

  function loadGoogleSignIn() {
    if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
    if (googleLoading) return googleLoading;
    googleLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const finish = () => {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        const gis = window.google?.accounts?.id;
        if (gis) resolve(gis);
        else {
          script.remove();
          googleLoading = null;
          reject(new Error('Google 로그인에 연결할 수 없습니다.'));
        }
      };
      const timeout = setTimeout(finish, 15000);
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = script.onerror = finish;
      document.head.append(script);
    });
    return googleLoading;
  }
  function authError(error) {
    if (error.authVersion !== undefined && error.authVersion !== loginVersion) return true;
    const denied = error.status === 403 && error.rosterDenied === true;
    if (error.status !== 401 && !denied) return false;
    if (staff && !signingOut) endInvalidSession(denied);
    return true;
  }
  function endInvalidSession(denied) {
    const notice = deviceNotice();
    if (notice.startsWith('active:') && !notice.endsWith(':' + deviceId)) { void startSession(); return; }
    void forgetSession('invalid');
    void showLogin(denied ? '이 계정의 로연 ERP 접근 권한을 확인해 주세요.' : '로그인이 만료되었습니다. 다시 로그인해 주세요.');
  }
  function setBootVisible(visible) {
    $('boot').hidden = !visible;
    $('launch-theme').media = visible ? '(display-mode: standalone)' : 'not all';
  }
  function showBoot(message, retry = false, recoverLogin = false) {
    if (dialog.classList.contains('file-preview-dialog')) closeDialog();
    window.MessengerFileThumbnails?.clear();
    $('login').hidden = $('workspace').hidden = true;
    $('boot-message').textContent = message;
    $('boot-retry').hidden = !retry;
    if ($('boot-login')) $('boot-login').hidden = !recoverLogin;
    setBootVisible(true);
  }
  async function verifySession() {
    const version = ++loginVersion;
    showBoot('로그인 상태를 확인하고 있습니다.');
    try {
      const roster = await api('channels');
      if (version !== loginVersion) return;
      if (!deviceId && !(await rememberSession(token, version, true))) {
        if (version === loginVersion) void startSession();
        return;
      }
      applyRoster(roster);
      $('login').hidden = true;
      setBootVisible(false);
      $('workspace').hidden = false;
      navigateFromUrl();
      const priorTab = history.state?.erpTab;
      if (priorTab) {
        history.replaceState(null, '', location.href);
        if (!inFeed() && active) {
          const tab = [...$('conversation-tabs').querySelectorAll('[data-view]')].find(b => b.dataset.view === priorTab);
          if (tab && !tab.hidden) tab.click();
        }
      }
      if (location.search && !active) writeUrl('replace');
    } catch (error) {
      if (version !== loginVersion) return;
      if (error.status === 401 || error.status === 403) {
        endInvalidSession(error.status === 403);
      } else {
        showBoot('로연 ERP에 연결할 수 없습니다. 연결 상태를 확인한 후 다시 시도해 주세요.', true);
      }
    }
  }
  async function startSession() {
    if (signingOut) return;
    const version = ++loginVersion;
    showBoot('로그인 상태를 확인하고 있습니다.');
    const notice = deviceNotice(), [kind, id] = notice.split(':');
    const tab = readTab(sessionKey), tabId = readTab(tabDeviceKey);
    try {
      let value = '', storedId = '', record;
      if (kind !== 'out' && kind !== 'invalid') {
        if (kind !== 'tab') {
          try { record = await deviceRecord(); }
          catch (error) { if (kind === 'active' && !(token && deviceId === id)) throw error; }
        }
        if (record?.ciphertext && (!notice || (kind === 'active' && id === record.id))) {
          const bytes = await crypto.subtle.decrypt({name:'AES-GCM', iv:record.iv}, record.key, record.ciphertext);
          value = new TextDecoder().decode(bytes);
          storedId = record.id;
        } else if (token && (!notice || deviceId === id) && !record?.ended) {
          value = token; storedId = deviceId;
        } else if (tab && !record?.ended && readTab(signedOutKey) !== '1' && (!notice || (kind === 'tab' && id === tabId))) {
          value = tab; storedId = tabId || '';
        }
      }
      if (version !== loginVersion) return;
      if (!value) {
        explicitLogout = Boolean(notice || record?.ended || readTab(signedOutKey) === '1');
        void showLogin();
        return;
      }
      if (token && token !== value) clearPrivateState();
      token = value; deviceId = storedId; explicitLogout = false;
      void verifySession();
    } catch {
      if (version === loginVersion) showBoot('저장한 로그인 정보를 열 수 없습니다. 다시 시도하거나 Google 계정으로 로그인해 주세요.', true, true);
    }
  }
  async function showLogin(message = '') {
    const version = ++loginVersion;
    token = ''; deviceId = '';
    writeTab(sessionKey, null); writeTab(tabDeviceKey, null);
    clearPrivateState();
    $('workspace').hidden = true;
    setBootVisible(false);
    $('login').hidden = false;
    const errorBox = $('login-error');
    errorBox.textContent = message;
    const googleButton = $('google-button');
    googleButton.replaceChildren();
    try {
      const [result, gis] = await Promise.all([request('sign-in'), loadGoogleSignIn()]);
      if (version !== loginVersion) return;
      const challenge = result.headers.get('x-messenger-challenge') || '';
      if (!challenge) throw new Error('Google 로그인에 연결할 수 없습니다.');
      const signedOut = Boolean(message) || explicitLogout || readTab(signedOutKey) === '1';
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
            const issued = auth.headers.get('x-messenger-session');
            if (!issued) throw new Error('로그인 세션을 확인할 수 없습니다.');
            if (await rememberSession(issued, version)) void verifySession();
          } catch (e) { if (version === loginVersion) void showLogin(e.message); }
        }
      });
      const options = {theme:'outline', size:'large', text:'signin_with', locale:'ko'};
      if (mobileLayout.matches && googleButton.clientWidth) {
        options.shape = 'pill';
        options.width = Math.min(292, googleButton.clientWidth);
        if (!matchMedia('(prefers-color-scheme: dark)').matches) options.theme = 'filled_black';
      }
      gis.renderButton(googleButton, options);
      if (!signedOut) gis.prompt();
    } catch (e) {
      if (version !== loginVersion) return;
      errorBox.textContent = e.message;
      googleButton.replaceChildren(button('다시 연결', 'secondary', () => void showLogin(message)));
    }
  }
  function closeDialog() {
    window.MessengerFilePreview?.clear();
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
  function channelUnread(room) {
    // An older server only supplies the combined unread count.
    return !!room && (Object.hasOwn(room, 'latest_unseen_reply')
      ? !!(room.first_unread_id || room.latest_unseen_reply) : room.unread > 0);
  }
  const reloId = '626f7400-0000-4000-8000-000000000001';
  function directRecipient(room) {
    if (room.kind !== 'direct' || room.is_group_dm) return null;
    if (room.self_direct) return staff;
    const peers = (room.members || []).filter(person => person.id !== staff?.id);
    return peers.length === 1 ? peers[0] : null;
  }
  function directContacts() {
    if (!fullWorkspace || !staff) return [];
    const contacts = new Map(directory.filter(person => person.id!==reloId).map(person => [person.id, person]));
    contacts.set(staff.id, {id:staff.id, name:staff.name+' (나)'});
    return [...contacts.values()];
  }
  function renderSidebar() {
    const tree = window.WorkspaceTree?.render({enabled:features.channelNavigation===true && Boolean(staff),
      channels,active:inFeed() ? null : active,staff,select,beginDialog,channelUnread,dynamic:features.editableNavigation===true,
      canOrderCases:features.caseOrder===true,
      canOpenManagement:canManageNavigation(),manage:(room,phase)=>window.MessengerNavigationAdmin.open(room,phase)});
    const caseParent = caseParentChannel();
    const parentButton = $('case-parent-open');
    const parentName = caseParent?.name || '사건 관리';
    parentButton.querySelector('.nav-name').textContent = parentName;
    parentButton.title = parentName;
    $('case-tree-toggle').setAttribute('aria-label',parentName+' 하위 채널');
    parentButton.disabled = !caseParent;
    parentButton.setAttribute('aria-current', String(Boolean(caseParent && active?.id === caseParent.id)));
    const parentUnread = $('case-parent-unread');
    const unread = channelUnread(caseParent);
    parentUnread.hidden = !unread;
    parentButton.classList.toggle('unread', unread);
    parentButton.setAttribute('aria-label', parentName + (unread ? ', 읽지 않은 메시지 있음' : ''));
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
        if (!inFeed() && c.id === active?.id) control.setAttribute('aria-current', 'true');
        const person = direct ? directRecipient(c) : null;
        const symbol = direct ? avatar(c.name, false, 'nav-symbol nav-avatar') : el('span', 'nav-symbol', '#');
        symbol.setAttribute('aria-hidden', 'true');
        control.append(symbol, el('span', 'nav-name', c.name));
        if (channelUnread(c)) {
          control.classList.add('unread');
          const badge = el('span', 'unread-dot');
          control.setAttribute('aria-label', c.name + ', 읽지 않은 메시지 있음');
          badge.setAttribute('aria-hidden','true');
          control.append(badge);
        }
        if (person) window.MessengerTeamDirectory?.attachPresence?.(control, person);
        li.append(control);
        return li;
      });
      if (direct) {
        const known = new Set(rows.map(room => directRecipient(room)?.id));
        for (const person of directContacts().filter(person => !known.has(person.id))) {
          const item = el('li');
          const control = button('', 'nav-item', () => startDirect(person));
          control.title = person.name;
          control.append(avatar(person.name, false, 'nav-symbol nav-avatar'), el('span', 'nav-name', person.name));
          window.MessengerTeamDirectory?.attachPresence?.(control, person);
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
    // Relo participates in work channels. Leave historical 1:1 records on the server.
    roster.channels = roster.channels.filter(room => !(room.kind === 'direct' && !room.is_group_dm &&
      room.members?.some(member => member.id === reloId)));
    // The member list omits disabled accounts. Only the reserved room is a self DM.
    for (const room of roster.channels) {
      if (room.kind === 'direct' && !room.is_group_dm && room.name === '나와의 대화' &&
          room.members?.length === 1 && room.members[0].id === roster.staff.id) {
        room.self_direct = true;
        room.name = roster.staff.name+' (나)';
      }
    }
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
    const contactsChanged = staff?.name !== roster.staff.name || JSON.stringify(directory) !== JSON.stringify(roster.directory || []);
    const changed = switched || contactsChanged || Boolean(features.channelNavigation)!==Boolean(roster.capabilities?.channelNavigation) ||
      Boolean(features.editableNavigation)!==Boolean(roster.capabilities?.editableNavigation) ||
      Boolean(staff?.canManageStaff)!==Boolean(roster.staff.canManageStaff) ||
      JSON.stringify(channels) !== JSON.stringify(roster.channels);
    const lostNavigationAdmin = canManageNavigation() &&
      (roster.staff.canManageStaff!==true || roster.capabilities?.editableNavigation!==true || staff?.id!==roster.staff.id);
    if (filesChanged && !fileLimits) {
      window.MessengerFileThumbnails?.clear();
      if (dialog.classList.contains('file-preview-dialog')) closeDialog();
    }
    const deletedChannel=dialog.querySelector('[data-deleted-channel]')?.dataset.deletedChannel;
    if (switched || lostNavigationAdmin || (deletedChannel && (!roster.staff.canManageStaff ||
        !roster.capabilities?.deletedMessages || !roster.channels.some(c=>c.id===deletedChannel)))) {
      closeDialog();
      window.MessengerSocial?.dismiss();
    }
    const visibleIds = new Set(roster.channels.map(c => c.id));
    for (const previous of channels) if (!visibleIds.has(previous.id)) discardChannelData(previous.id);
    const refreshPush = staff?.sessionMarker !== roster.staff.sessionMarker || Boolean(features.pushNotifications) !== Boolean(roster.capabilities?.pushNotifications);
    if (staff?.id !== roster.staff.id || staff?.sessionMarker !== roster.staff.sessionMarker) {
      for (const form of [channelForm, replyForm]) form.elements.author.value = 'staff';
    }
    staff = roster.staff;
    features = roster.capabilities || {};
    window.MessengerSharing?.configure(features.sharing === true);
    window.MessengerSocial?.setReactionLibrary(features.reactionLibrary);
    window.PersonalWorkspace?.configure(Boolean(features.personalWorkspace),staff.sessionMarker);
    window.MessengerTeamDirectory?.configure(Boolean(features.teamDirectory),staff);
    if (refreshPush) void window.MessengerPush?.refresh();
    $('personal-open').hidden = !features.personalWorkspace;
    $('notification-settings').hidden = !features.notificationPreferences || !features.delivery;
    $('notification-inbox').hidden = !features.pushNotifications;
    channels = roster.channels;
    window.MessengerDrafts?.configure(roster.capabilities?.privateDrafts ? staff.sessionMarker : null, new Set(channels.map(c => c.id)));
    directory = fullWorkspace ? roster.directory : [];
    $('staff').textContent = staff.name;
    if ($('staff-avatar')) $('staff-avatar').textContent = initial(staff.name);
    $('manage-members').hidden = !fullWorkspace || !staff.canManageStaff;
    for (const id of ['new-direct', 'inbox-threads', 'inbox-mentions', 'channel-details']) $(id).hidden = !fullWorkspace;
    const availability = $('channel-availability');
    availability.hidden = Boolean(fullWorkspace && fileLimits);
    if (!availability.hidden) availability.textContent = (fullWorkspace ? '파일 첨부는' : '채널 만들기와 파일 첨부는') + ' 운영 서버 적용 후 사용할 수 있습니다.';
    $('inbox-threads').parentElement.hidden = !fullWorkspace;
    $('search-open').querySelector('span').textContent = fullWorkspace ? '로연 ERP에서 검색' : '현재 대화와 채널 찾기';
    if (inFeed()) {
      if (!canOpenFeed(feed.mode)) { select(safeChannel(), {history:'replace'}); return; }
      feed.checkAccess(filesChanged);
    }
    if (active) {
      const updated = channels.find(c => c.id === active.id);
      if (!updated) {
        renderSidebar();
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
    if (contactsChanged && dialog.open) dialog.querySelector('[data-direct-contacts]')?.dispatchEvent(new Event('contactschange'));
    // A newly added child turns the current room into a folder. Allow the
    // channel editor to finish opening a newly created child first.
    if (active && !isChannel(active) && !threadId && !inFeed() && !dialog.open) {
      select(safeChannel(), {history:'replace'});
    }
  }
  function updateHeader() {
    window.MessengerDelivery?.refresh();
    window.MessengerActions?.setEnabled(messageActionsEnabled);
    window.ConversationTabs?.setContext(active, staff?.sessionMarker, conversationFilesEnabled, messageActionsEnabled, channelWorkEnabled, features.personalWorkspace);
    $('channel-title').textContent = active?.name || '업무 대화';
    document.title = inFeed() ? feed.title + ' · 로연 ERP' : active ? active.name + ' · 로연 ERP' : workspaceTitle;
    $('thread-channel-name').textContent = active?.name || '';
    $('channel-symbol').textContent = active?.kind === 'direct' ? initial(active.name) : '#';
    const count = active?.members?.length;
    const summary = [];
    if (active?.kind === 'case' && !fullWorkspace) summary.push('채널');
    else if (active?.kind === 'case' && !active.nav_id) {
      summary.push(active.status || statuses[0]);
      if (active.next_action) summary.push('다음 업무 · ' + active.next_action);
    } else if (active?.kind === 'direct') summary.push('개인 메시지');
    else if (active?.kind === 'announcement') summary.push('공지 채널');
    if (count && active.kind !== 'direct') summary.push('멤버 ' + count + '명');
    $('channel-subtitle').textContent = summary.join('  ·  ');
    const pending = $('unread-replies');
    pending.hidden = !active?.unread_root || !active.unread_replies;
    $('channel-details').disabled = !active;
    channelForm.hidden = !active || active.can_post === false;
    replyForm.hidden = !active || active.can_post === false;
    updateComposerAuthor(channelForm);
    updateComposerAuthor(replyForm);
    channelForm.elements.body.placeholder = active ? (active.kind === 'direct' ? active.name + '님에게 메시지 보내기' : '# ' + active.name + '에 메시지 보내기') : '메시지 쓰기';
    if (active?.can_post === false) $('channel-subtitle').textContent += '  ·  읽기 전용';
  }
  function writeUrl(mode) {
    if (!mode) return;
    const url = new URL(location.href);
    if (inFeed()) url.searchParams.set('view',feed.mode); else url.searchParams.delete('view');
    if (active) url.searchParams.set('channel', active.id); else url.searchParams.delete('channel');
    if (threadId) url.searchParams.set('thread', threadId); else url.searchParams.delete('thread');
    if (threadId && openTarget) url.searchParams.set('message', openTarget); else url.searchParams.delete('message');
    if (url.href !== location.href) history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', url);
  }
  function navigateFromUrl() {
    const params = new URLSearchParams(location.search);
    const found = channels.find(c => c.id === params.get('channel'));
    const room = found && (isChannel(found) || params.get('thread')) ? found : null;
    select(room || channels.find(isChannel) || null, { feed: params.get('view'),
      root: room ? params.get('thread') : null, target: room ? params.get('message') : null, history: 'replace' });
  }
  function draftKey(form) { return active && (form !== replyForm || threadId) ? active.id + '/' + (form === replyForm ? threadId : '') : ''; }
  function fileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
    return Number((bytes / 1024 / 1024).toFixed(1)) + ' MB';
  }
  // Measure only the reply form so edits in the channel cannot resize the reference.
  const replySize = new ResizeObserver(([entry]) => {
    const height = entry.borderBoxSize?.[0]?.blockSize ?? replyForm.getBoundingClientRect().height;
    if (height) channelForm.style.setProperty('--reply-composer-height', height + 'px');
    else channelForm.style.removeProperty('--reply-composer-height');
  });
  replySize.observe(replyForm, {box:'border-box'});
  const nativeComposerSizing = CSS.supports('field-sizing', 'content');
  function fitComposer(editor) {
    if (nativeComposerSizing || !editor.clientWidth) return;
    const top = editor.scrollTop;
    const atEnd = top + editor.clientHeight >= editor.scrollHeight - 1;
    editor.style.height = 'auto';
    editor.style.height = editor.scrollHeight + 'px';
    editor.scrollTop = atEnd && document.activeElement === editor ? editor.scrollHeight : top;
  }
  if (!nativeComposerSizing) {
    // A restored draft can become visible at a different width when a thread opens.
    const widths = new WeakMap();
    const observer = new ResizeObserver(entries => {
      for (const {target, contentRect} of entries) {
        if (widths.get(target) === contentRect.width) continue;
        widths.set(target, contentRect.width);
        fitComposer(target.elements.body);
      }
    });
    observer.observe(channelForm);
    observer.observe(replyForm);
  }
  function canSendAsRelo(form, room, parent) {
    if (!room || !['case','announcement'].includes(room.kind) || room.archived_at || room.can_post === false ||
        staff?.canPostAsRelo !== true || room.can_reply_as_relo !== true) return false;
    if (form === replyForm) return Boolean(parent);
    return features.delegatedChannelPosts === true && isChannel(room);
  }
  function updateComposerAuthor(form) {
    const allowed = canSendAsRelo(form, active, threadId);
    const control = form.elements.author;
    control.closest('label').hidden = !allowed;
    control.options[0].textContent = (allowed && staff.name) || '내 이름';
    if (!allowed && control.value === 'relo') {
      control.value = 'staff';
      form.querySelector('[role=alert]').textContent = 'Relo로 보낼 권한이 없어 작성자를 내 이름으로 변경했습니다.';
    }
    control.disabled = !allowed || Boolean(deliveries.get(draftKey(form))?.sending);
    const send = form.querySelector('[type=submit]');
    const asRelo = control.value === 'relo';
    const name = (asRelo ? 'Relo로 ' : '') + (form === replyForm ? '답글 보내기' : '메시지 보내기');
    send.setAttribute('aria-label', name);
    send.title = name;
    send.querySelector('span').textContent = asRelo ? 'Relo로 보내기' : '보내기';
  }
  function updateSubmit(form) {
    fitComposer(form.elements.body);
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
    updateComposerAuthor(form);
    const key = draftKey(form), files = fileDrafts.get(key) || [];
    const pending = Boolean(deliveries.get(key)?.sending);
    const picker = form.querySelector('.attach-button'), list = form.querySelector('.attachment-drafts');
    picker.disabled = !fileLimits || !key || pending || active?.can_post === false;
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
  function fileInView(file, channel) {
    if (!inFeed()) return active?.id === channel;
    return (discussion?.channel === channel || feed.containsFile(file.id, channel)) && channels.some(c => c.id === channel);
  }
  async function readFile(file, channel, signal) {
    if (!staff || !fileLimits || !fileInView(file, channel)) return null;
    const version = loginVersion, session = staff.sessionMarker;
    let payload;
    try {
      ({payload} = await request(path('file', { channel, id: file.id }), undefined, {}, true, signal));
    } catch (error) {
      if (signal?.aborted || version !== loginVersion || session !== staff?.sessionMarker || !fileInView(file, channel)) return null;
      if (error.status === 403 || error.status === 404) window.MessengerFilePreview?.unavailable(file.id);
      if (authError(error)) return null;
      throw error;
    }
    if (version !== loginVersion || session !== staff?.sessionMarker || !fileInView(file, channel)) return null;
    if (payload.size !== file.size) throw new Error('파일 크기를 확인할 수 없습니다. 다시 시도해 주세요.');
    return payload;
  }
  async function saveFile(file, channel, signal) {
    const blob = await readFile(file, channel, signal);
    if (!blob || signal?.aborted) return;
    const href = URL.createObjectURL(blob), link = el('a');
    link.href = href; link.download = file.name;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
  function attachFileAction(control, label, file, channel) {
    const preview = window.MessengerFilePreview;
    if (!preview) {
      control.disabled = true;
      label.textContent = '파일 보기를 불러올 수 없습니다.';
      return;
    }
    const supported = preview.supports(file.name);
    const action = supported ? '미리보기' : '다운로드';
    label.textContent = action;
    control.setAttribute('aria-label', file.name + ' ' + action);
    const read = signal => readFile(file, channel, signal);
    const save = signal => saveFile(file, channel, signal);
    if (supported) {
      control.dataset.previewFile = file.id;
      control.classList.add('with-file-thumbnail');
      window.MessengerFileThumbnails?.attach(control, file, read);
      control.addEventListener('click', () => preview.open(file, control, {beginDialog, read, save, authError}));
    } else control.addEventListener('click', async () => {
      control.disabled = true;
      try { await save(); } catch (error) { notify(error.message); }
      finally { control.disabled = false; }
    });
  }
  function restoreDraft(form) {
    form.elements.author.value = 'staff';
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
    $('feed-nav').setAttribute('aria-expanded', String(open));
    if (open) $('nav-close').focus();
    else if (timeline) requestAnimationFrame(markRead);
  }
  function select(c, options = {}) {
    if (c && !isChannel(c) && !options.root) {
      if (options.history !== 'replace') { closeDialog(); return; }
      c = safeChannel();
    }
    const listView = canOpenFeed(options.feed) ? options.feed : null;
    if (!listView || !inFeed() || feed.mode !== listView) window.MessengerFileThumbnails?.clear();
    if (!listView) feed?.hide();
    navigationTicket++;
    window.ConversationTabs?.messages();
    window.MessengerSocial?.dismiss();
    closeDialog(); setNav(false);
    active = c; threadId = options.root || null;
    timeline = c && !listView ? makeView(c.id, null) : null;
    discussion = c && threadId ? makeView(c.id, threadId) : null;
    openTarget = options.target || null;
    $('thread').hidden = !discussion;
    if (timeline) {
      timeline.fromSearch = Boolean(openTarget);
      timeline.unreadStart = c.first_unread_id || null;
    }
    if (listView) feed.show(threadId, listView, openTarget);
    renderSidebar(); updateHeader();
    restoreDraft(channelForm); restoreDraft(replyForm);
    if (listView) $('messages').replaceChildren();
    else $('messages').replaceChildren(el('p', 'list-notice', c ? '대화를 불러오는 중…' : '아직 참여 중인 채널이 없습니다.'));
    $('replies').replaceChildren();
    writeUrl(options.history === undefined ? 'push' : options.history);
    if (timeline) void loadPage(timeline);
    if (discussion) {
      void loadPage(discussion);
      if (listView) (options.compose && !replyForm.hidden ? replyForm.elements.body : $('thread-close')).focus({preventScroll:true});
    }
  }
  function openThread(id, target = null) {
    if (!active) return;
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
  function closeThread(mode) {
    const history = mode === 'replace' ? 'replace' : 'push';
    window.MessengerSocial?.dismiss();
    threadId = discussion = openTarget = null;
    $('thread').hidden = true; $('replies').replaceChildren(); restoreDraft(replyForm);
    window.MessengerDelivery?.refresh();
    if (timeline) timeline.fromSearch = false;
    if (inFeed()) { feed.show(null); writeUrl(history); return; }
    if (active && !isChannel(active)) { select(safeChannel(), {history:'replace'}); return; }
    writeUrl(history); $('messages').focus({ preventScroll: true }); void markRead();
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
  function messageNode(row, root = false, showReply = false, feedRoom = null) {
    const room = feedRoom || active;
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
    if (row.attachment_only && (!fileLimits || !row.attachments?.length)) body.textContent = '첨부파일';
    else {
      const appendText = (parent, text) => {
        if (text.includes('@') && window.MessengerSocial) {
          const run = el('span');
          linkText(run, text); window.MessengerSocial.highlight(run, room?.members || []); parent.append(run);
        } else linkText(parent, text);
      };
      if (window.MessengerFormatting) window.MessengerFormatting.render(body, row.body || '', appendText);
      else appendText(body, row.body || '');
    }
    content.append(meta, body);
    if (visibleMessage(row.forwarded)) window.MessengerSharing?.preview(content,row);
    const channel = room.id, session = staff.sessionMarker, version = loginVersion;
    if (!row.deleted_at && fileLimits && row.attachments?.length) {
      const list = el('ul', 'message-files'); list.setAttribute('aria-label', '첨부 파일');
      for (const file of row.attachments) {
        const item = el('li');
        const control = button('', 'file-download');
        const label = el('span', 'download-label');
        control.append(el('span', 'file-name', file.name), el('span', 'file-size', fileSize(file.size)), label);
        attachFileAction(control, label, file, channel);
        item.append(control);
        window.MessengerVoice?.addPlayer(item, file, () => readFile(file, channel));
        list.append(item);
      }
      content.append(list);
    }
    if (!feedRoom) window.MessengerActions?.attach(meta, row, room);
    if (!row.deleted_at && fullWorkspace && window.MessengerSocial && room.can_post !== false) {
      const reactions = window.MessengerSocial.reactions(row, { onChange: async (emoji, enabled) => {
        try {
          const result = await api(path('reaction', { channel }), { messageId: row.id, emoji, active: enabled });
          if (loginVersion !== version || staff?.sessionMarker !== session) return [];
          feed?.react(row.id, result.reactions, Boolean(feedRoom));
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
    window.MessengerActions?.arrange?.(content);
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
      if (editing && row.id === editingId && messageActionsEnabled && active.can_post !== false &&
          window.MessengerActions.canEditRow(row)) return editing;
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
    if (view.root && inFeed()) feed.update(view, features.notificationPreferences);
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
  function removeMessages(ids, source=null) {
    if (!ids.size) return;
    for (const id of ids) removedMessages.add(id);
    const closed = discussion && ids.has(discussion.root);
    for (const view of [timeline, discussion]) {
      if (!view) continue;
      const lost = [view.parent, ...view.rows].filter(row => row && (!visibleMessage(row) || (view.root && closed)));
      if (!lost.length) continue;
      for (const row of lost) {
        for (const file of row.attachments || []) window.MessengerFilePreview?.unavailable(file.id);
      }
      if (view === source || (view.root && closed)) continue;
      view.rows = view.rows.filter(visibleMessage);
      if (ids.has(view.cursor)) view.cursor = view.rows[0]?.id || null;
      view.changeVersion = (view.changeVersion || 0) + 1;
      if (view.ready) renderView(view);
    }
    feed?.removeMessages?.(ids);
    for (const element of document.querySelectorAll('[data-source-message]')) {
      if (!isRemoved(element.dataset.sourceMessage,element.dataset.sourceRoot)) continue;
      if (element.matches('.sharing-origin,.message-change-form')) closeDialog();
      else (element.closest('.conversation-pin') || element).remove();
    }
    if (closed) closeThread('replace');
    else if (ids.has(openTarget)) openTarget=null;
  }
  function messageChanged(id, revision, patch) {
    if (patch.deleted_at) {
      removeMessages(new Set([id]));
      if (patch.parent_id && timeline) {
        const root = timeline.rows.find(row=>row.id===patch.parent_id);
        if (root?.replies) { root.replies--; renderView(timeline); }
      }
      return;
    }
    const update = { body: patch.body, attachment_only: patch.attachment_only, edited_at: patch.edited_at || new Date().toISOString() };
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
    const activity = active?.latest_unseen_reply || null;
    if (historyButton) historyButton.disabled = true;
    try {
      const data = await api(path('messages', { channel: view.channel, parent: view.root, before: older ? view.cursor : null }));
      if (!isCurrent(view)) return;
      if (view.changeVersion !== changeVersion) { view.replay = true; return; }
      if (view.root && (!visibleMessage(data.root) || data.root.id!==view.root)) {
        removeMessages(new Set([view.root])); return;
      }
      const first = !view.ready;
      const incomingIds = new Set(data.messages.map(m => m.id));
      const overlap = view.rows.findIndex(m => incomingIds.has(m.id));
      const deleted = new Set(data.messages.filter(row=>row.deleted_at).map(row=>row.id));
      let rows = data.messages;
      let cursor = data.nextCursor || null;
      if (older) {
        const existingIds = new Set(view.rows.map(m => m.id));
        rows = [...data.messages.filter(m => !existingIds.has(m.id)), ...view.rows];
      } else {
        // Only infer disappearance in the range returned by this refresh.
        // A non-overlapping page has a gap, so its cursor must remain available.
        if (cursor && overlap >= 0) {
          rows = [...view.rows.slice(0, overlap), ...data.messages];
          cursor = view.cursor;
        }
        if (!data.nextCursor || overlap >= 0) {
          const start = data.nextCursor ? overlap : 0;
          for (const row of view.rows.slice(start)) if (!incomingIds.has(row.id)) deleted.add(row.id);
        }
      }
      removeMessages(deleted,view);
      rows=rows.filter(visibleMessage);
      if (deleted.has(cursor) && rows.length) cursor=rows[0].id;
      const changed = first || view.failed || view.cursor !== cursor || JSON.stringify([view.parent, view.rows]) !== JSON.stringify([data.root || null, rows]);
      if (!older && !view.root) view.activity = activity;
      view.cursor = cursor; view.parent = data.root || null; view.rows = rows; view.ready = true; view.failed = false;
      if (changed) renderView(view, older ? 'older' : first ? 'first' : '');
      if (!view.root) void markRead();
      else if (features.notificationPreferences) void markRepliesRead();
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
        if (view.root) {
          if (e.status===404) removeMessages(new Set([view.root]));
          else closeThread('replace');
        }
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

  async function refreshReadState(version) {
    const roster = await api('channels');
    if (version === loginVersion && staff?.sessionMarker === roster.staff.sessionMarker) applyRoster(roster);
  }
  async function markRepliesRead() {
    const view = discussion, holder = $('replies');
    if (!features.notificationPreferences || !staff || !view?.ready || openTarget || dialog.open ||
        document.hidden || !document.hasFocus() || !holder.clientHeight ||
        holder.scrollHeight - holder.scrollTop - holder.clientHeight > 24) return;
    const latest = view.rows.at(-1);
    if (!latest || view.reading || view.acknowledged === latest.id) return;
    const version = loginVersion;
    view.reading = true;
    try {
      await api(path('read',{channel:view.channel}),{parentId:view.root,messageId:latest.id});
      if (version !== loginVersion) return;
      view.acknowledged = latest.id;
      feed?.acknowledge(view.channel, view.root, latest.created_at);
      if (channels.some(c=>c.id===view.channel && c.unread_replies)) {
        await refreshReadState(version);
      }
    } catch (error) {
      if (version === loginVersion) authError(error);
    } finally {
      view.reading = false;
      if (discussion === view && view.rows.at(-1)?.id !== latest.id) void markRepliesRead();
    }
  }
  function clearDivider(view, through) {
    if (timeline !== view || view.rows.at(-1)?.id !== through) return;
    view.unreadStart = null;
    $('messages').querySelector('.unread-divider')?.remove();
  }
  async function markRead() {
    const view = timeline;
    if (!fullWorkspace || !staff || !view?.ready || view.fromSearch || document.hidden || !document.hasFocus() || dialog.open) return;
    if (mobileLayout.matches && (discussion || $('workspace').dataset.nav === 'open')) return;
    const holder = $('messages');
    if (!holder.clientHeight || holder.scrollHeight - holder.scrollTop - holder.clientHeight > 24) return;
    const last = view.rows.at(-1);
    if (!last || view.reading) return;
    const activity = view.activity, confirmed = readMessages.get(view.channel);
    if (confirmed?.id === last.id && (!activity || confirmed.activity === activity)) {
      clearDivider(view, last.id);
      return;
    }
    const version = loginVersion;
    view.reading = true;
    try {
      const receipt = {messageId:last.id};
      if (activity) receipt.activityId = activity;
      await api(path('read', {channel:view.channel}), receipt);
      if (version !== loginVersion) return;
      readMessages.set(view.channel, {id:last.id, activity});
      clearDivider(view, last.id);
      if (channels.some(c=>c.id===view.channel && channelUnread(c))) {
        await refreshReadState(version);
      }
    } catch (error) {
      if (version === loginVersion) authError(error);
    } finally {
      view.reading = false;
      if (timeline === view && (view.rows.at(-1)?.id !== last.id || view.activity !== activity)) void markRead();
    }
  }

  function setConnection(connected) {
    const status = $('connection');
    if (!status) return;
    status.textContent = connected ? '' : '연결을 다시 시도하고 있습니다.';
    status.dataset.state = connected ? 'online' : 'offline';
  }
  function sync() {
    if (!staff || signingOut || document.hidden || !$('boot').hidden) return;
    if (!polling) polling = syncWorkspace().finally(() => { polling = null; });
    return polling;
  }
  async function syncWorkspace() {
    const version = loginVersion;
    try {
      const roster = await api('channels');
      if (!staff || version !== loginVersion) return;
      if (roster.staff.sessionMarker !== staff.sessionMarker) {
        feed?.hide(); closeDialog(); drafts.clear(); fileDrafts.clear(); deliveries.clear(); readMessages.clear(); active = threadId = timeline = discussion = null;
        applyRoster(roster); navigateFromUrl(); return;
      }
      applyRoster(roster); setConnection(true);
      if (inFeed()) void feed.refresh();
      if (!inFeed() && !active && channels.some(isChannel)) select(channels.find(isChannel), { history: 'replace' });
      else await Promise.all([loadPage(timeline), loadPage(discussion), window.ConversationTabs?.refresh()]);
    } catch (e) {
      if (version !== loginVersion || !staff || authError(e)) return;
      setConnection(false);
    }
  }

  const refreshControls = [$('workspace-refresh'), $('thread-refresh')];
  async function refreshWorkspace() {
    if (!staff || signingOut || dialog.open || refreshControls[0].disabled) return;
    if (!navigator.onLine) { notify('인터넷 연결을 확인한 뒤 다시 시도해 주세요.'); return; }
    const version = loginVersion;
    for (const control of refreshControls) { control.disabled = true; control.setAttribute('aria-busy','true'); }
    try {
      // A page reload picks up new releases. Files and open editors, unlike
      // synced message drafts, are held only in memory and cannot be restored.
      const saved = features.privateDrafts && window.MessengerDrafts
        ? await window.MessengerDrafts.flushAll() : drafts.size === 0;
      if (!staff || version !== loginVersion || signingOut || dialog.open) return;
      if (!saved || fileDrafts.size || [...deliveries.values()].some(d => d.sending) ||
          document.querySelector('.message-inline-editor') || window.ChannelWork?.hasDrafts?.()) {
        await Promise.all([sync(), inFeed() && feed.refresh(true)]);
        if (version === loginVersion && staff) notify($('connection').dataset.state === 'offline'
          ? '연결을 확인해 주세요. 작성 중인 내용은 유지했습니다.'
          : '작성 중인 내용을 유지하고 대화와 채널을 새로고침했습니다.');
        return;
      }
      const tab = $('conversation-tabs').querySelector('[aria-selected="true"]')?.dataset.view;
      if (tab && tab !== 'messages') history.replaceState({erpTab:tab}, '', location.href);
      location.reload();
    } catch {
      if (version === loginVersion && staff) notify('새로고침하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      for (const control of refreshControls) { control.disabled = false; control.removeAttribute('aria-busy'); }
    }
  }
  for (const control of refreshControls) control.addEventListener('click', refreshWorkspace);

  function beginDialog(title) {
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
      window.MessengerTeamDirectory?.attachPresence?.(item, person);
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
    if (!staff || !fullWorkspace || person.id===reloId) return;
    const existing = channels.find(c => !c.archived_at && directRecipient(c)?.id === person.id);
    if (existing) { select(existing); return; }
    const ticket = ++navigationTicket, version = loginVersion;
    const current = () => staff && loginVersion === version && ticket === navigationTicket;
    try {
      const { id } = await api('channels', { kind: 'direct', members: [person.id] });
      if (current()) await enterCreated(id, { current });
    } catch (error) { if (current() && !authError(error)) notify(error.message); }
  }
  function createDirect() {
    if (!fullWorkspace) return;
    if (features.sharing && window.MessengerSharing) {
      return window.MessengerSharing.groupDialog(directContacts, new Set([staff.id]));
    }
    const modal = beginDialog('새 개인 메시지');
    const filter = input('search', 100);
    filter.placeholder = '이름으로 찾기';
    const choices = el('div', 'picker-list');
    choices.dataset.directContacts='';
    const errorBox = el('p', 'dialog-error'); errorBox.setAttribute('role', 'alert');
    let opening = false;
    function draw() {
      const people = directContacts();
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
        choice.append(avatar(person.name), el('span', '', person.name));
        window.MessengerTeamDirectory?.attachPresence?.(choice, person);
        return choice;
      }));
      if (!matches.length) choices.append(el('p', 'list-notice', people.length ? '일치하는 팀원이 없습니다.' : '개인 메시지를 보낼 다른 승인 팀원이 없습니다.'));
    }
    modal.body.append(field('받는 사람', filter), choices, errorBox);
    choices.addEventListener('contactschange',draw);
    filter.addEventListener('input', draw); draw(); filter.focus();
  }
  function safeChannel() {
    return channels.find(c => isChannel(c) && c.kind === 'announcement') || channels.find(isChannel) || null;
  }
  function discardChannelData(id) {
    feed?.discard(id);
    for (const store of [drafts,fileDrafts,deliveries]) {
      for (const key of store.keys()) if (key.startsWith(id+'/')) store.delete(key);
    }
    readMessages.delete(id);
    window.MessengerDrafts?.forgetChannel?.(id);
    window.ChannelWork?.forgetChannel?.(id);
  }
  function removeChannel(id) {
    appliedRoster = ++rosterRequest;
    channels = channels.filter(c => c.id !== id);
    discardChannelData(id);
    renderSidebar();
    if (active?.id === id) select(safeChannel(), {history:'replace'});
  }
  function mountChannelLifecycle(channel, modal, container, selfOnly, action, onBack) {
    if (!features.channelLifecycle || !window.MessengerLifecycle) return;
    return window.MessengerLifecycle.mount(container,{
      channel,staffId:staff.id,selfOnly,action,onBack,
      isCurrent:()=>modal.current() && (selfOnly || canManageNavigation()),
      request:data=>api(path('channel-lifecycle',{channel:channel.id}),data),
      onChanged:async(result, change)=>{
        if (change==='archive') notify('채널을 보관했습니다.');
        if (change==='unarchive') notify('채널 보관을 해제했습니다.');
        const roster=await api('channels');
        if (!modal.current()) return;
        applyRoster(roster);
        if (modal.current()) closeDialog();
      }
    });
  }
  function manageLifecycle(room, action) {
    if (!canManageNavigation() || !features.channelLifecycle) return;
    const current=channels.find(channel=>channel.id===room.id);
    if (!current || Boolean(current.archived_at)!==Boolean(room.archived_at)) return;
    const modal=beginDialog(action==='archive'?'채널 보관':action==='unarchive'?'보관 해제':'참여자 관리');
    modal.body.append(el('strong','channel-display-name',current.name));
    const onBack=()=>window.MessengerNavigationAdmin.open(current);
    void mountChannelLifecycle(current,modal,modal.body,false,action,onBack);
    if (!action) modal.body.append(button('채널 관리로 돌아가기','secondary',onBack));
  }
  function canPurge() {
    return staff?.canManageStaff===true && features.deletedMessages===true && Boolean(window.MessengerGovernance?.deleted);
  }
  function openDeleted(channel) {
    if (!channel || !canPurge() || !channels.some(c=>c.id===channel.id)) return;
    const marker=staff.sessionMarker;
    window.MessengerGovernance.deleted({api,path,beginDialog,notify,authError,channel,
      canManage:()=>marker===staff?.sessionMarker && canPurge() && channels.some(c=>c.id===channel.id)});
  }
  function details() {
    if (!active || !fullWorkspace) return;
    const channel = active;
    const modal = beginDialog(channel.kind === 'direct' ? channel.name : '채널 정보');
    const properties = el('div','channel-properties');
    if (channel.kind !== 'direct') properties.append(el('strong','channel-display-name',channel.name));
    modal.body.append(properties);
    void mountChannelLifecycle(channel,modal,properties,true);
    if (canManageNavigation() && channel.kind !== 'direct') {
      properties.append(button('채널 관리','secondary',() => window.MessengerNavigationAdmin.open(channel)));
    }
    if (features.delivery && window.MessengerDelivery && isChannel(channel) && !channel.archived_at) {
      properties.append(button('채널 알림 설정','secondary',() => window.MessengerDelivery.preferences(false,channel)));
    }
    if (canPurge()) properties.append(button('삭제한 메시지','secondary',() => openDeleted(channel)));
    if (features.personalWorkspace) properties.append(button('즐겨찾기·개인 섹션','secondary',() => window.PersonalWorkspace.room(channel)));
    if (features.governance && staff.canManageStaff && channel.kind !== 'direct') {
      properties.append(button('사건 기록 관리','secondary',() => window.MessengerGovernance.open({api,path,beginDialog,notify,getChannel:() => active,authError})));
    }
    if (features.workflows && window.MessengerWorkflows) {
      properties.append(button('워크플로', 'secondary', () => window.MessengerWorkflows.open({
        api,path,beginDialog,notify,getChannel:() => active,authError
      })));
    }
    if (channel.kind === 'case' && !channel.nav_id) {
      const next=el('textarea'); next.maxLength=500; next.rows=3; next.value=channel.next_action || '';
      const status=el('select');
      // Moving between active and closed lists is a channel-management operation.
      const choices=channel.case_phase ? statuses.filter(value=>(channel.case_phase==='closed')===(value==='종결')) : statuses;
      for (const value of choices) status.append(new Option(value,value));
      status.value=channel.status || choices[0];
      const editable=channel.can_post !== false && !channel.archived_at;
      const content=editable ? modalForm({...modal,body:properties},'저장',async()=>{
        const statusValue=status.value, latest=channels.find(c=>c.id===channel.id);
        if (!latest || latest.case_phase!==channel.case_phase) throw new Error('사건 목록이 변경되었습니다. 채널 정보를 다시 열어 주세요.');
        await api(path('channel-info',{channel:channel.id}),{status:statusValue,next_action:next.value.trim()});
        const roster=await api('channels');
        if (!modal.current()) return;
        applyRoster(roster); closeDialog(); notify('채널 정보를 저장했습니다.');
      }) : properties;
      status.disabled=!editable || choices.length===1; next.readOnly=!editable;
      content.append(field('진행 상태',status),field('후속 업무',next));
    }
    properties.append(el('h3','field-label','참여자'),peopleList(channel.members || []));
  }
  function manageStaff() {
    if (!fullWorkspace || !staff?.canManageStaff) return;
    const modal = beginDialog('팀원 관리');
    const mounted = window.MessengerTeamDirectory?.mount(modal);
    if (!mounted) modal.body.append(el('h3', 'field-label', '승인된 팀원'), peopleList(directory));
    const approval = el('details', 'directory-approval');
    approval.append(el('summary', '', '팀원 추가'));
    approval.open = !mounted;
    modal.body.append(approval);
    const name = input('text', 80, true), email = input('email', 254, true), subject = input('text', 255);
    name.autocomplete = email.autocomplete = subject.autocomplete = 'off';
    subject.pattern = '[0-9]+';
    const content = modalForm({...modal,body:approval}, '접속 승인', async () => {
      if (!modal.current() || !staff?.canManageStaff) return;
      if (!name.value.trim()) throw new Error('표시 이름을 입력해 주세요.');
      const data = { email: email.value.trim(), name: name.value.trim() };
      if (subject.value.trim()) data.google_subject = subject.value.trim();
      await api('staff', data);
      const roster = await api('channels');
      if (!modal.current()) return;
      applyRoster(roster); closeDialog(); notify('팀원의 로연 ERP 접속을 승인했습니다.');
    });
    content.append(field('표시 이름', name), field('Google 계정 이메일', email));
    const advanced = el('details', 'advanced');
    advanced.append(el('summary', '', 'Google 계정 식별자 지정'), field('Google 계정 식별자 (숫자)', subject),
      el('p', 'field-note', 'Gmail 또는 Google Workspace에서 관리하지 않는 이메일은 검증된 Google 계정 식별자가 필요합니다.'));
    content.append(advanced);
    if (!mounted) name.focus();
  }
  function resultButton(message) {
    const channel = channels.find(c => c.id === message.channel_id);
    const result = button('', 'picker-item search-result', () => {
      if (channel) select(channel, { root: message.root_id || message.parent_id || message.id, target: message.id });
    });
    result.dataset.sourceMessage=message.id;
    result.dataset.sourceRoot=message.root_id || message.parent_id || message.id;
    if (!visibleMessage(message)) {result.hidden=true;return result;}
    const channelLabel = (channel?.kind === 'direct' ? '' : '# ') + (channel?.name || message.channel_name || '');
    const posted = new Date(message.last_activity_at || message.created_at);
    result.append(el('strong', 'result-meta', channelLabel + ' · ' + (message.author_name || '팀원')),
      el('span', 'result-body', window.MessengerRichText.plainText(message.body) || message.attachments?.map(file => file.name).join(', ') || '첨부 파일'),
      el('span', 'result-meta', dayFormat.format(posted)));
    return result;
  }
  function searchDialog() {
    if (fullWorkspace && features.advancedSearch && window.MessengerAdvancedSearch) {
      return window.MessengerAdvancedSearch.open({api,path,beginDialog,resultButton,channels:channels.filter(isChannel),select,authError});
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
      const matching = channels.filter(c => isChannel(c) && c.name.toLocaleLowerCase().includes(value.toLocaleLowerCase())).slice(0, 8);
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
    const authorControl = form.elements.author;
    authorControl.addEventListener('change', () => updateComposerAuthor(form));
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
      const author = authorControl.value;
      if (author === 'relo' && !canSendAsRelo(form, active, parent)) {
        updateComposerAuthor(form);
        return;
      }
      const previous = deliveries.get(key);
      const sameRequest = previous?.body === body && previous.files === files && previous.author === author;
      const delivery = { body, files, author, id: sameRequest ? previous.id : crypto.randomUUID(), sending: true };
      deliveries.set(key, delivery); renderFiles(form);
      form.querySelector('[role=alert]').textContent = '';
      let draftToken, draftAcknowledged = false, acknowledgedDraft;
      try {
        const payload = { body, author };
        draftToken = await window.MessengerDrafts?.prepare(key, rawText);
        if (version !== loginVersion || staff?.sessionMarker !== session) return;
        if (draftToken?.version !== undefined) payload.draft_version = draftToken.version;
        if (fullWorkspace) payload.request_id = delivery.id;
        if (files?.length) {
          payload.attachments = await Promise.all(files.map(encodeFile));
          if (!fileLimits || version !== loginVersion || staff?.sessionMarker !== session) throw new Error('세션이 변경되었습니다. 파일을 다시 선택해 주세요.');
          if (!channels.some(c => c.id === channel && c.can_post !== false)) throw new Error('대화에 파일을 보낼 권한이 없습니다.');
        }
        if (author === 'relo' && !canSendAsRelo(form, channels.find(room => room.id === channel), parent)) {
          throw Object.assign(new Error('Relo로 보낼 권한이 없습니다.'), {status:403});
        }
        const sent = await api(path('messages', { channel, parent }), payload);
        if (!sent.id) throw new Error('메시지 전송을 확인할 수 없습니다. 다시 시도해 주세요.');
        if (!staff || version !== loginVersion || staff.sessionMarker !== session) return;
        draftAcknowledged = true; acknowledgedDraft = sent.draft;
        if (drafts.get(key)?.trim() === body) drafts.delete(key);
        if (fileDrafts.get(key) === files) fileDrafts.delete(key);
        deliveries.delete(key);
        if (key === draftKey(form)) {
          if (editor.value.trim() === body) editor.value = '';
          authorControl.value = 'staff';
        }
        if (active?.id === channel) {
          if (parent && threadId === parent) void loadPage(discussion);
          void loadPage(timeline);
        }
      } catch (e) {
        if (version !== loginVersion || session !== staff?.sessionMarker || authError(e)) return;
        delivery.sending = false;
        if (key === draftKey(form)) {
          const denied = author === 'relo' && (e.status === 403 || e.status === 404);
          if (denied) authorControl.value = 'staff';
          form.querySelector('[role=alert]').textContent = denied ? e.message+' 작성자를 내 이름으로 변경했습니다.' : e.message;
        }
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
  $('new-direct').addEventListener('click', createDirect);
  $('manage-members').addEventListener('click', manageStaff);
  $('channel-details').addEventListener('click', details);
  $('search-open').addEventListener('click', searchDialog);
  feed?.init({
    read: async (route, signal) => (await request(route, undefined, {}, false, signal)).payload,
    api, path, el, button, authError, notify, sync, messageNode, visibleMessage,
    getChannel: id => channels.find(room => room.id === id),
    personalized: () => Boolean(features.personalWorkspace),
    open: (room, root, compose, target) => select(room, {root, feed:feed.mode, compose, target}),
    original: (room, root, target) => select(room, {root, target})
  });
  for (const [id,view] of Object.entries(feed?.navigation || {})) {
    $(id).setAttribute('aria-controls','thread-feed');
    $(id).addEventListener('click', () => {
      if (canOpenFeed(view)) select(active && isChannel(active) ? active : safeChannel(), {feed:view});
    });
  }
  $('feed-nav').addEventListener('click', () => setNav(true));
  $('nav-open').addEventListener('click', () => setNav(true));
  $('nav-close').addEventListener('click', () => setNav(false));
  $('nav-shade').addEventListener('click', () => setNav(false));
  $('unread-replies').addEventListener('click', () => {
    if (!active?.unread_root) return;
    window.ConversationTabs?.messages();
    openThread(active.unread_root, active.unread_reply);
  });
  $('replies').addEventListener('scroll', markRepliesRead, {passive:true});
  window.addEventListener('focus', markRepliesRead);
  $('thread-close').addEventListener('click', closeThread);
  $('thread-link').addEventListener('click', async () => {
    const url = new URL(location.href);
    url.searchParams.delete('view');
    try { await navigator.clipboard.writeText(url.href); notify('스레드 링크를 복사했습니다.'); }
    catch { notify('주소창에서 스레드 링크를 복사해 주세요.'); }
  });
  $('sign-out').addEventListener('click', async () => {
    if (signingOut || !staff) return;
    signingOut = explicitLogout = true;
    ++loginVersion;
    const forgotten = forgetSession('out');
    showBoot('로그아웃하고 있습니다.');
    window.MessengerVoice?.closePlayer();
    window.google?.accounts?.id?.disableAutoSelect();
    removePrivateLink();
    try {
      const [drafts] = await Promise.allSettled([window.MessengerDrafts?.flushAll(), window.MessengerPush?.signOut()]);
      const [, revoked] = await Promise.allSettled([forgotten, request('sign-out', {})]);
      const notice = deviceNotice();
      if (notice.startsWith('active:') && !notice.endsWith(':' + deviceId)) {
        signingOut = false; void startSession(); return;
      }
      const saved = drafts.status === 'fulfilled' && drafts.value !== false;
      const message = revoked.status === 'rejected'
        ? '이 기기에서 로그아웃했습니다. 서버에서 세션 종료를 확인하지 못했습니다.'
        : saved ? '' : '로그아웃했습니다. 동기화가 끝나지 않은 초안은 이 기기에서 지웠습니다.';
      void showLogin(message);
    } finally { signingOut = false; }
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
  dialog.addEventListener('close', () => { void markRead(); void markRepliesRead(); });
  window.addEventListener('focus', markRead);
  setInterval(sync, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync(); });
  function reconnect() {
    if (!$('boot').hidden && !$('boot-retry').hidden && !signingOut) void startSession();
    else void sync();
  }
  $('boot-retry').addEventListener('click', reconnect);
  $('boot-login')?.addEventListener('click', () => {
    explicitLogout = true;
    void showLogin();
  });
  window.addEventListener('online', reconnect);
  window.addEventListener('pagehide', event => {
    if (dialog.classList.contains('file-preview-dialog')) closeDialog();
    window.MessengerFileThumbnails?.clear();
    if (event.persisted) showBoot('로그인 상태를 확인하고 있습니다.');
  });
  window.addEventListener('pageshow', event => { if (event.persisted) startSession(); });
  window.addEventListener('offline', () => setConnection(false));
  function openOriginal(channelId,root,target) {
    const destination = channels.find(c => c.id === channelId);
    if (destination) select(destination,{root,target});
  }
  window.MessengerNavigationAdmin?.init({api,path,beginDialog,closeDialog,notify,authError,
    getSession:()=>staff?.sessionMarker,getChannels:()=>channels,getPeople:()=>directory,
    getActive:()=>inFeed()?null:active,getStaffId:()=>staff?.id,isChannel,canNotify:()=>features.delivery===true,
    canOpen:canManageNavigation,canManage:canManageNavigation,canInvite:()=>features.channelInvites===true,
    getDefaultMembers:()=>features.defaultChannelMembers||[],removeChannel,manageLifecycle,canPurge,openDeleted,canOrderCases:()=>features.caseOrder===true,
    canManageLifecycle:()=>features.channelLifecycle===true,
    refresh:async()=>{const session=staff?.sessionMarker,roster=await api('channels');if(session&&session===staff?.sessionMarker)applyRoster(roster);},
    openChannel:room=>{const current=channels.find(c=>c.id===room?.id);if(current)select(current);}
  });
  window.MessengerPush?.init({api,path,beginDialog,closeDialog,notify,authError,isRemoved,
    getContext:() => ({session:staff?.sessionMarker,enabled:features.pushNotifications === true}),
    openMessage:(channelId,messageId,parentId) => openOriginal(channelId,parentId || messageId,messageId)
  });
  window.MessengerTeamDirectory?.init({api,path,beginDialog,getSession:()=>staff?.sessionMarker,getPeople:()=>directory,startDirect,notify,authError});
  window.PersonalWorkspace?.init({api,path,beginDialog,closeDialog,getSession:()=>staff?.sessionMarker,getChannels:()=>channels.filter(isChannel),
    openKey:(channelId,root)=>openOriginal(channelId,root,root),notify,authError});
  $('notification-settings').addEventListener('click', () => window.MessengerDelivery?.preferences(true));
  $('notification-inbox').addEventListener('click', () => window.MessengerPush?.inbox());
  $('personal-open').addEventListener('click',() => window.PersonalWorkspace?.show());
  window.MessengerSharing?.init({api,beginDialog,closeDialog,getSession:() => staff?.sessionMarker,
    getChannels:() => channels.filter(isChannel),getPeople:directContacts,directRecipient,
    enterCreated,openOriginal,notify,authError});
  window.MessengerDelivery?.init({api,path,beginDialog,notify,authError,
    getChannels:()=>channels.filter(c=>!c.archived_at && isChannel(c) && (c.kind==='direct' ||
      !features.editableNavigation || c.nav_visible===true || (!c.nav_id && c.case_phase))),
    getContext:form=>({session:staff?.sessionMarker,staffId:staff?.id,channel:active?.id,parent:form===replyForm?threadId:null,inFeed:inFeed(),enabled:features.delivery===true}),
    openMessage:(channelId,messageId,parentId)=>openOriginal(channelId,parentId||messageId,messageId)
  });
  window.MessengerWorkItems?.init({api,path,authError,notify,beginDialog,closeDialog,linkText,
    enabled:() => features.workItems === true});
  window.MessengerActions?.init({api, path, beginDialog, closeDialog, resultButton, notify, sync, refreshView, messageChanged, getChannel: () => active, getSession: () => staff?.sessionMarker, authError});
  function formForDraft(key) { return [channelForm, replyForm].find(form => draftKey(form) === key); }
  window.MessengerDrafts?.init({api,path,beginDialog,closeDialog,authError,formFor:formForDraft,
    read: async (route, signal) => (await request(route, undefined, {}, false, signal)).payload,
    isFolder: id => channels.some(c => c.id === id && !isChannel(c)),
    channelKind: id => channels.find(c => c.id === id)?.kind,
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
  window.ConversationTabs?.init({api, path, attachFileAction, fileSize, resultButton, authError, openThread, linkText, notify, beginDialog, closeDialog});
  window.MessengerVoice?.init({beginDialog,authError});
  startSession();
})();
