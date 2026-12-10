(() => {
  'use strict';
  const formats = [
    {extension:'webm', type:'video/webm;codecs=vp8,opus'},
    {extension:'webm', type:'video/webm;codecs=vp9,opus'},
    {extension:'mp4', type:'video/mp4'}
  ];
  async function matchesContainer(blob, extension) {
    const bytes = new Uint8Array(await blob.slice(0,65536).arrayBuffer());
    const decode = value => new TextDecoder('latin1').decode(value);
    let header = decode(bytes);
    if (extension === 'webm') return bytes[0]===0x1a && bytes[1]===0x45 && bytes[2]===0xdf && bytes[3]===0xa3 &&
      header.includes('webm') && /V_(VP8|VP9|AV1)/.test(header);
    if (extension !== 'mp4' || header.slice(4,8) !== 'ftyp') return false;
    if (bytes.length < blob.size) header += decode(await blob.slice(-65536).arrayBuffer());
    return header.includes('vide') && /avc1|avc3|hvc1|hev1|vp09|av01/.test(header);
  }
  window.MessengerVideoClip = Object.freeze({
    element:'video', formats, filename:/^영상-\d{8}-\d{6}-[a-z0-9]{8}\.(webm|mp4)$/i,
    play:'영상 보기', title:'영상 메시지', loading:'영상을 불러오는 중…',
    playback:'영상 메시지 재생', invalid:'재생할 수 있는 영상 형식인지 확인할 수 없습니다.', matchesContainer
  });
})();
