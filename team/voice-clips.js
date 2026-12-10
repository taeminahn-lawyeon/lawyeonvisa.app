(() => {
  'use strict';
  const formats = [
    {extension: 'webm', type: 'audio/webm;codecs=opus'},
    {extension: 'ogg', type: 'audio/ogg;codecs=opus'},
    {extension: 'm4a', type: 'audio/mp4'}
  ];
  const filename = /^음성-\d{8}-\d{6}-[a-z0-9]{8}\.(webm|ogg|m4a)$/i;
  const controls = new Map();
  let api, format, clip, player;

  function button(text, className, click) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = className; node.textContent = text;
    node.addEventListener('click', click);
    return node;
  }
  function audio(blob, name) {
    const element = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    element.controls = true;
    element.setAttribute('aria-label', name);
    element.src = url;
    return {element, url};
  }
  function release(media) {
    if (!media) return;
    media.element.pause(); media.element.removeAttribute('src'); media.element.load();
    URL.revokeObjectURL(media.url);
  }
  function stopTracks(stream) {
    stream?.getTracks().forEach(track => track.stop());
  }
  function cancel() {
    const state = clip;
    if (!state) return;
    clip = null;
    if (state.recorder?.state === 'recording') state.recorder.stop();
    stopTracks(state.stream); release(state.preview);
    state.panel.replaceChildren(); state.panel.hidden = true;
    for (const form of controls.keys()) update(form);
  }
  function closePlayer() { release(player); player = null; }
  function update(form) {
    const ui = controls.get(form);
    if (!ui) return;
    const context = api.context(form);
    const allowed = Boolean(context?.key && context.active);
    ui.record.hidden = !context?.key || !format;
    ui.record.disabled = !allowed || Boolean(clip);
    if (clip?.form === form && (!allowed || context.key !== clip.key)) cancel();
  }
  function stillCurrent(state) {
    const context = api.context(state.form);
    return clip === state && context?.active && context.key === state.key;
  }
  function fail(state, message) {
    if (!stillCurrent(state)) return;
    state.form.querySelector('[role=alert]').textContent = message;
    cancel();
  }
  function clipName(extension) {
    const date = new Date().toISOString();
    return '음성-' + date.slice(0,10).replaceAll('-', '') + '-' + date.slice(11,19).replaceAll(':', '') +
      '-' + crypto.randomUUID().slice(0,8) + '.' + extension;
  }
  function showPreview(state) {
    stopTracks(state.stream);
    if (!stillCurrent(state)) return;
    const blob = new Blob(state.chunks, {type: format.type});
    if (!blob.size || blob.size > api.context(state.form).remaining) {
      fail(state, '녹음이 비어 있거나 남은 첨부 용량을 초과했습니다.'); return;
    }
    state.preview = audio(blob, '녹음 미리 듣기');
    const file = new File([blob], clipName(format.extension), {type: format.type});
    state.panel.replaceChildren(state.preview.element,
      button('녹음 첨부', 'secondary', () => {
        if (stillCurrent(state) && api.stage(state.form, [file])) { cancel(); state.form.elements.body.focus(); }
      }),
      button('버리기', 'secondary', cancel));
    state.chunks = [];
  }
  async function record(form) {
    const context = api.context(form);
    if (clip || !format || !context?.key || !context.active) return;
    if (context.remaining <= 0 || !context.hasSlot) {
      form.querySelector('[role=alert]').textContent = '녹음을 첨부하려면 첨부 개수와 남은 용량을 확인해 주세요.'; return;
    }
    const {panel} = controls.get(form);
    const state = {form, panel, key: context.key, chunks: [], size: 0};
    clip = state;
    for (const form of controls.keys()) update(form);
    form.querySelector('[role=alert]').textContent = '';
    const label = document.createElement('span');
    label.setAttribute('role','status'); label.textContent = '마이크 권한 확인 중…';
    panel.replaceChildren(label, button('취소', 'secondary', cancel)); panel.hidden = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
      if (!stillCurrent(state)) { stopTracks(stream); return; }
      state.stream = stream;
      const recorder = new MediaRecorder(stream, {mimeType: format.type, audioBitsPerSecond: 64000});
      state.recorder = recorder;
      recorder.ondataavailable = event => {
        if (!stillCurrent(state) || !event.data.size) return;
        state.size += event.data.size;
        if (state.size > api.context(form).remaining) { fail(state, '남은 첨부 용량을 초과해 녹음을 중단했습니다.'); return; }
        state.chunks.push(event.data);
      };
      recorder.onstop = () => showPreview(state);
      recorder.onerror = () => fail(state, '마이크 녹음을 완료하지 못했습니다.');
      const finish = () => {
        if (recorder.state !== 'recording') return;
        recorder.stop(); stopTracks(stream); label.textContent = '녹음 준비 중…';
      };
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', finish, {once:true}));
      recorder.start(500); label.textContent = '음성 녹음 중';
      panel.replaceChildren(label, button('녹음 중지', 'secondary', finish), button('버리기', 'secondary', cancel));
    } catch (error) {
      fail(state, error.name === 'NotAllowedError' ? '마이크 사용이 허용되지 않았습니다.' : '이 기기의 마이크를 사용할 수 없습니다.');
    }
  }
  async function matchesContainer(blob, extension) {
    const bytes = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    const decode = data => new TextDecoder('latin1').decode(data);
    let header = decode(bytes);
    if (extension === 'webm') return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf &&
      bytes[3] === 0xa3 && header.includes('webm') && header.includes('A_OPUS');
    if (extension === 'ogg') return header.startsWith('OggS') && header.includes('OpusHead');
    if (header.slice(4,8) !== 'ftyp') return false;
    if (blob.size > bytes.length) header += decode(await blob.slice(-65536).arrayBuffer());
    return header.includes('soun') && !header.includes('vide') && (header.includes('mp4a') || header.includes('Opus'));
  }
  function addPlayer(item, file, getBlob) {
    const extension = filename.exec(file.name)?.[1]?.toLowerCase();
    const audioFormat = formats.find(entry => entry.extension === extension);
    if (!audioFormat || !document.createElement('audio').canPlayType(audioFormat.type)) return;
    const play = button('음성 듣기', 'voice-play secondary', async () => {
      const modal = api.beginDialog('음성 메시지');
      const status = document.createElement('p'); status.setAttribute('role', 'status');
      status.textContent = '음성을 불러오는 중…'; modal.body.append(status);
      try {
        const blob = await getBlob();
        if (!blob || !modal.current()) return;
        if (!(await matchesContainer(blob, extension))) throw new Error('지원하는 음성 형식인지 확인할 수 없습니다.');
        if (!modal.current()) return;
        player = audio(new Blob([blob], {type: audioFormat.type}), '음성 메시지 재생');
        modal.body.replaceChildren(player.element); player.element.focus();
        player.element.play().catch(() => {});
      } catch (e) { if (modal.current() && !api.authError(e)) status.textContent = e.message; }
    });
    item.append(play);
  }
  function init(options) {
    api = options;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder?.isTypeSupported) return;
    const probe = document.createElement('audio');
    format = formats.find(entry => MediaRecorder.isTypeSupported(entry.type) && probe.canPlayType(entry.type));
    if (!format) return;
    for (const form of options.forms) {
      const panel = document.createElement('div'); panel.className = 'voice-panel'; panel.hidden = true;
      const mic = button('음성 녹음', 'voice-record secondary', () => record(form));
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      icon.setAttribute('class', 'icon'); icon.setAttribute('aria-hidden', 'true');
      use.setAttribute('href', '#i-mic'); icon.append(use); mic.prepend(icon);
      mic.hidden = true;
      form.querySelector('.composer-controls').before(panel);
      form.querySelector('.attach-button').after(mic);
      controls.set(form, {panel, record:mic}); update(form);
    }
    const visibility = new MutationObserver(() => {
      if (clip?.form.closest('[hidden]')) cancel();
    });
    for (const node of [...options.forms, document.getElementById('conversation-chat'), document.getElementById('thread')]) {
      if (node) visibility.observe(node, {attributes:true, attributeFilter:['hidden']});
    }
  }
  window.addEventListener('pagehide', () => { cancel(); closePlayer(); });
  window.MessengerVoice = {init, update, cancel, addPlayer, closePlayer};
})();
