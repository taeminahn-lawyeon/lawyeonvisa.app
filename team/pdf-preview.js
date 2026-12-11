import { AnnotationMode, GlobalWorkerOptions, getDocument } from './vendor/pdfjs-6.5.438/pdf.min.js';

const assets = new URL('./vendor/pdfjs-6.5.438/', import.meta.url);
GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.js', assets).href;

// Only immutable CMaps and standard fonts from the PDF.js distribution are shared.
// The lookup never constructs a URL from a name supplied by a document.
let fontPack;
class LocalPdfResources {
  async fetch({ kind, filename }) {
    if (!['cMapUrl', 'standardFontDataUrl'].includes(kind)) throw new Error('Unknown PDF resource');
    fontPack ??= fetch(new URL('cmaps-fonts.json', assets)).then(response => {
      if (!response.ok) throw new Error('PDF font data unavailable');
      return response.json();
    }).catch(error => { fontPack = null; throw error; });
    const entries = await fontPack;
    if (!Object.hasOwn(entries, filename)) throw new Error('Unknown PDF font');
    return Uint8Array.from(atob(entries[filename]), char => char.charCodeAt(0));
  }
}

function stopIfAborted(signal) {
  if (signal.aborted) throw new DOMException('미리보기를 닫았습니다.', 'AbortError');
}
function pdfError(error) {
  if (error?.name === 'AbortError') return error;
  return new Error(error?.name === 'PasswordException'
    ? '암호로 보호된 PDF입니다. 다운로드한 뒤 암호를 입력해 주세요.'
    : '이 PDF의 내용을 표시할 수 없습니다. 파일을 다운로드해 주세요.');
}
async function openPdf(blob, signal) {
  stopIfAborted(signal);
  if (!blob.size || blob.size > 10 * 1024 * 1024) throw pdfError();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  stopIfAborted(signal);
  if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw pdfError();
  const task = getDocument({
    data: bytes, enableXfa: false, useWasm: false, stopAtErrors: true,
    maxImageSize: 32 * 1024 * 1024, canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWorkerFetch: false, cMapPacked: true, wasmUrl: assets.href,
    BinaryDataFactory: LocalPdfResources
  });
  let closing;
  const close = () => {
    signal.removeEventListener('abort', close);
    closing ??= task.destroy().catch(() => {});
    return closing;
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    const doc = await task.promise;
    stopIfAborted(signal);
    return { doc, close };
  } catch (error) {
    await close();
    stopIfAborted(signal);
    throw pdfError(error);
  }
}

async function drawPage(doc, number, width, height, pixelLimit, signal) {
  stopIfAborted(signal);
  const page = await doc.getPage(number);
  stopIfAborted(signal);
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(width / original.width, height / original.height,
    Math.sqrt(pixelLimit / (original.width * original.height)));
  if (!Number.isFinite(scale) || scale <= 0) throw pdfError();
  const view = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(view.width));
  canvas.height = Math.max(1, Math.ceil(view.height));
  const rendering = page.render({ canvas, viewport: view, annotationMode: AnnotationMode.ENABLE,
    background: '#fff' });
  const cancel = () => rendering.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await rendering.promise;
    stopIfAborted(signal);
    return canvas;
  } finally {
    signal.removeEventListener('abort', cancel);
    page.cleanup();
  }
}

export async function renderPdfThumbnail(blob, signal) {
  const { doc, close } = await openPdf(blob, signal);
  let canvas;
  try {
    canvas = await drawPage(doc, 1, 192, 144, 192 * 144, signal);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    stopIfAborted(signal);
    if (!png) throw pdfError();
    return png;
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    await close();
  }
}

export async function renderPdf(container, blob, signal) {
  const { doc, close } = await openPdf(blob, signal);
  const section = document.createElement('section');
  section.className = 'pdf-preview';
  section.setAttribute('aria-label', 'PDF 미리보기');
  const controls = document.createElement('div');
  controls.className = 'pdf-preview-nav';
  const status = document.createElement('span');
  status.className = 'pdf-preview-position';
  status.setAttribute('role', 'status');
  let current = 0, canvas;

  function turn(label, step) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.addEventListener('click', () => {
      if (!button.disabled) void show(current + step).catch(error => {
        if (!signal.aborted) status.textContent = pdfError(error).message;
      });
    });
    return button;
  }
  const previous = turn('이전 페이지', -1);
  const next = turn('다음 페이지', 1);
  controls.append(previous, status, next);
  section.append(controls);
  container.replaceChildren(section);

  function dispose() {
    if (canvas) canvas.width = canvas.height = 0;
    section.remove();
    void close();
  }
  signal.addEventListener('abort', dispose, { once: true });
  async function show(number) {
    previous.disabled = next.disabled = true;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.min(2300, Math.max(320, container.clientWidth || 800) * ratio);
    try {
      const page = await drawPage(doc, number, width, 4096, 4_000_000, signal);
      stopIfAborted(signal);
      page.className = 'pdf-preview-page';
      page.setAttribute('role', 'img');
      page.setAttribute('aria-label', 'PDF ' + number + '페이지');
      if (canvas) { canvas.replaceWith(page); canvas.width = canvas.height = 0; }
      else section.append(page);
      canvas = page;
      current = number;
      status.textContent = number + ' / ' + doc.numPages + '페이지';
    } finally {
      if (!signal.aborted) {
        previous.disabled = current <= 1;
        next.disabled = current >= doc.numPages;
      }
    }
  }
  try {
    await show(1);
  } catch (error) {
    signal.removeEventListener('abort', dispose);
    dispose();
    stopIfAborted(signal);
    throw pdfError(error);
  }
}
