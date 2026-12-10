// Loaded only by the loopback browser regression server.
(() => {
  const channel = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
  const thread = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
  const person = {id:'qa', name:'Test member', sessionMarker:'fixture-session'};
  const room = {id:channel, kind:'case', name:'Test channel', can_post:true, members:[person]};
  const root = {id:thread, body:'Test thread', author_name:person.name, author_id:person.id,
    created_at:'2026-12-10T00:00:00Z', display_author:'staff', replies:0, attachments:[]};
  const credential = 'qa-google-only', session = 'qa-messenger-only';
  const nativeFetch = window.fetch.bind(window);
  const phaseKey = 'qa.browser.phase';
  let googleButtons = 0, challenges = 0, rosterChecks = 0;

  window.google = {accounts:{id:{
    initialize(options) { this.login = () => options.callback({credential}); },
    renderButton(container) {
      googleButtons++;
      const button = document.createElement('button');
      button.id = 'qa-google'; button.onclick = this.login; container.append(button);
    },
    prompt() {}, disableAutoSelect() {}
  }}};

  window.fetch = async (url, options = {}) => {
    const target = new URL(url, location.href);
    if (target.origin === location.origin) return nativeFetch(url,options);
    if (!target.pathname.startsWith('/functions/v1/lawyeon-messenger/')) throw Error('Unexpected external request');
    const route = target.pathname.split('/').pop();
    if (route === 'sign-in' && !options.method) {
      challenges++;
      return Response.json({clientId:'qa',nonce:'qa'},{headers:{'x-messenger-challenge':'fixture-challenge'}});
    }
    if (route === 'sign-in' && JSON.parse(options.body).credential === credential) {
      return Response.json({ok:true},{headers:{'x-messenger-session':session}});
    }
    if (new Headers(options.headers).get('Authorization') !== 'Bearer '+session) {
      return Response.json({error:'No valid session'},{status:401});
    }
    if (route === 'channels') {
      rosterChecks++;
      return Response.json({staff:person, directory:[person], channels:[room], capabilities:{}});
    }
    if (route === 'messages') return Response.json(target.searchParams.has('parent')
      ? {root,messages:[]} : {root:null,messages:[root]});
    return Response.json({ok:true});
  };

  const byId = id => document.getElementById(id);
  async function until(predicate, diagnosis) {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (predicate()) return;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw Error(diagnosis);
  }
  function check(ok, diagnosis) { if (!ok) throw Error(diagnosis); }

  window.addEventListener('load', async () => {
    let result = 'passed';
    try {
      const phase = sessionStorage.getItem(phaseKey) || 'first';
      if (phase === 'first') {
        await until(()=>byId('qa-google'), 'Initial Google sign-in did not appear');
        byId('qa-google').click();
      }
      if (phase === 'first' || phase === 'restore') {
        await until(()=>!byId('workspace').hidden && !byId('thread').hidden && byId('channel-title').textContent === room.name,
          'Authorized workspace and linked thread were not restored');
        check(location.search === '?channel='+channel+'&thread='+thread,'Channel or thread URL changed');
        check(rosterChecks > 0,'Workspace was opened without verifying the session with the server');
        if (phase === 'first') {
          sessionStorage.setItem(phaseKey,'restore');
          location.reload(); return;
        }
        check(googleButtons === 0 && challenges === 0,'Refresh initialized Google or requested a new challenge');
        byId('sign-out').click();
        await until(()=>byId('workspace').hidden && byId('qa-google'),'Explicit sign-out failed');
        sessionStorage.setItem(phaseKey,'signed-out');
        location.reload(); return;
      }
      check(phase === 'signed-out','Unknown browser test phase');
      await until(()=>byId('qa-google'),'Google sign-in did not appear after explicit sign-out and reload');
      check(byId('workspace').hidden && rosterChecks === 0,'A logged-out session was reused');
      check(!location.search,'Explicit sign-out retained the private deep link');
    } catch (error) { result = error.message; }
    await nativeFetch('/result',{method:'POST',body:result});
  });
})();

