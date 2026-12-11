// Used only on the loopback HTTP origin in the real-browser regression suite.
function attachmentFixture(samples, room, root) {
  const bytes = new Map(Object.entries(samples).map(([name, base64]) =>
    [name, Uint8Array.from(atob(base64), char => char.charCodeAt(0))]));
  const files = [...bytes].map(([name, value], i) => ({
    id:'aaaaaaaa-aaaa-4aaa-8aaa-' + String(i + 31).padStart(12, '0'), name, size:value.length,
    root_id:root.id, message_id:root.id, author_name:'Test member', created_at:root.created_at
  }));
  const view = id => document.getElementById(id);
  let revoked = '', delayReads = false, resume, requests = 0;
  const original = {...root, attachments:files.slice(0, 1)};
  const reply = {...root, id:'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', parent_id:root.id,
    body:'Reply with a PDF', replies:0, attachments:files.slice(1, 2)};
  async function response(route, target) {
    if (route === 'messages') return Response.json(target.searchParams.has('parent')
      ? {root:original, messages:[reply]} : {root:null, messages:[original]});
    if (route === 'conversation-files') return Response.json({files, next:null});
    if (route !== 'file') return;
    const file = files.find(item => item.id === target.searchParams.get('id'));
    if (!file || target.searchParams.get('channel') !== room.id) throw Error('File access used the wrong scope');
    requests++;
    if (file.name === revoked || file.name === 'blocked.png') return Response.json({error:'이 파일을 열 수 없습니다.'}, {status:404});
    if (file.name === 'slow.png' && delayReads) await new Promise(resolve => { resume = resolve; });
    return new Response(bytes.get(file.name), {headers:{'Content-Type':'application/octet-stream','Content-Disposition':'attachment'}});
  }
  async function exercise({until, check}) {
    const dialog = view('workspace-dialog'), stage = () => dialog.querySelector('.file-preview-stage');
    const downloads = [], urls = new Map();
    const createUrl = URL.createObjectURL;
    URL.createObjectURL = function(blob) {
      const url = createUrl.call(URL, blob);
      urls.set(url, blob);
      return url;
    };
    const capture = event => {
      const link = event.target.closest('a[download]');
      if (link) {
        event.preventDefault();
        downloads.push({name:link.download, blob:urls.get(link.href)});
      }
    };
    function centerIs(source, color = 'green') {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      if ((source?.naturalWidth ?? source?.width ?? 0) < 1) return false;
      context.drawImage(source, (source.naturalWidth || source.width) >> 1, (source.naturalHeight || source.height) >> 1, 1, 1, 0, 0, 1, 1);
      const [r,g,b] = context.getImageData(0,0,1,1).data;
      return color === 'red' ? r > 180 && g < 50 && b < 50 : g > 80 && r < 50 && b < 50;
    }
    function checkPageFit() {
      const area = stage();
      const bounds = area.getBoundingClientRect();
      const page = area.querySelector('canvas').getBoundingClientRect();
      check(page.left >= Math.max(0, bounds.left) - 1 && page.right <= Math.min(innerWidth, bounds.right) + 1 &&
        page.top >= Math.max(0, bounds.top) - 1 && page.bottom <= Math.min(innerHeight, bounds.bottom) + 1,
        'A4 page is clipped by the preview or viewport');
      check(area.scrollHeight <= area.clientHeight + 1 && area.scrollWidth <= area.clientWidth + 1,
        'A4 preview requires scrolling');
      check(Math.abs(page.width / page.height - 595 / 842) < 0.005, 'A4 preview distorted the page');
      check(page.height >= 0.9 * Math.min(bounds.height, bounds.width * 842 / 595),
        'A4 page does not use the available preview area');
    }
    const downloadButton = () => [...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === '다운로드');
    async function open(area, name) {
      const trigger = area.querySelector('button[aria-label="' + name + ' 미리보기"]');
      check(trigger, 'Missing first-click preview for ' + name);
      trigger.click();
      await until(() => dialog.open && dialog.querySelector('h2')?.textContent === name, 'Missing preview dialog for ' + name);
    }
    function close() {
      const control = dialog.querySelector('button[aria-label="닫기"]') || [...dialog.querySelectorAll('button')].find(b =>
        (b.getAttribute('aria-label') || b.title || b.textContent).includes('닫기'));
      check(control, 'Missing close control'); control.click();
      check(!dialog.open, 'Closing preview did not dismiss it');
    }
    document.addEventListener('click', capture, true);
    try {
      const thumb = (section, name) => section.querySelector('[aria-label="' + name + ' 미리보기"] .file-thumbnail img');
      const messages = view('messages'), replies = view('replies');
      await until(() => centerIs(thumb(messages, 'scan.png')), 'Channel image thumbnail is missing before click');
      await until(() => centerIs(thumb(replies, 'form.pdf')), 'Thread PDF thumbnail did not show page one before click');
      check(!dialog.open && !downloads.length, 'Inline thumbnail opened a dialog or downloaded its original');
      await open(messages, 'scan.png');
      await until(() => stage()?.querySelector('img')?.naturalWidth === 1, 'Image preview did not decode');
      check(downloads.length === 0, 'Opening the image downloaded it');
      const baseline = requests;
      downloadButton().click();
      await until(() => downloads.length === 1, 'Explicit download did not start');
      const saved = new Uint8Array(await downloads[0].blob.arrayBuffer());
      check(requests > baseline && downloads[0].name === 'scan.png' && saved.length === bytes.get('scan.png').length
        && saved.every((n,i) => n === bytes.get('scan.png')[i]), 'Download did not retrieve the original image');
      if (dialog.open) close();
      await open(replies, 'form.pdf');
      await until(() => centerIs(stage()?.querySelector('canvas')), 'PDF worker did not render the expected page');
      const pageButton = label => [...dialog.querySelectorAll('button')].find(b => b.textContent === label);
      await until(() => pageButton('다음 페이지') && !pageButton('다음 페이지').disabled, 'Missing next page control');
      checkPageFit();
      pageButton('다음 페이지').click();
      await until(() => centerIs(stage()?.querySelector('canvas'), 'red') && !pageButton('이전 페이지').disabled, 'Next PDF page was not rendered');
      checkPageFit();
      pageButton('이전 페이지').click();
      await until(() => centerIs(stage()?.querySelector('canvas')), 'Previous PDF page was not restored');
      checkPageFit();
      close();

      view('tab-files').click();
      const area = view('conversation-items');
      await until(() => area.querySelector('button[aria-label="scan.png 미리보기"]'), 'Files tab did not list attachments');
      await until(() => centerIs(thumb(area, 'form.pdf')), 'Files tab did not preview PDF page one before click');
      const unsupported = area.querySelector('button[aria-label="other.bin 다운로드"]');
      check(unsupported, 'Unsupported file missing its existing download action');
      unsupported.click();
      await until(() => downloads.length === 2, 'Unsupported file did not download');
      check(downloads[1].name === 'other.bin', 'Wrong original downloaded');
      await open(area, 'scan.png');
      await until(() => stage()?.querySelector('img')?.naturalWidth === 1, 'File list image did not load');
      revoked = 'scan.png';
      downloadButton().click();
      await until(() => !stage()?.querySelector('img') && (!dialog.open || downloadButton()?.disabled), 'Revoked preview remained downloadable');
      check(downloads.length === 2, 'Revoked attachment was downloaded');
      if (dialog.open) close();

      await open(area, 'damaged.png');
      await until(() => !stage()?.querySelector('img')?.naturalWidth && downloadButton() && !downloadButton().disabled && dialog.textContent.includes('미리보'), 'Invalid image missing download alternative');
      close();
      await open(area, 'blocked.png');
      await until(() => !dialog.open || (downloadButton()?.disabled && stage()?.textContent.includes('권한')), 'Missing authorization failure');
      if (dialog.open) close();
      delayReads = true;
      await open(area, 'slow.png');
      await until(() => typeof resume === 'function', 'Delayed read was never made');
      close();
      resume();
      await new Promise(resolve => setTimeout(resolve, 80));
      check(!dialog.open && !dialog.querySelector('.file-preview-stage img') && downloads.length === 2, 'Late fetch reopened or downloaded a closed preview');
    } finally { document.removeEventListener('click', capture, true); URL.createObjectURL = createUrl; }
  }
  return {response, exercise};
}
