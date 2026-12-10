(() => {
  'use strict';
  let api, authError, context, marker, available = false, current, start, panel, grid, notice, controls, count = 0;
  let presenceTouched = 0, presenceBusy = false;
  const mediaDevices = navigator.mediaDevices;
  const rtcAvailable = typeof RTCPeerConnection === 'function' && typeof MediaStream === 'function';
  const route = room => 'huddles?channel=' + encodeURIComponent(room);

  function element(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text) item.textContent = text;
    return item;
  }
  function button(label, handler) {
    const b = element('button','huddle-button',label); b.type = 'button';
    b.addEventListener('click',handler); return b;
  }
  function stopStream(stream) { stream?.getTracks().forEach(track => track.stop()); }
  function tell(message) { notice.textContent = message; }
  function localVideo(s) { return s.screen?.getVideoTracks()[0] || s.camera?.getVideoTracks()[0] || null; }
  function post(s, action, extra = {}) { return api(route(s.room),{action,peer:s.id,...extra}); }
  function flags(s) { return {muted:!s.mic?.getAudioTracks()[0]?.enabled,camera:Boolean(s.camera),sharing:Boolean(s.screen)}; }
  function updateControls(s) {
    controls.mic.textContent = flags(s).muted ? '마이크 켜기' : '마이크 끄기';
    controls.cam.textContent = s.camera ? '카메라 끄기' : '카메라 켜기';
    controls.screen.textContent = s.screen ? '공유 중지' : '화면 공유';
    controls.mic.setAttribute('aria-pressed',String(!flags(s).muted));
    controls.cam.setAttribute('aria-pressed',String(Boolean(s.camera)));
    controls.screen.setAttribute('aria-pressed',String(Boolean(s.screen)));
    controls.screen.hidden = !mediaDevices?.getDisplayMedia;
    controls.cam.disabled = controls.mic.disabled = !mediaDevices?.getUserMedia;
    s.local.video.srcObject = localVideo(s) ? new MediaStream([localVideo(s)]) : null;
    s.local.video.hidden = !localVideo(s);
    s.local.label.textContent = '나 · ' + (s.screen ? '화면 공유 중' : s.camera ? '카메라 켜짐' : flags(s).muted ? '음소거' : '마이크 켜짐');
  }
  function labelStart() {
    start.hidden = !current && (!available || !context || context.can_post === false);
    start.textContent = current ? '참여 중인 허들' : count ? '허들 참여 (' + count + ')' : '허들';
    start.title = current ? '참여 중인 허들 열기' : '이 대화에서 음성·영상 허들 시작 또는 참여';
  }
  function tile(name, local = false) {
    const card = element('div','huddle-tile'), video = document.createElement('video');
    video.playsInline = true; video.autoplay = true; video.muted = local;
    video.setAttribute('aria-label',name+' 영상'); const label = element('p','',name);
    card.append(video,label); grid.append(card); return {card,video,label};
  }
  function destroyPeer(s,id) {
    const peer = s.peers.get(id);
    if (!peer) return;
    peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close(); peer.tile.video.srcObject = null; peer.tile.card.remove(); s.peers.delete(id);
  }
  function leave(message = '', moveFocus = false) {
    const s = current;
    if (s) {
      current = null; clearTimeout(s.timer); stopStream(s.mic); stopStream(s.camera); stopStream(s.screen);
      for (const id of [...s.peers.keys()]) destroyPeer(s,id);
      s.local.video.srcObject = null; grid.replaceChildren(); count = 0;
      post(s,'leave').catch(()=>{});
    }
    panel.hidden = !message;
    if (message) { tell(message); controls.bar.hidden = true; }
    labelStart(); if (moveFocus && !start.hidden) start.focus();
  }
  async function replace(s, kind) {
    const track = kind === 'audio' ? s.mic?.getAudioTracks()[0] || null : localVideo(s);
    const peers = [...s.peers.values()];
    await Promise.all(peers.map(p=>(kind === 'audio' ? p.audio : p.video)?.sender.replaceTrack(track)));
    if (current === s) updateControls(s);
  }
  async function toggleDevice(which) {
    const s = current;
    if (!s || s.changing) return;
    s.changing = true;
    try {
      if (which === 'mic' && s.mic) {
        stopStream(s.mic); s.mic = null;
      } else if (s[which]) {
        const previous = s[which]; s[which] = null; stopStream(previous);
      } else {
        const stream = which === 'screen'
          ? await mediaDevices.getDisplayMedia({video:true,audio:false})
          : await mediaDevices.getUserMedia(which === 'mic' ? {audio:true} : {video:true});
        if (current !== s) { stopStream(stream); return; }
        s[which] = stream;
        const track = stream.getTracks()[0];
        if (track) track.onended = async () => {
          if (current !== s || s[which] !== stream) return;
          s[which] = null; stopStream(stream);
          try { await replace(s,which === 'mic' ? 'audio' : 'video'); }
          catch { if (current === s) tell('장치 변경을 전달하지 못했습니다. 허들에 다시 참여해 주세요.'); }
        };
      }
      await replace(s,which === 'mic' ? 'audio' : 'video');
      if (current === s && which === 'screen' && s.screen) tell('참여자에게 선택한 화면을 공유하고 있습니다.');
    } catch (err) {
      if (current === s) tell(err.name === 'NotAllowedError' ? '장치 공유 권한이 없습니다. 브라우저에서 권한을 허용해 주세요.' :
        '장치를 열거나 연결을 전환하지 못했습니다. 장치와 브라우저 권한을 확인해 주세요.');
    } finally { s.changing = false; }
  }
  function waitForIce(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(resolve=>{
      const done = () => { clearTimeout(timer); pc.removeEventListener('icegatheringstatechange',onChange); resolve(); };
      const onChange = () => { if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') done(); };
      const timer = setTimeout(done,8000); pc.addEventListener('icegatheringstatechange',onChange);
    });
  }
  async function queueDescription(s,p,description) {
    await p.pc.setLocalDescription(description);
    await waitForIce(p.pc);
    if (current !== s || s.peers.get(p.id) !== p) return;
    s.outbox.push({to:p.id,signal:crypto.randomUUID(),description:p.pc.localDescription.toJSON()});
  }
  function labelPeer(p) {
    const connected = p.pc.connectionState;
    const words = [p.meta.name];
    if (connected === 'failed') words.push('직접 연결 실패');
    else if (connected === 'disconnected') words.push('연결 끊김');
    else if (connected !== 'connected') words.push('연결 중');
    if (p.meta.muted) words.push('음소거');
    if (p.meta.sharing) words.push('화면 공유 중');
    p.tile.label.textContent = words.join(' · ');
    p.tile.video.classList.toggle('huddle-no-picture',!p.meta.camera && !p.meta.sharing);
  }
  function peer(s,info) {
    let p = s.peers.get(info.id);
    if (p) { p.meta = info; labelPeer(p); return p; }
    const pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.cloudflare.com:3478'}]});
    p = {id:info.id,pc,meta:info,tile:tile(info.name),media:new MediaStream()};
    s.peers.set(p.id,p);
    pc.ontrack = event=>{
      if (!p.media.getTracks().some(t=>t.id===event.track.id)) p.media.addTrack(event.track);
      p.tile.video.srcObject = p.media;
      p.tile.video.play().catch(()=>{ if (current === s) controls.play.hidden = false; });
    };
    pc.onconnectionstatechange = ()=>{
      if (current !== s) return;
      labelPeer(p);
      if (pc.connectionState === 'failed') tell('참여자 간 직접 연결에 실패했습니다. 다른 네트워크에서 허들에 다시 참여해 주세요.');
    };
    p.ready = Promise.resolve();
    if (s.id < p.id) {
      p.audio = pc.addTransceiver('audio',{direction:'sendrecv'});
      p.video = pc.addTransceiver('video',{direction:'sendrecv'});
      p.ready = Promise.all([p.audio.sender.replaceTrack(s.mic?.getAudioTracks()[0] || null),
        p.video.sender.replaceTrack(localVideo(s))]);
      p.ready.then(async()=>{ if (current === s && s.peers.get(p.id) === p) await queueDescription(s,p,await pc.createOffer()); })
        .catch(()=>{ if (current === s && s.peers.get(p.id) === p) tell('허들 연결을 시작하지 못했습니다. 나간 뒤 다시 참여해 주세요.'); });
    }
    labelPeer(p); return p;
  }
  async function receive(s,state) {
    if (current !== s) return;
    const participants = state.participants || [];
    for (const id of [...s.peers.keys()]) if (!participants.some(info=>info.id===id)) destroyPeer(s,id);
    for (const info of participants) if (info.id !== s.id) peer(s,info);
    for (const msg of state.signals || []) {
      const p = s.peers.get(msg.from);
      if (!p || s.seen.has(msg.id)) { s.ack.add(msg.id); continue; }
      try {
        await p.ready;
        if (current !== s) return;
        const incoming = msg.description;
        if ((incoming.type === 'offer' && s.id > p.id && p.pc.signalingState === 'stable') ||
            (incoming.type === 'answer' && s.id < p.id && p.pc.signalingState === 'have-local-offer')) {
          await p.pc.setRemoteDescription(incoming);
          if (incoming.type === 'offer') {
            // Use the offered m-lines so audio and video can flow back on the same pair.
            const transceivers = p.pc.getTransceivers();
            p.audio = transceivers.find(tr=>tr.receiver.track.kind==='audio');
            p.video = transceivers.find(tr=>tr.receiver.track.kind==='video');
            if (!p.audio || !p.video) throw new Error('Incomplete media offer');
            p.audio.direction = p.video.direction = 'sendrecv';
            await Promise.all([p.audio.sender.replaceTrack(s.mic?.getAudioTracks()[0] || null),
              p.video.sender.replaceTrack(localVideo(s))]);
            await queueDescription(s,p,await p.pc.createAnswer());
          }
        }
      } catch { if (current === s) tell('참여자와 통화 연결을 설정하지 못했습니다. 허들에 다시 참여해 주세요.'); }
      s.seen.add(msg.id); s.ack.add(msg.id);
    }
  }
  async function poll(s) {
    if (current !== s) return;
    try {
      while (current === s && s.outbox.length) {
        const msg = s.outbox[0];
        if (s.peers.has(msg.to)) {
          try { await post(s,'signal',msg); }
          catch (e) { if (e.status !== 404) throw e; }
        }
        s.outbox.shift();
      }
      const ack = [...s.ack], state = await post(s,'poll',{...flags(s),ack});
      if (current !== s) return;
      for (const id of ack) s.ack.delete(id);
      s.last = Date.now(); await receive(s,state);
    } catch (e) {
      if (current !== s) return;
      if (e.status === 401 || e.status === 403 || e.status === 404 || Date.now()-s.last>35000) {
        leave('허들 연결이 종료되었습니다. 참여 권한과 네트워크를 확인한 후 다시 참여해 주세요.');
        if (e.status === 401) authError?.(e);
        return;
      }
      tell('서버 연결을 복구하는 중입니다.');
    }
    if (current === s) s.timer = setTimeout(()=>poll(s),1300);
  }
  async function join() {
    if (current) { panel.hidden = false; controls.mic.focus(); return; }
    if (!available || !context || context.can_post === false) return;
    panel.hidden = false; controls.bar.hidden = true;
    if (!rtcAvailable) { tell('이 브라우저에서는 실시간 통화를 지원하지 않습니다.'); return; }
    grid.replaceChildren(); controls.play.hidden = true;
    const s = {room:context.id,name:context.name,id:crypto.randomUUID(),session:marker,peers:new Map(),
      ack:new Set(),seen:new Set(),outbox:[],last:Date.now(),local:tile('나',true)};
    current = s; controls.title.textContent = s.name + ' 허들'; tell('허들에 참여하는 중입니다.'); labelStart();
    try {
      const state = await post(s,'join',flags(s));
      if (current !== s) { await post(s,'leave').catch(()=>{}); return; }
      controls.bar.hidden = false; updateControls(s);
      tell('음소거로 참여했습니다. 발언하려면 마이크를 켜세요.');
      await receive(s,state); controls.mic.focus(); poll(s);
    } catch(e) {
      if (current !== s) return;
      leave(e.status===409 ? '다른 탭에서 허들에 참여 중입니다. 해당 허들을 먼저 나가 주세요.' : '이 대화의 허들에 참여하지 못했습니다.');
      if (e.status === 401) authError?.(e);
    }
  }
  function init(options) {
    if (start) return;
    ({api,authError} = options);
    start = button('허들',join); start.className='detail-button huddle-launch'; start.id='huddle-open'; start.hidden=true;
    document.getElementById('channel-details').before(start);
    panel=element('section','huddle-panel'); panel.hidden=true; panel.setAttribute('aria-label','진행 중인 허들');
    const head=element('header','huddle-head'), title=element('h2','','허들');
    const minimize=button('접기',()=>{ panel.hidden=true; if(!start.hidden) start.focus(); });
    head.append(title,minimize); notice=element('p','huddle-notice'); notice.setAttribute('role','status');
    grid=element('div','huddle-grid'); const bar=element('div','huddle-controls');
    controls={title,bar,mic:button('마이크 켜기',()=>toggleDevice('mic')),cam:button('카메라 켜기',()=>toggleDevice('camera')),
      screen:button('화면 공유',()=>toggleDevice('screen')),play:button('참여자 소리 재생',async()=>{
        if(!current) return;
        const all=await Promise.allSettled([...current.peers.values()].map(p=>p.tile.video.play()));
        controls.play.hidden=all.every(item=>item.status==='fulfilled');
      })};
    const exit=button('허들 나가기',()=>leave('',true)); exit.classList.add('huddle-leave');
    bar.append(controls.mic,controls.cam,controls.screen,controls.play,exit);
    panel.append(head,notice,grid,bar); document.body.append(panel);
    window.addEventListener('pagehide',()=>leave());
  }
  function setContext(channel,session,enabled) {
    if (!start) return;
    if (current && (!session || current.session !== session || !enabled)) leave();
    const changed = context?.id !== channel?.id || marker !== session;
    context=channel; marker=session; available=Boolean(enabled && session);
    if (changed) { count=0; presenceTouched=0; }
    labelStart();
    if (!available || !context || current || presenceBusy || Date.now()-presenceTouched<12000) return;
    const room=context.id, token=session; presenceTouched=Date.now(); presenceBusy=true;
    api(route(room)).then(result=>{ if(context?.id===room && marker===token) {count=Number(result.count)||0; labelStart();} })
      .catch(()=>{}).finally(()=>{presenceBusy=false;});
  }
  window.MessengerHuddles = {init,setContext};
})();
