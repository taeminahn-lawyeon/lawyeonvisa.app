(() => {
  'use strict';

  const tags = { '**': 'strong', '*': 'strong', '__': 'strong', '_': 'em', '~~': 's', '~': 's' };
  const listLine = /^ {0,3}([-+*]|\d{1,9}[.)])[ \t]+(.*)$/u;
  const quoteLine = /^ {0,3}>[ \t]?(.*)$/u;
  const fenceLine = /^ {0,3}(`{3,})(?:[\w.+#-]+)?[ \t]*$/u;

  const {richPrefix,plainText}=window.MessengerRichText;
  function inline(target, text, appendText, onlyRichTags=false, rich=false) {
    if(rich && !onlyRichTags) {
      // Decode the editor's own marks first. A literal unmatched Markdown '*' inside bold
      // text must not consume the closing bold mark.
      inline(target,text,(container,part)=>inline(container,part,appendText),true,true);
      return;
    }
    const tokens = onlyRichTags ? /\\\\|\\<\/?[bius]>|<\/?[bius]>/g :
      /\\[\\*_`~#>+.!()\[\]-]|https?:\/\/[^\s<>"']+|```[^`\n]*```|`[^`\n]+`|\*\*|__|~~|[*_~]/giu;
    const stack = [{ mark: '', content: target }];
    let offset = 0, match;
    while ((match = tokens.exec(text))) {
      const frame = stack.at(-1);
      const mark = match[0], at = match.index;
      if (at > offset) appendText(frame.content, text.slice(offset, at));
      if (mark.startsWith('\\')) {
        frame.content.append(mark.slice(1));
      } else if (mark.startsWith('<')) {
        if (Object.hasOwn(richTags,mark) && stack.length<16) {
          stack.push({mark,content:document.createDocumentFragment()});
        } else if (mark==='</'+frame.mark.slice(1) && Object.hasOwn(richTags,frame.mark)) {
          const styled=document.createElement(richTags[frame.mark]);
          styled.append(stack.pop().content);
          stack.at(-1).content.append(styled);
        } else frame.content.append(mark);
      } else if (/^https?:/iu.test(mark)) {
        // Keep markup *inside* a URL intact. A delimiter around the whole link belongs to the surrounding text.
        let end = tokens.lastIndex;
        for (const open of stack.slice(1).reverse()) {
          if (text.slice(at, end).endsWith(open.mark)) end -= open.mark.length;
          else break;
        }
        appendText(frame.content, text.slice(at, end)); tokens.lastIndex = end;
      } else if (mark.startsWith('`')) {
        const width = mark.startsWith('```') ? 3 : 1;
        const code = document.createElement('code');
        code.textContent = mark.slice(width, -width);
        frame.content.append(code);
      } else if (frame.mark === mark && !/\s/u.test(text[at - 1] || ' ')) {
        const styled = document.createElement(tags[mark]);
        styled.append(stack.pop().content);
        stack.at(-1).content.append(styled);
      } else if (stack.length < 10 && !/\s/u.test(text[tokens.lastIndex] || ' ') &&
                 (mark !== '_' || !/[a-z0-9]/iu.test(text[at - 1] || ' ') || !/[a-z0-9]/iu.test(text[tokens.lastIndex]))) {
        stack.push({ mark, content: document.createDocumentFragment() });
      } else {
        frame.content.append(mark);
      }
      offset = tokens.lastIndex;
    }
    if (offset < text.length) appendText(stack.at(-1).content, text.slice(offset));
    while (stack.length > 1) {
      const { mark, content } = stack.pop();
      stack.at(-1).content.append(mark, content);
    }
  }

  function render(target, source, appendText) {
    if (!source) return;
    const rich=source.startsWith(richPrefix);
    if(rich)source=source.slice(richPrefix.length);
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    let index = 0;
    while (index < lines.length) {
      const line = lines[index], fence = line.match(fenceLine), list = line.match(listLine);
      if (fence) {
        const code = document.createElement('code'), block = document.createElement('pre');
        const value = [];
        index++;
        while (index < lines.length) {
          const end = lines[index].trim();
          if (/^`+$/u.test(end) && end.length >= fence[1].length) { index++; break; }
          value.push(lines[index++]);
        }
        code.textContent = rich ? plainText(richPrefix+value.join('\n')) : value.join('\n'); block.append(code); target.append(block);
      } else if (list) {
        const ordered = /^\d/u.test(list[1]), block = document.createElement(ordered ? 'ol' : 'ul');
        let expected = ordered ? parseInt(list[1], 10) : 0;
        if (ordered && expected !== 1) block.start = expected;
        while (index < lines.length) {
          const item = lines[index].match(listLine);
          if (!item || /^\d/u.test(item[1]) !== ordered) break;
          const li = document.createElement('li');
          if (ordered) {
            const value = parseInt(item[1], 10);
            if (value !== expected) li.value = value;
            expected = value + 1;
          }
          inline(li, item[2], appendText,false,rich); block.append(li); index++;
        }
        target.append(block);
      } else if (quoteLine.test(line)) {
        const block = document.createElement('blockquote'), value = [];
        while (index < lines.length && quoteLine.test(lines[index])) {
          value.push(lines[index++].replace(quoteLine, '$1'));
        }
        inline(block, value.join('\n'), appendText,false,rich); target.append(block);
      } else {
        const part = document.createElement('div'), value = [lines[index++]];
        while (index < lines.length && !fenceLine.test(lines[index]) && !listLine.test(lines[index]) && !quoteLine.test(lines[index])) {
          value.push(lines[index++]);
        }
        inline(part, value.join('\n'), appendText,false,rich);
        if (!part.hasChildNodes()) part.append(document.createElement('br'));
        target.append(part);
      }
    }
  }


  const commands = {bold:'bold', italic:'italic', underline:'underline', strike:'strikeThrough'};
  const richTags = {'<b>':'strong','<i>':'em','<u>':'u','<s>':'s'};
  const tagNames = {B:'b',STRONG:'b',I:'i',EM:'i',U:'u',S:'s',STRIKE:'s'};
  const block = node => node && /^(DIV|P|LI)$/.test(node.nodeName);

  // Text, line breaks and their DOM positions are shared by serialization and mention replacement.
  function runsOf(root) {
    const runs=[];
    function visit(parent, marks) {
      Array.from(parent.childNodes).forEach((node,i)=>{
        if(i && (block(node) || block(node.previousSibling))) {
          runs.push({text:'\n', marks:[], start:[parent,i], end:[node,0]});
        }
        if(node.nodeType===Node.TEXT_NODE) {
          if(node.length)runs.push({text:node.data.replace(/\u00a0/g,' '), marks, start:[node,0], end:[node,node.length]});
        } else if(node.nodeName==='BR') {
          // Browsers append a caret placeholder to the end of an empty line.
          if(node.nextSibling || (!block(parent) && parent!==root)) {
            runs.push({text:'\n',marks:[],start:[parent,i],end:[parent,i+1]});
          }
        } else if(node.nodeType===Node.ELEMENT_NODE) {
          const next=new Set(marks), name=tagNames[node.nodeName];
          if(name)next.add(name);
          const style=node.style;
          if(style.fontWeight==='bold'||Number(style.fontWeight)>=600)next.add('b');
          if(style.fontWeight==='normal')next.delete('b');
          if(style.fontStyle==='italic')next.add('i');
          if(style.fontStyle==='normal')next.delete('i');
          if(style.textDecorationLine.includes('underline'))next.add('u');
          if(style.textDecorationLine.includes('line-through'))next.add('s');
          visit(node,[...next]);
        }
      });
    }
    visit(root,[]);
    return runs;
  }

  function encodeBody(root) {
    const parts=[];
    let open=[];
    function switchTo(marks) {
      let shared=0;
      while(shared<open.length && shared<marks.length && open[shared]===marks[shared])shared++;
      for(let i=open.length-1;i>=shared;i--)parts.push('</'+open[i]+'>');
      for(const mark of marks.slice(shared))parts.push('<'+mark+'>');
      open=marks;
    }
    const runs=runsOf(root);
    const plain=runs.map(run=>run.text).join('');
    if(!plain.trim() || (!plain.startsWith(richPrefix) && !runs.some(run=>run.marks.length)))return plain;
    for(const run of runs) {
      const chunks=run.text.split('\n');
      chunks.forEach((line,i)=>{
        if(i){switchTo([]);parts.push('\n');}
        if(line){switchTo(run.marks);parts.push(line.replace(/\\|<\/?[bius]>/g, token=>'\\'+token));}
      });
    }
    switchTo([]);
    return richPrefix+parts.join('');
  }

  class MessageEditor extends HTMLElement {
    static formAssociated=true;
    constructor() {
      super();
      this.internals=this.attachInternals();
      this.savedValue='';
    }
    get form(){return this.internals.form;}
    get maxLength(){return Number(this.getAttribute('maxlength')) || 12000;}
    get readOnly(){return this.contentEditable==='false';}
    set readOnly(readOnly){this.contentEditable=String(!readOnly);this.setAttribute('aria-readonly',String(readOnly));}
    get placeholder(){return this.getAttribute('placeholder') || '';}
    set placeholder(text){this.setAttribute('placeholder',text);}
    get value(){return this.savedValue;}
    set value(source) {
      const value=String(source ?? '');
      if(value===this.savedValue && (value || !this.childNodes.length))return;
      this.replaceChildren();
      if(value.startsWith(richPrefix))inline(this,value.slice(richPrefix.length),(target,part)=>target.append(part),true,true);
      else if(value)this.append(value);
      this.save(value);
    }
    save(value) {
      this.savedValue=value;
      this.internals.setFormValue(value);
    }
    get plainText(){return runsOf(this).map(run=>run.text).join('');}
    get selectionStart(){return this.selectionOffset('start');}
    get selectionEnd(){return this.selectionOffset('end');}
    selectionOffset(side) {
      const selection=window.getSelection();
      if(!selection?.rangeCount)return null;
      const selected=selection.getRangeAt(0), container=selected[side+'Container'];
      if(!this.contains(container))return null;
      const offset=selected[side+'Offset'], point=document.createRange();
      point.setStart(container,offset);
      point.collapse(true);
      let position=0;
      for(const run of runsOf(this)) {
        if(run.start[0]===container && container.nodeType===Node.TEXT_NODE)return position+offset;
        if(point.comparePoint(...run.end)>0)break;
        position+=run.text.length;
      }
      return position;
    }
    setSelectionRange(start,end) {
      const runs=runsOf(this);
      function pointAt(offset,fallback) {
        for(const run of runs) {
          if(offset===0)return run.start;
          if(offset<=run.text.length)return run.start[0].nodeType===Node.TEXT_NODE ?
            [run.start[0],offset] : run.end;
          offset-=run.text.length;
        }
        return runs.at(-1)?.end || [fallback,0];
      }
      const range=document.createRange(), selection=window.getSelection();
      range.setStart(...pointAt(start,this));
      range.setEnd(...pointAt(end,this));
      selection.removeAllRanges();selection.addRange(range);
    }
    setRangeText(text,from,to,mode) {
      this.focus();
      this.setSelectionRange(from,to);
      document.execCommand('insertText',false,text);
      if(mode==='end')this.setSelectionRange(from+text.length,from+text.length);
    }
    formResetCallback(){this.value='';}
  }

  function createEditor(textarea) {
      if(!window.customElements?.get('message-editor'))return textarea;
      const editor=document.createElement('message-editor');
      for(const key of ['name','class','maxlength','aria-label','placeholder']) {
        if(textarea.hasAttribute(key))editor.setAttribute(key,textarea.getAttribute(key));
      }
      editor.contentEditable='true';
      editor.setAttribute('role','textbox');
      editor.setAttribute('aria-multiline','true');
      editor.spellcheck=true;
      editor.value=textarea.value;
      if(textarea.parentNode)textarea.replaceWith(editor);
      function syncValue(event) {
        const value=encodeBody(editor);
        if(value.length>editor.maxLength && !event.isComposing) {
          const previous=editor.savedValue;
          editor.savedValue=null;
          editor.value=previous;
          editor.setSelectionRange(editor.plainText.length,editor.plainText.length);
          const error=editor.form?.querySelector('[role=alert]');
          if(error)error.textContent='메시지는 '+editor.maxLength.toLocaleString('ko-KR')+'자까지 입력할 수 있습니다.';
        } else if(value.length<=editor.maxLength)editor.save(value);
      }
      editor.addEventListener('input',syncValue);
      editor.addEventListener('compositionend',syncValue);
      editor.addEventListener('keydown',event=>shortcut(editor,event));
      return editor;
  }
  if(window.customElements && 'attachInternals' in HTMLElement.prototype) {
    customElements.define('message-editor',MessageEditor);
    for(const textarea of document.querySelectorAll('.composer textarea[name=body]'))createEditor(textarea);
  }


  const options = [
    ['bold', '굵게', 'B'], ['italic', '기울임', 'I'], ['underline', '밑줄', 'U'], ['strike', '취소선', 'S'],
    ['code', '인라인 코드', '</>'], ['fence', '코드 블록', '{ }'],
    ['quote', '인용', '❝'], ['bullet', '글머리 기호 목록', '• 목록'], ['number', '번호 목록', '1. 목록']
  ];

  function decorateSelection(field, kind) {
    if(field instanceof MessageEditor && commands[kind]) {
      field.focus({preventScroll:true});
      document.execCommand(commands[kind]);
      return;
    }
    const value = field.plainText ?? field.value;
    const start = field.selectionStart ?? value.length, end = field.selectionEnd ?? start;
    const selected = value.slice(start, end);
    let from = start, to = end, replacement, selectFrom, selectTo;
    const wrapper = { bold: '*', italic: '_', strike: '~', code: '`' }[kind];
    if(kind==='underline')return;
    if (wrapper && !(kind === 'code' && /[`\n]/u.test(selected))) {
      if (value.slice(start - wrapper.length, start) === wrapper && value.slice(end, end + wrapper.length) === wrapper) {
        from -= wrapper.length; to += wrapper.length; replacement = selected; selectFrom = from;
      } else {
        replacement = wrapper + selected + wrapper; selectFrom = from + wrapper.length;
      }
      selectTo = selectFrom + selected.length;
    } else if (kind === 'fence' || kind === 'code') {
      const longest = [...selected.matchAll(/`+/gu)].reduce((n, m) => Math.max(n, m[0].length + 1), 3);
      const fence = '`'.repeat(longest);
      const prefix = (start && value[start - 1] !== '\n' ? '\n' : '') + fence + '\n';
      const suffix = '\n' + fence + (end < value.length && value[end] !== '\n' ? '\n' : '');
      replacement = prefix + selected + suffix;
      selectFrom = from + prefix.length; selectTo = selectFrom + selected.length;
    } else {
      from = start ? value.lastIndexOf('\n', start - 1) + 1 : 0;
      const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
      const boundary = value.indexOf('\n', last);
      to = boundary === -1 ? value.length : boundary;
      const lines = value.slice(from, to).split('\n');
      const prefix = kind === 'quote' ? /^> /u : kind === 'bullet' ? /^[-+*] /u : /^\d+[.)] /u;
      const remove = lines.every(line => prefix.test(line));
      let offset = from;
      selectFrom = start; selectTo = end;
      replacement = lines.map((line, i) => {
        const existing = line.match(prefix)?.[0] || '';
        const insert = remove || existing ? '' : kind === 'quote' ? '> ' : kind === 'bullet' ? '- ' : (i + 1) + '. ';
        const cut = remove ? existing.length : 0;
        for (const [pos, first] of [[start, true], [end, false]]) {
          if (pos >= offset) {
            const delta = insert.length - Math.min(cut, pos - offset);
            if (first) selectFrom += delta; else selectTo += delta;
          }
        }
        offset += line.length + 1;
        return insert + line.slice(cut);
      }).join('\n');
    }
    if (field.maxLength >= 0 && value.length + replacement.length - (to - from) > field.maxLength) {
      const notice = field.form?.querySelector('[role=alert]');
      if (notice) notice.textContent = '메시지는 ' + field.maxLength.toLocaleString('ko-KR') + '자까지 입력할 수 있습니다.';
      return;
    }
    field.setRangeText(replacement, from, to);
    field.focus({ preventScroll: true });
    field.setSelectionRange(selectFrom, selectTo);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function shortcut(field,e) {
    if (field.readOnly || e.isComposing || e.keyCode===229 || e.defaultPrevented || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey))return;
    const kind={b:'bold',i:'italic',u:'underline'}[e.key.toLowerCase()] ||
      {KeyB:'bold',KeyI:'italic',KeyU:'underline'}[e.code];
    if(kind){e.preventDefault();decorateSelection(field,kind);}
  }
  function bindClipboard(field) {
      // File pastes are handled by the attachment listener registered before this one.
      field.addEventListener('paste',event=>{
        if(field.readOnly || event.defaultPrevented || !event.clipboardData)return;
        event.preventDefault();
        const plain=event.clipboardData.getData('text/plain');
        if(plain)document.execCommand('insertText',false,plain);
      });
      field.addEventListener('drop',event=>{
        event.preventDefault();
        if(field.readOnly || event.dataTransfer?.files.length)return;
        const plain=event.dataTransfer?.getData('text/plain');
        if(!plain)return;
        field.focus();
        const point=document.caretPositionFromPoint?.(event.clientX,event.clientY);
        const range=point ? null : document.caretRangeFromPoint?.(event.clientX,event.clientY);
        if(point && field.contains(point.offsetNode))window.getSelection().collapse(point.offsetNode,point.offset);
        else if(range && field.contains(range.startContainer))window.getSelection().collapse(range.startContainer,range.startOffset);
        document.execCommand('insertText',false,plain);
      });
  }
  function bind(form) {
    const field = form.elements.body, controls = form.querySelector('.composer-controls');
    const toggle = document.createElement('button'), bar = document.createElement('div');
    const label = '텍스트 서식';
    toggle.type = 'button'; toggle.className = 'format-toggle'; toggle.textContent = 'Aa';
    toggle.title = label; toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', 'false');
    bar.id = form.id + '-formats'; bar.className = 'format-options'; bar.hidden = true;
    bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', label);
    toggle.setAttribute('aria-controls', bar.id);
    controls.querySelector('.attach-button').after(toggle); field.before(bar);
    let composing = false;
    field.addEventListener('compositionstart', () => { composing = true; });
    field.addEventListener('compositionend', () => { composing = false; });
    if(field instanceof MessageEditor)bindClipboard(field);
    for (const [kind, name, caption] of options) {
      if(kind==='underline' && !(field instanceof MessageEditor))continue;
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'format-option format-' + kind;
      btn.title = name; btn.setAttribute('aria-label', name); btn.textContent = caption;
      btn.addEventListener('pointerdown', e => { if (e.button === 0) e.preventDefault(); });
      btn.addEventListener('click', () => { if (!composing) decorateSelection(field, kind); });
      bar.append(btn);
    }
    toggle.addEventListener('pointerdown', e => { if (e.button === 0 && document.activeElement === field) e.preventDefault(); });
    toggle.addEventListener('click', () => {
      bar.hidden = !bar.hidden; toggle.setAttribute('aria-expanded', String(!bar.hidden));
      if (!bar.hidden && document.activeElement === toggle) bar.firstElementChild.focus();
    });
    bar.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); bar.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); }
    });
    if(!(field instanceof MessageEditor))field.addEventListener('keydown',event=>{
      if(!composing)shortcut(field,event);
    });
  }

  function inlineEditor(textarea) {
    const field=createEditor(textarea);
    if(field instanceof MessageEditor)bindClipboard(field);
    return field;
  }
  window.MessengerFormatting = Object.freeze({ render, bind, plainText, inlineEditor });
})();
