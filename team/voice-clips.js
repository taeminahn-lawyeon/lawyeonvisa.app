(() => {
  'use strict';
  const formats = [
    {extension: 'webm', type: 'audio/webm;codecs=opus'},
    {extension: 'ogg', type: 'audio/ogg;codecs=opus'},
    {extension: 'm4a', type: 'audio/mp4'}
  ];
  const filename = /^음성-\d{8}-\d{6}-[a-z0-9]{8}\.(webm|ogg|m4a)$/i;
  const voice = {
    element:'audio', formats, filename, play:'음성 듣기', title:'음성 메시지',
    loading:'음성을 불러오는 중…', playback:'음성 메시지 재생',
    invalid:'지원하는 음성 형식인지 확인할 수 없습니다.', matchesContainer
  };
  let api, player;

  function button(text, className, click) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = className; node.textContent = text;
    node.addEventListener('click', click);
    return node;
  }
  function media(mode, blob, name) {
    const element = document.createElement(mode.element);
    const url = URL.createObjectURL(blob);
    element.controls = true;
    if (mode.element === 'video') element.playsInline = true;
    element.setAttribute('aria-label', name);
    element.src = url;
    return {element, url};
  }
  function release(media) {
    if (!media) return;
    media.element.pause(); media.element.removeAttribute('src'); media.element.load();
    URL.revokeObjectURL(media.url);
  }
  function closePlayer() { release(player); player = null; }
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
    const mode = [voice,window.MessengerVideoClip].find(candidate => candidate?.filename.test(file.name));
    if (!mode) return;
    const extension = mode.filename.exec(file.name)[1].toLowerCase(), probe = document.createElement(mode.element);
    const type = mode.formats.find(entry => entry.extension===extension && probe.canPlayType(entry.type));
    if (!type) return;
    const play = button(mode.play, (mode.element === 'video' ? 'video-play' : 'voice-play') + ' secondary', async () => {
      const modal = api.beginDialog(mode.title);
      const status = document.createElement('p'); status.setAttribute('role', 'status');
      status.textContent = mode.loading; modal.body.append(status);
      try {
        const blob = await getBlob();
        if (!blob || !modal.current()) return;
        if (!(await mode.matchesContainer(blob, extension))) throw new Error(mode.invalid);
        if (!modal.current()) return;
        player = media(mode,new Blob([blob], {type:type.type.split(';')[0]}),mode.playback);
        modal.body.replaceChildren(player.element); player.element.focus();
        player.element.play().catch(() => {});
      } catch (e) { if (modal.current() && !api.authError(e)) status.textContent = e.message; }
    });
    item.append(play);
  }
  function init(options) { api = options; }
  window.addEventListener('pagehide', closePlayer);
  window.MessengerVoice = {init, addPlayer, closePlayer};
})();
