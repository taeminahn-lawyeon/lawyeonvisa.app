// Only served by the loopback Chrome regression test. No production identity or requests.
(() => {
  const scenario = window.qaScenario;
  const channel = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
  const thread = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
  const query = '?channel=' + channel + '&thread=' + thread;
  const person = {id:'qa', name:'Test member', sessionMarker:'fixture-session'};
  const room = {id:channel, kind:'case', name:'Test channel', can_post:true, members:[person]};
  const root = {id:thread, body:'Test thread', author_name:person.name, author_id:person.id,
    created_at:'2026-12-10T00:00:00Z', display_author:'staff', replies:0, attachments:[]};
  const preview = scenario === 'attachments' ? attachmentFixture(window.qaSamples, room, root) : null;
  const feed = scenario === 'threads' ? threadFeedFixture(room, root) :
    scenario === 'inbox' ? inboxBrowserFixture(person, room, root) :
    scenario === 'formatting' ? formattingBrowserFixture(room, root) :
    scenario === 'relo-edit' ? reloEditBrowserFixture(person, room, root) :
    scenario.startsWith('channel-author') ? channelAuthorBrowserFixture(person, room, root, scenario) : null;
  const credential = 'qa-google-only', session = 'qa-messenger-only';
  const nativeFetch = window.fetch.bind(window);
  const phaseKey = 'qa.browser.phase';
  const phase = sessionStorage.getItem(phaseKey);
  let releaseRestore;
  const pendingRestore = scenario === 'mobile' && phase === 'mobile-restore'
    ? new Promise(resolve => { releaseRestore = resolve; }) : null;
  const peer = location.hash === '#second-tab';
  let offline = scenario === 'offline-and-sign-out' && !peer;
  let googleButtons = 0, challenges = 0, rosterChecks = 0, signOuts = 0, prompts = 0;
  if (scenario === 'legacy') sessionStorage.setItem('lawyeon.team.session.v1', session);

  window.google = {accounts:{id:{
    initialize(options) { this.login = () => options.callback({credential}); },
    renderButton(container) {
      googleButtons++;
      const button = document.createElement('button');
      button.id = 'qa-google';
      button.onclick = this.login;
      container.append(button);
    },
    prompt() { prompts++; },
    disableAutoSelect() {}
  }}};

  window.fetch = async (url, options = {}) => {
    const target = new URL(url, location.href);
    if (target.origin === location.origin) return nativeFetch(url, options);
    if (!target.pathname.startsWith('/functions/v1/lawyeon-messenger/')) throw Error('Unexpected external request');
    const route = target.pathname.split('/').pop();
    if (route === 'sign-in' && !options.method) {
      challenges++;
      return Response.json({clientId:'qa', nonce:'qa'}, {headers:{'x-messenger-challenge':'fixture-challenge'}});
    }
    if (route === 'sign-in' && JSON.parse(options.body).credential === credential) {
      return Response.json({ok:true}, {headers:{'x-messenger-session':session}});
    }
    if (new Headers(options.headers).get('Authorization') !== 'Bearer ' + session) {
      return Response.json({error:'No valid session'}, {status:401});
    }
    if (route === 'channels') {
      rosterChecks++;
      if (pendingRestore) await pendingRestore;
      if (offline) throw new TypeError('Failed to fetch');
      if (phase === 'deny') return Response.json({error:'Session denied'}, {status:scenario === 'expired' ? 401 : 403});
      if (feed && options.method === 'POST') {
        const response = feed.response(route, target.searchParams, options);
        if (response) return response;
      }
      if (feed) return Response.json({staff:person, directory:[person], ...feed.roster});
      return Response.json({staff:person, directory:[person], channels:[room], capabilities:preview
        ? {conversationFiles:true, attachments:{max_files:4, max_total_bytes:10485760}} : {}});
    }
    if (feed) {
      const response = feed.response(route, target.searchParams, options);
      if (response) return response;
    }
    if (preview) {
      const response = await preview.response(route, target);
      if (response) return response;
    }
    if (route === 'sign-out') signOuts++;
    if (route === 'messages') return Response.json(target.searchParams.has('parent')
      ? {root, messages:[]} : {root:null, messages:[root]});
    return Response.json({ok:true});
  };

  const byId = id => document.getElementById(id);
  async function until(predicate, diagnosis) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(diagnosis);
  }
  function check(ok, diagnosis) { if (!ok) throw Error(diagnosis); }
  async function signedIn() {
    await until(() => !byId('workspace').hidden && !byId('thread').hidden
      && byId('channel-title').textContent === room.name
      && byId('replies').textContent.includes(root.body), 'Authorized channel and thread did not load');
    check(document.querySelector('.rail-brand strong').textContent === '로연 ERP', 'Workspace name is stale');
    check(byId('search-open').querySelector('span').textContent === '로연 ERP에서 검색', 'Search uses a stale workspace name');
    check(document.title === room.name + ' · 로연 ERP', 'Channel window title is stale');
    check(location.search === query, 'Private deep link changed');
    check(rosterChecks > 0, 'Restored private workspace without verifying roster');
    for (const storage of [localStorage, sessionStorage]) {
      check(!Object.values(storage).includes(session), 'Bearer was left in plaintext Web Storage');
    }
  }
  function noGoogle() {
    check(!googleButtons && !challenges && !prompts, 'Existing session initiated Google sign-in');
  }
  async function signedOut() {
    await until(() => byId('qa-google') && byId('workspace').hidden, 'Google sign-in did not appear');
    check(byId('login-title').textContent === '로연 ERP', 'Sign-in heading is stale');
    check(document.title.startsWith('로연 ERP'), 'Sign-in window title is stale');
    check(!byId('channel-title').textContent && !byId('replies').textContent, 'Private conversation was retained');
  }
  async function signIn() {
    await signedOut();
    byId('qa-google').click();
    await signedIn();
  }
  function mobileBrand(selector, launch = false) {
    const name = document.querySelector(selector + (launch ? ' .erp-name' : ' .workspace-name'));
    const title = name.querySelector(launch ? 'b' : 'strong'), subtitle = name.querySelector('span');
    check(title.textContent === (launch ? 'ERP' : '로연 ERP') &&
      subtitle.textContent === (launch ? 'IMMIGRATION LAW CENTER' : '출입국이민법센터'), 'Wrong identity in ' + selector);
    check(document.body.innerText.includes('IMMIGRATION LAW CENTER') === launch, 'Unexpected launch branding in ' + selector);
    check(title.getBoundingClientRect().bottom <= subtitle.getBoundingClientRect().top, 'Identity is not stacked in ' + selector);
    for (const label of [title, subtitle]) {
      const box = label.getBoundingClientRect();
      check(box.width && box.height && box.left >= 0 && box.right <= innerWidth &&
        box.top >= 0 && box.bottom <= innerHeight && getComputedStyle(label).visibility === 'visible',
        'Mobile identity clipped or hidden in ' + selector);
    }
    check(document.documentElement.scrollWidth <= innerWidth, 'Horizontal overflow in ' + selector);
  }
  function reachable(id) {
    const control = byId(id), box = control.getBoundingClientRect();
    check(!control.disabled && control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      'Mobile control is unreachable: ' + id);
  }
  async function damageStoredSession() {
    const request = indexedDB.open('lawyeon.team.device.v2');
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction('session', 'readwrite');
      const store = tx.objectStore('session');
      const current = store.get('current');
      current.onsuccess = () => {
        const record = current.result;
        if (record?.key?.extractable !== false || !record.ciphertext) { tx.abort(); return; }
        store.put({...record, ciphertext:new Uint8Array(1)}, 'current');
      };
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(Error('Expected a protected device credential'));
      });
    } finally { db.close(); }
  }
  function reloadFor(nextPhase) {
    sessionStorage.setItem(phaseKey, nextPhase);
    location.reload();
  }
  // Each tab's mock API accepts the credential independently. The peer must sign out locally.
  async function signOutAcrossTabs() {
    const bus = new BroadcastChannel('qa.private-session.tabs');
    try {
      if (peer) {
        await signedIn();
        noGoogle();
        bus.postMessage('ready');
        await signedOut();
        check(!location.search && prompts === 0, 'Peer retained a deep link or automatically signed in');
        bus.postMessage('signed-out');
        return;
      }
      await until(() => !byId('boot').hidden && !byId('boot-retry').hidden, 'Offline startup lost its retry screen');
      check(byId('workspace').hidden && rosterChecks > 0, 'Offline startup exposed a private conversation');
      noGoogle();
      offline = false;
      byId('boot-retry').click();
      await signedIn();
      noGoogle();
      let ready = false, cleared = false;
      bus.onmessage = ({data}) => { if (data === 'ready') ready = true; if (data === 'signed-out') cleared = true; };
      window.open(location.href + '#second-tab', '_blank', 'noopener');
      await until(() => ready, 'Independent second tab did not restore its session');
      byId('sign-out').click();
      await signedOut();
      await until(() => cleared, 'Explicit sign-out did not clear the other tab');
      check(!location.search && signOuts === 1 && prompts === 0, 'Explicit sign-out or server revocation was skipped');
    } finally { bus.close(); }
  }

  window.addEventListener('load', async () => {
    try {
      if (scenario === 'mobile') {
        if (!phase) {
          await signedOut();
          mobileBrand('.entry-brand');
          reachable('qa-google');
          byId('qa-google').click();
          await signedIn();
          reloadFor('mobile-restore');
          return;
        }
        await until(() => rosterChecks > 0, 'Saved session was not checked');
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        check(!byId('boot').hidden && byId('workspace').hidden && byId('login').hidden,
          'A different screen appeared during session restore');
        mobileBrand('.entry-brand', true);
        const theme = document.querySelector('meta[name="theme-color"]');
        check(theme.media === '(display-mode: standalone)' && theme.content === '#000000',
          'Wrong installed launch theme');
        for (const layer of [document.documentElement, document.body, byId('boot').parentElement]) {
          check(getComputedStyle(layer).backgroundColor === 'rgb(0, 0, 0)', 'Launch background differs from manifest');
        }
        releaseRestore();
        await signedIn();
        check(!matchMedia(theme.media).matches && byId('boot').hidden, 'Launch theme remained after restore');
        check(getComputedStyle(document.documentElement).colorScheme ===
          (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'), 'System palette did not return');
        noGoogle();
        byId('thread-close').click();
        mobileBrand('.bar-brand');
        for (const id of ['search-open','workspace-refresh','nav-open']) reachable(id);
        check(byId('workspace-refresh').getAttribute('aria-label') === '새로고침', 'Missing mobile refresh label');
        byId('nav-open').click();
        mobileBrand('.rail-brand');
        reachable('nav-close');
      } else if (feed) {
        await signIn();
        await feed.exercise({until, check, byId});
      } else if (scenario === 'attachments') {
        await signIn();
        await preview.exercise({until, check});
      } else if (scenario === 'sign-in') {
        if (!phase) {
          await signIn();
          sessionStorage.setItem(phaseKey, 'refresh');
          byId('workspace-refresh').click();
          return;
        }
        check(phase === 'refresh', 'Unexpected tab phase');
        await signedIn();
        noGoogle();
      } else if (scenario === 'cold-restore' || scenario === 'legacy') {
        check(!phase, 'Restart inherited the previous tab session');
        await signedIn();
        noGoogle();
        sessionStorage.setItem(phaseKey, 'old-document');
      } else if (scenario === 'offline-and-sign-out') {
        await signOutAcrossTabs();
        if (peer) return;
      } else if (scenario === 'signed-out') {
        await signedOut();
        check(rosterChecks === 0 && prompts === 0, 'Restart reused a signed-out credential');
      } else if (scenario === 'corrupted') {
        if (!phase) {
          await signIn();
          await damageStoredSession();
          reloadFor('recovery');
          return;
        }
        await until(() => !byId('boot').hidden && !byId('boot-login').hidden, 'Missing device credential recovery action');
        check(byId('workspace').hidden && rosterChecks === 0, 'Corrupt credential was accepted');
        noGoogle();
        byId('boot-login').click();
        await signIn();
      } else if (scenario === 'expired' || scenario === 'access-revoked') {
        if (!phase) { await signIn(); reloadFor('deny'); return; }
        await signedOut();
        if (phase === 'deny') {
          check(rosterChecks === 1, 'Stored session was not checked before rejection');
          reloadFor('after-denial');
          return;
        }
        check(phase === 'after-denial' && rosterChecks === 0, 'Rejected credential returned after reload');
      } else throw Error('Unknown browser scenario');
      await nativeFetch('/result', {method:'POST', body:'passed'});
    } catch (error) {
      await nativeFetch('/result', {method:'POST', body:scenario + ' / ' + (phase || 'startup') + ': ' + error.message});
    }
  });
})();
