(() => {
  'use strict';
  const imageExtensions = new Set(['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp', 'avif', 'tif', 'tiff', 'heic', 'heif']);
  const extension = name => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() || '';
  const supports = name => extension(name) === 'pdf' || imageExtensions.has(extension(name));
  let active;

  async function imageType(blob, name) {
    if (!imageExtensions.has(extension(name))) return null;
    const bytes = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    const starts = (...values) => values.every((value, index) => bytes[index] === value);
    if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
    if (/^GIF8[79]a/.test(header)) return 'image/gif';
    if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
    if (header.startsWith('BM')) return 'image/bmp';
    if (starts(0x49, 0x49, 0x2a, 0) || starts(0x4d, 0x4d, 0, 0x2a)) return 'image/tiff';
    if (header.slice(4, 8) === 'ftyp') {
      const brands = [header.slice(8, 12)];
      for (let i = 16; i + 4 <= Math.min(bytes.length, new DataView(bytes.buffer).getUint32(0)); i += 4) {
        brands.push(header.slice(i, i + 4));
      }
      if (brands.some(brand => ['avif', 'avis'].includes(brand))) return 'image/avif';
      if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx'].includes(brand))) return 'image/heic';
      if (brands.includes('mif1')) return 'image/heif';
    }
    return null;
  }

  async function pdfHeader(blob) {
    return (await blob.slice(0, 1024).text()).includes('%PDF-');
  }

  function clear() {
    const view = active;
    if (!view) return;
    active = null;
    view.controller.abort();
    if (view.url) URL.revokeObjectURL(view.url);
    view.stage.replaceChildren();
    view.dialog.classList.remove('file-preview-dialog');
    // Polling can replace the attachment button while its modal is open.
    if (!view.trigger.isConnected) requestAnimationFrame(() => {
      if (view.dialog.open || document.activeElement !== document.body) return;
      const replacement = [...(view.list?.querySelectorAll('[data-preview-file]') || [])]
        .find(node => node.dataset.previewFile === view.file.id);
      replacement?.focus({preventScroll:true});
    });
  }

  function unavailable(id) {
    window.MessengerFileThumbnails?.evict(id);
    if (active?.file.id === id) active.deny();
  }

  async function open(file, trigger, {beginDialog, read, save, authError}) {
    const modal = beginDialog(file.name);
    const dialog = modal.body.closest('dialog');
    dialog.classList.add('file-preview-dialog');
    const stage = document.createElement('div');
    stage.className = 'file-preview-stage';
    const status = document.createElement('p');
    status.className = 'file-preview-status';
    status.setAttribute('role', 'status');
    stage.append(status);
    modal.body.append(stage);
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'secondary file-preview-download';
    download.textContent = '다운로드';
    download.disabled = true;
    const close = dialog.querySelector('.dialog-close');
    const pageControls = document.createElement('div');
    pageControls.className = 'pdf-preview-nav';
    close.before(pageControls, download);
    const view = { file, trigger, dialog, stage, list:trigger.closest('#messages, #replies, #conversation-items'),
      controller:new AbortController(), url:null, deny };
    active = view;
    const signal = view.controller.signal;
    const current = () => active === view && modal.current() && !signal.aborted;
    function say(message) {
      pageControls.replaceChildren();
      status.textContent = message;
      stage.replaceChildren(status);
    }
    function deny() {
      view.controller.abort();
      if (view.url) { URL.revokeObjectURL(view.url); view.url = null; }
      download.disabled = true;
      say('파일이 삭제되었거나 열람 권한이 없습니다.');
    }
    function handleError(error) {
      if (!current() || authError(error)) return;
      if (error.status === 403 || error.status === 404) unavailable(file.id);
      else say(error.message || '미리보기를 표시할 수 없습니다. 파일을 다운로드해 주세요.');
    }
    download.addEventListener('click', async () => {
      if (!current() || download.disabled) return;
      download.disabled = true;
      try { await save(signal); }
      catch (error) { handleError(error); }
      finally { if (current()) download.disabled = false; }
    });
    say('파일을 불러오는 중…');
    let blob;
    try {
      blob = await read(signal);
      if (!current() || !blob) return;
      download.disabled = false;
      if (extension(file.name) === 'pdf' && await pdfHeader(blob)) {
        const {renderPdf} = await import('/team/pdf-preview.js?v=2');
        if (!current()) return;
        try { await renderPdf(stage, blob, signal, pageControls); }
        catch (error) { if (current()) say(error.message || 'PDF를 표시할 수 없습니다. 다운로드해 확인해 주세요.'); }
        return;
      }
      const type = await imageType(blob, file.name);
      if (!current()) return;
      if (!type || !await window.MessengerFileThumbnails?.withinImageBounds(blob, type)) {
        if (!current()) return;
        say('이 파일 형식은 미리보기를 지원하지 않습니다. 다운로드해 확인해 주세요.');
        return;
      }
      if (!current()) return;
      const image = new Image();
      image.className = 'file-preview-image';
      image.alt = file.name;
      view.url = URL.createObjectURL(blob.slice(0, blob.size, type));
      image.src = view.url;
      await image.decode();
      if (current()) stage.replaceChildren(image);
    } catch (error) {
      if (blob && current()) say('미리보기를 표시할 수 없습니다. 파일을 다운로드해 주세요.');
      else handleError(error);
    }
  }
  window.MessengerFilePreview = { supports, imageType, pdfHeader, open, clear, unavailable };
})();
