// Private derivatives live only in this page and are cleared on channel or account changes.
(() => {
  'use strict';
  const pixelLimit = 40_000_000, dimensionLimit = 16384;
  const maxInput = 10 * 1024 * 1024, maxThumbnail = 160 * 1024;
  const maxCacheBytes = 4 * 1024 * 1024, maxCacheItems = 48;
  const records = new Map(), views = new Map(), cache = new Map(), waiting = new Set();
  let cachedBytes = 0, running = 0, pdfRunning = false, observer, mutations;

  function allowedDimensions(width, height) {
    return width > 0 && height > 0 && width <= dimensionLimit && height <= dimensionLimit
      && width * height <= pixelLimit;
  }

  function imageDimensions(bytes, type) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (i, le = false) => v.getUint16(i, le);
    const u32 = (i, le = false) => v.getUint32(i, le);
    const tag = i => String.fromCharCode(...bytes.subarray(i,i+4));
    if (type === 'image/png' && tag(12) === 'IHDR') return [u32(16), u32(20)];
    if (type === 'image/gif') return [u16(6,true), u16(8,true)];
    if (type === 'image/bmp') return u32(14,true) === 12 ? [u16(18,true), u16(20,true)]
      : [v.getInt32(18,true), Math.abs(v.getInt32(22,true))];
    if (type === 'image/webp') {
      const format = tag(12);
      if (format === 'VP8X') return [(u32(24,true) & 0xffffff)+1, (u32(26,true) >>> 8)+1];
      if (format === 'VP8L' && bytes[20] === 0x2f) {
        const bits = u32(21,true);
        return [(bits & 16383)+1, ((bits >>> 14) & 16383)+1];
      }
      if (format === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a)
        return [u16(26,true) & 16383, u16(28,true) & 16383];
    }
    if (type === 'image/jpeg') {
      for (let i=2; i+4<=bytes.length;) {
        if (bytes[i++] !== 0xff) return null;
        while (i<bytes.length && bytes[i] === 0xff) i++;
        const marker=bytes[i++], size=u16(i);
        if (size < 2 || marker === 0xda || marker === 0xd9) return null;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker))
          return [u16(i+5),u16(i+3)];
        i+=size;
      }
    }
    if (type === 'image/tiff') {
      const le = bytes[0] === 0x49, offset = u32(4,le), count = u16(offset,le);
      if (u16(2,le) !== 42 || count>2048 || offset+2+count*12>bytes.length) return null;
      let width=0,height=0;
      for (let i=offset+2;i<offset+2+count*12;i+=12) {
        const key=u16(i,le), format=u16(i+2,le);
        if ((key!==256 && key!==257) || u32(i+4,le)!==1 || (format!==3 && format!==4)) continue;
        const value=format===3 ? u16(i+8,le) : u32(i+8,le);
        if (key===256) width=value; else height=value;
      }
      return [width,height];
    }
    if (['image/avif','image/heic','image/heif'].includes(type)) {
      // Inspect actual image-property boxes. Never find dimensions by searching binary image data.
      let largest=null, boxes=0, invalid=false;
      function walk(start,end,level) {
        for (let p=start;p+8<=end && !invalid;) {
          if (++boxes>4096) { invalid=true; break; }
          const size=u32(p), name=tag(p+4), next=size===0 ? end : p+size;
          if ((size!==0 && size<8) || next<=p) break;
          if (level===3 && name==='ispe' && p+20<=end && p+20<=next) {
            const pair=[u32(p+12),u32(p+16)];
            if (!allowedDimensions(...pair)) invalid=true;
            if (!largest || pair[0]*pair[1]>largest[0]*largest[1]) largest=pair;
          } else if ((level===0 && name==='meta') || (level===1 && name==='iprp') || (level===2 && name==='ipco')) {
            if (next>end) { invalid=true; break; }
            walk(p+8+(name==='meta'?4:0),next,level+1);
          }
          p=next;
        }
      }
      walk(0,bytes.length,0);
      return invalid ? null : largest;
    }
    return null;
  }

  async function dimensions(blob,type) {
    if (!blob || !blob.size || blob.size>maxInput) return null;
    const variableHeader = ['image/jpeg','image/tiff','image/avif','image/heic','image/heif'].includes(type);
    const bytes=new Uint8Array(await blob.slice(0,variableHeader ? 512*1024 : 40).arrayBuffer());
    try {
      const pair=imageDimensions(bytes,type);
      return pair && allowedDimensions(...pair) ? pair : null;
    } catch { return null; }
  }
  const withinImageBounds = async (blob,type) => Boolean(await dimensions(blob,type));
  function check(signal) {
    if (signal.aborted) throw new DOMException('취소했습니다.','AbortError');
  }
  async function imageThumbnail(blob,type,signal) {
    const size=await dimensions(blob,type);
    check(signal);
    if (!size) return null;
    const typed=blob.slice(0,blob.size,type);
    let source, temporaryUrl;
    try {
      if (typeof createImageBitmap==='function') {
        const width=Math.max(1,Math.round(size[0]*Math.min(1,256/Math.max(...size))));
        try { source=await createImageBitmap(typed,{resizeWidth:width,resizeQuality:'medium'}); }
        catch { check(signal); }
      }
      if (!source) {
        if (size[0]*size[1]>16_000_000) return null;
        source=new Image();
        temporaryUrl=URL.createObjectURL(typed);
        source.src=temporaryUrl;
        const stop=()=>source.removeAttribute('src');
        signal.addEventListener('abort',stop,{once:true});
        try { await source.decode(); } finally { signal.removeEventListener('abort',stop); }
      }
      check(signal);
      const width=source.naturalWidth || source.width, height=source.naturalHeight || source.height;
      const scale=Math.min(1,192/width,144/height);
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(width*scale)); canvas.height=Math.max(1,Math.round(height*scale));
      canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
      return await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    } finally {
      source?.close?.();
      if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    }
  }

  function visible(record) {
    return !document.hidden && [...record.views].some(view=>view.visible && view.button.isConnected);
  }
  function paint(view,url) {
    if (!url) { view.box.replaceChildren(); return; }
    if (view.box.firstChild?.src === url) return;
    const image=document.createElement('img');
    image.className='file-thumbnail-image'; image.alt=''; image.decoding='async'; image.src=url;
    view.box.hidden=false; view.box.replaceChildren(image);
  }
  function release(record) {
    if (!record.url) return;
    for (const view of record.views) paint(view,null);
    URL.revokeObjectURL(record.url); record.url='';
    cachedBytes-=record.size; cache.delete(record);
  }
  function discardUnused(record) {
    if (!record.views.size && !record.controller && !record.url) records.delete(record.id);
  }
  function trim() {
    while (cachedBytes>maxCacheBytes || cache.size>maxCacheItems) {
      const oldest=[...cache.keys()].find(r=>!visible(r)) || cache.keys().next().value;
      release(oldest); discardUnused(oldest);
    }
  }
  function evict(id) {
    const record=records.get(id);
    if (!record) return;
    record.denied=true;
    waiting.delete(record); record.controller?.abort(); release(record);
    for (const v of record.views) v.box.hidden=true;
  }
  function show(view) {
    const r=view.record;
    if (r.denied) { view.box.hidden=true; return; }
    if (r.url) {
      cache.delete(r); cache.set(r,true); paint(view,r.url);
    } else if (!r.controller && Date.now()>=r.retryAfter) {
      waiting.add(r);
    }
  }
  async function load(record,read,signal) {
    const blob=await read(signal);
    check(signal);
    if (!blob || !blob.size || blob.size>maxInput) return null;
    if (record.pdf) {
      if (!await window.MessengerFilePreview.pdfHeader(blob)) return null;
      check(signal);
      const {renderPdfThumbnail}=await import('/team/pdf-preview.js?v=1');
      check(signal);
      return renderPdfThumbnail(blob,signal);
    }
    const type=await window.MessengerFilePreview.imageType(blob,record.name);
    check(signal);
    return type ? imageThumbnail(blob,type,signal) : null;
  }
  async function run(record,read) {
    const controller=new AbortController();
    record.controller=controller; running++;
    if (record.pdf) pdfRunning=true;
    try {
      const result=await load(record,read,controller.signal);
      check(controller.signal);
      if (records.get(record.id)!==record) return;
      if (!result || result.size>maxThumbnail || !result.size) {
        evict(record.id); return;
      }
      record.url=URL.createObjectURL(result); record.size=result.size;
      cachedBytes+=result.size; cache.set(record,true);
      for (const view of record.views) if (view.visible && view.button.isConnected) paint(view,record.url);
      trim();
    } catch (error) {
      if (!controller.signal.aborted && records.get(record.id)===record) {
        if ([401,403,404].includes(error?.status)) evict(record.id);
        else {
          record.retryAfter=Date.now()+30_000;
          for (const v of record.views) v.box.hidden=true;
        }
      }
    } finally {
      running--; if (record.pdf) pdfRunning=false;
      record.controller=null;
      if (records.get(record.id)===record) {
        discardUnused(record);
        if (controller.signal.aborted && !record.denied && visible(record)) waiting.add(record);
      }
      pump();
    }
  }
  function pump() {
    if (document.hidden) return;
    for (const r of waiting) {
      if (running>=2) return;
      if (r.pdf && pdfRunning) continue;
      waiting.delete(r);
      if (r.denied || r.controller || r.url) continue;
      const v=[...r.views].find(view=>view.visible && view.button.isConnected);
      if (v) void run(r,v.read);
    }
  }
  function stopWhenHidden(r) {
    if (!r.controller || visible(r) || r.stopTimer) return;
    // The timeline can replace every row while refreshing. Let a replacement observer adopt the job.
    r.stopTimer=setTimeout(()=>{
      r.stopTimer=0;
      if (!visible(r)) r.controller?.abort();
    },200);
  }
  function prune() {
    for (const [button,v] of views) {
      if (button.isConnected) continue;
      observer.unobserve(button); views.delete(button); v.record.views.delete(v);
      paint(v,null); stopWhenHidden(v.record); discardUnused(v.record);
    }
  }
  function observe() {
    if (observer) return;
    observer=new IntersectionObserver(entries=>{
      for (const entry of entries) {
        const v=views.get(entry.target);
        if (!v) continue;
        v.visible=entry.isIntersecting && entry.intersectionRect.width>0 && entry.intersectionRect.height>0;
        if (v.visible) show(v);
        else { paint(v,null); stopWhenHidden(v.record); }
      }
      pump();
    });
    mutations=new MutationObserver(changes=>{
      if (changes.some(change=>change.removedNodes.length)) prune();
    });
    mutations.observe(document.body,{childList:true,subtree:true});
  }
  function attach(button,file,read) {
    if (!window.IntersectionObserver || !file?.id || !window.MessengerFilePreview?.supports(file.name)
      || file.size>maxInput || views.has(button)) return;
    observe();
    let record=records.get(file.id);
    if (!record) {
      record={id:file.id,name:file.name,pdf:/\.pdf$/i.test(file.name),views:new Set(),url:'',retryAfter:0};
      records.set(file.id,record);
    }
    const box=document.createElement('span');
    box.className='file-thumbnail'; box.setAttribute('aria-hidden','true'); box.hidden=Boolean(record.denied);
    button.prepend(box);
    const view={button,box,read,record,visible:false};
    views.set(button,view); record.views.add(view); observer.observe(button);
  }
  function clear() {
    observer?.disconnect(); mutations?.disconnect(); observer=mutations=null;
    waiting.clear();
    for (const r of records.values()) {
      clearTimeout(r.stopTimer); r.controller?.abort(); release(r);
      for (const v of r.views) v.box.remove();
    }
    views.clear(); records.clear(); cache.clear(); cachedBytes=0;
  }
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) {
      for (const r of records.values()) r.controller?.abort();
    } else {
      for (const v of views.values()) if (v.visible && v.button.isConnected) show(v);
      pump();
    }
  });
  window.MessengerFileThumbnails={attach,clear,evict,withinImageBounds};
})();
