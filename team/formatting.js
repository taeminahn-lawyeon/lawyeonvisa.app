(() => {
  'use strict';

  const tags = { '**': 'strong', '*': 'strong', '__': 'strong', '_': 'em', '~~': 's', '~': 's' };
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

  function renderedOutlineLine(line, visible) {
    const item = parseOutlineLine(visible);
    if (!item || line === visible) return item;

    // A bold heading may include its number. Remove the visible prefix while
    // retaining any styles that continue across the marker into the item text.
    const tag = /<(\/?)([bius])>/y, active = new Set();
    let offset = 0, consumed = 0, markerMarks = '';
    const markerStart = visible.search(/\S/u);
    while (consumed < visible.length - item.content.length) {
      tag.lastIndex = offset;
      const match = tag.exec(line);
      if (match) {
        if (match[1]) active.delete(match[2]);
        else active.add(match[2]);
        offset = tag.lastIndex;
      } else {
        if (consumed === markerStart) markerMarks = [...active].join('');
        offset++;
        consumed++;
      }
    }
    const opening = [...active].map(mark => '<' + mark + '>').join('');
    return {...item, content: opening + line.slice(offset), markerMarks};
  }

  function appendBlankLines(target, count) {
    const space = document.createElement('div');
    space.setAttribute('aria-hidden', 'true');
    space.style.blockSize = count + 'lh';
    target.append(space);
  }

  function appendOutline(target, outlines, gaps, index, appendText, rich) {
    const stack = [];
    while (index < outlines.length && outlines[index]) {
      const item = outlines[index++];
      while (stack.length && stack.at(-1).depth > item.depth) stack.pop();
      let frame = stack.at(-1);
      if (frame?.depth === item.depth && frame.ordered !== item.ordered) {
        stack.pop();
        frame = stack.at(-1);
      }
      if (!frame || frame.depth < item.depth) {
        const list = document.createElement(item.ordered ? 'ol' : 'ul');
        list.className = 'message-outline';
        list.dataset.depth = String(item.depth);
        const skipped = item.depth - (frame ? frame.depth + 1 : 0);
        if (skipped) list.style.setProperty('--outline-skipped', String(skipped));
        if (item.ordered && item.number !== 1) list.start = item.number;
        (frame ? frame.lastItem : target).append(list);
        frame = {depth: item.depth, ordered: item.ordered, list, lastItem: null, digits: 1};
        stack.push(frame);
      }
      const li = document.createElement('li');
      if (item.ordered) {
        li.value = item.number;
        const digits = String(item.number).length;
        if (digits > frame.digits) {
          frame.digits = digits;
          frame.list.style.setProperty('--outline-extra', (digits - 1) + 'ch');
        }
      }
      if (item.markerMarks) li.dataset.markerMarks = item.markerMarks;
      inline(li, item.content, appendText, false, rich);
      frame.list.append(li);
      frame.lastItem = li;
      if (gaps.has(index)) {
        const start = index;
        while (index < outlines.length && !outlines[index]) index++;
        // The blank rows belong between these items. Keep them out of the
        // list's numbering and leave its nesting stack intact.
        appendBlankLines(li, index - start);
      }
    }
    return index;
  }

  function render(target, source, appendText) {
    if (!source) return;
    const rich=source.startsWith(richPrefix);
    if(rich)source=source.slice(richPrefix.length);
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const visibleLines = rich ? lines.map(line => plainText(richPrefix + line)) : lines;
    const outlines = lines.map((line, i) => renderedOutlineLine(line, visibleLines[i]));
    const gaps = outlineGapStarts(visibleLines, outlines);
    let index = 0;
    while (index < lines.length) {
      const line = lines[index], fence = line.match(fenceLine);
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
      } else if (outlines[index]) {
        index = appendOutline(target, outlines, gaps, index, appendText, rich);
      } else if (!visibleLines[index].trim()) {
        const start = index++;
        while (index < lines.length && !visibleLines[index].trim()) index++;
        appendBlankLines(target, index - start);
      } else if (quoteLine.test(line)) {
        const block = document.createElement('blockquote'), value = [];
        while (index < lines.length && quoteLine.test(lines[index])) {
          value.push(lines[index++].replace(quoteLine, '$1'));
        }
        inline(block, value.join('\n'), appendText,false,rich); target.append(block);
      } else {
        const part = document.createElement('div'), value = [lines[index++]];
        while (index < lines.length && !fenceLine.test(lines[index]) && !outlines[index] && !quoteLine.test(lines[index])) {
          value.push(lines[index++]);
        }
        inline(part, value.join('\n'), appendText,false,rich);
        if (!part.hasChildNodes()) part.append(document.createElement('br'));
        target.append(part);
      }
    }
  }


  const bullets = ['●', '○', '·'];

  function parseOutlineLine(line) {
    const match = /^([ \t]*)(\((\d{1,9})\)|(\d{1,9})([.)])|[-+*•●○◦·])(?:[ \t]+|$)/u.exec(line);
    if (!match) return null;
    const [, indent, marker, enclosed, digits, suffix] = match;
    const implied = enclosed || marker === '·' ? 2 : suffix === ')' || marker === '○' || marker === '◦' ? 1 : 0;
    const spaces = indent.replace(/\t/gu, '  ').length;
    const depth = Math.min(2, Math.max(implied, Math.floor(spaces / 2)));
    return {depth, ordered: Boolean(enclosed || digits), number: enclosed || digits ? Number(enclosed || digits) : null,
      prefix: match[0], content: line.slice(match[0].length)};
  }

  function outlinePrefix(depth, ordered, number) {
    const marker = !ordered ? bullets[depth] : depth === 0 ? number + '.' : depth === 1 ? number + ')' : '(' + number + ')';
    return '  '.repeat(depth) + marker + ' ';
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
      if (text) document.execCommand('insertText',false,text);
      else if (from !== to) document.execCommand('delete');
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

  // Blank lines can separate complete lists or add space within the same outline.
  // Numbering after a gap tells us whether the author continued or restarted it.
  function outlineGapStarts(lines, items) {
    const gaps = new Set(), ancestors = [];
    let index = 0;
    while (index < lines.length) {
      if (!lines[index].trim()) {
        const first = index;
        while (index < lines.length && !lines[index].trim()) index++;
        const previous = items[first - 1], next = items[index];
        const peer = next && ancestors[next.depth];
        if (previous && next && (next.depth > previous.depth ||
            (peer?.ordered === next.ordered && (!next.ordered || next.number === peer.number + 1)))) {
          gaps.add(first);
        } else {
          ancestors.length = 0;
        }
      } else {
        const item = items[index++];
        if (item) {
          ancestors.length = item.depth + 1;
          ancestors[item.depth] = item;
        } else {
          ancestors.length = 0;
        }
      }
    }
    return gaps;
  }

  function outlineRows(value) {
    let offset = 0, fenceWidth = 0;
    const lines = value.split('\n');
    const rows = lines.map(line => {
      const fence = line.match(fenceLine);
      const inCode = Boolean(fenceWidth || fence);
      if (fenceWidth) {
        if (/^`+$/u.test(line.trim()) && line.trim().length >= fenceWidth) fenceWidth = 0;
      } else if (fence) fenceWidth = fence[1].length;
      const row = {offset, line, item: inCode ? null : parseOutlineLine(line), inCode};
      offset += line.length + 1;
      return row;
    });
    const gaps = outlineGapStarts(lines, rows.map(row => row.item));
    for (const first of gaps) {
      for (let i = first; i < rows.length && !rows[i].line.trim(); i++) rows[i].spacer = true;
    }
    return rows;
  }

  function showLengthLimit(field) {
    const notice = field.form?.querySelector('[role=alert]');
    if (notice) notice.textContent = '메시지는 ' + field.maxLength.toLocaleString('ko-KR') + '자까지 입력할 수 있습니다.';
  }

  function replaceOutlinePrefixes(field, edits, start, end) {
    const previous = field.value, rich = field instanceof MessageEditor;
    const delta = edits.reduce((sum, edit) => sum + edit.insert.length - edit.cut, 0);
    if (field.maxLength >= 0 && (field.plainText ?? previous).length + delta > field.maxLength) {
      showLengthLimit(field);
      return;
    }
    function mapped(position) {
      let delta = 0;
      for (const {from, cut, insert} of edits) {
        if (position < from) break;
        delta += insert.length - Math.min(cut, position - from);
      }
      return position + delta;
    }
    // Edit only the prefixes. Replacing a whole line also replaces its inline styles.
    // Synchronize a multi-line change once so that drafts cannot save a partial renumbering.
    const deferInput = event => event.stopImmediatePropagation();
    if (rich) field.addEventListener('input', deferInput, true);
    try {
      for (const {from, cut, insert} of edits.slice().reverse()) {
        field.setRangeText(insert, from, from + cut);
      }
    } finally {
      if (rich) field.removeEventListener('input', deferInput, true);
    }
    if (rich && encodeBody(field).length > field.maxLength) {
      field.savedValue = null;
      field.value = previous;
      field.setSelectionRange(start, end);
      showLengthLimit(field);
      return;
    }
    field.focus({preventScroll:true});
    field.setSelectionRange(mapped(start), mapped(end));
    field.dispatchEvent(new Event('input', {bubbles:true}));
  }

  function editOutline(field, action) {
    const value = field.plainText ?? field.value;
    const start = field.selectionStart ?? value.length, end = field.selectionEnd ?? start;
    const rows = outlineRows(value);
    const first = rows.findLastIndex(row => row.offset <= start);
    const last = rows.findLastIndex(row => row.offset <= Math.max(start, end - 1));
    const selected = rows.slice(first, last + 1);
    const move = action === 'indent' || action === 'outdent';
    if (move && !selected.some(({item}) => item && (action === 'indent' ? item.depth < 2 : item.depth > 0))) return false;
    const ordered = action === 'number';
    const remove = !move && selected.every(row => row.item?.ordered === ordered);
    const edits = [], numbers = [], changed = [], oldNumbers = [], oldStarts = [];
    for (const [i, row] of rows.entries()) {
      const {item, line, offset} = row;
      const active = i >= first && i <= last;
      if (row.inCode || (!item && (move || !active))) {
        if (row.inCode || (!line.trim() && !row.spacer)) { numbers.length = changed.length = oldNumbers.length = oldStarts.length = 0; }
        continue;
      }
      const oldDepth = item?.depth ?? 0;
      const previousNumber = oldNumbers[oldDepth];
      oldNumbers.length = oldStarts.length = oldDepth + 1;
      if (previousNumber == null) oldStarts[oldDepth] = item?.number ?? 1;
      oldNumbers[oldDepth] = item?.number;
      let depth = oldDepth, numbered = item?.ordered ?? ordered;
      let number = item?.number, prefix = item?.prefix ?? '';
      if (active && move) depth = Math.max(0, Math.min(2, oldDepth + (action === 'indent' ? 1 : -1)));
      if (active && !move) numbered = ordered;
      if (active && remove) {
        edits.push({from:offset, cut:prefix.length, insert:''});
        changed[oldDepth] = true;
        continue;
      }
      const transformed = depth !== oldDepth || (active && !move && (!item || numbered !== item.ordered));
      if (transformed) {
        changed[oldDepth] = changed[depth] = true;
        number = (numbers[depth] ?? 0) + 1;
      } else if (numbered && changed[depth]) {
        if (previousNumber != null && number !== previousNumber + 1) changed[depth] = false;
        else number = (numbers[depth] ?? oldStarts[depth] - 1) + 1;
      }
      if (transformed || (numbered && item && number !== item.number)) {
        const insert = outlinePrefix(depth, numbered, number);
        edits.push({from:offset, cut:prefix.length, insert});
      }
      numbers.length = changed.length = depth + 1;
      numbers[depth] = numbered ? number : undefined;
      // If an item moves inward, subsequent siblings at its former level must close the gap.
      if (depth !== oldDepth) changed[oldDepth] = true;
    }
    if (edits.length) replaceOutlinePrefixes(field, edits, start, end);
    return true;
  }

  function continueOutline(field) {
    const value = field.plainText ?? field.value, start = field.selectionStart, end = field.selectionEnd;
    if (start == null || start !== end) return false;
    const rows = outlineRows(value);
    const index = rows.findLastIndex(row => row.offset <= start);
    const row = rows[index], item = row?.item;
    if (!item || start < row.offset + item.prefix.length) return false;
    if (!item.content.trim()) {
      replaceOutlinePrefixes(field, [{from:row.offset, cut:item.prefix.length, insert:''}], start, end);
    } else {
      const insert = '\n' + outlinePrefix(item.depth, item.ordered, item.number + 1);
      const edits = [{from:start, cut:0, insert}];
      if (item.ordered) {
        let next = item.number + 1;
        for (const sibling of rows.slice(index + 1)) {
          if (!sibling.item) {
            if (sibling.inCode || (!sibling.line.trim() && !sibling.spacer)) break;
            continue;
          }
          if (sibling.item.depth > item.depth) continue;
          if (sibling.item.depth < item.depth || sibling.item.number !== next) break;
          edits.push({from:sibling.offset, cut:sibling.item.prefix.length, insert:outlinePrefix(item.depth, true, next + 1)});
          next++;
        }
      }
      replaceOutlinePrefixes(field, edits, start, end);
    }
    return true;
  }

  function insertOutlineGap(field) {
    const caret = field.selectionStart;
    if (caret == null || caret !== field.selectionEnd) return false;
    const value = field.plainText ?? field.value;
    const rows = outlineRows(value);
    const index = rows.findLastIndex(row => row.offset <= caret);
    const row = rows[index];
    if (!row?.item) return false;

    // At either side of a parent/child boundary, insert the spacer before the
    // child. Editing at the child caret itself could split its number or text.
    let parent;
    if (caret === row.offset + row.line.length && rows[index + 1]?.item?.depth > row.item.depth) {
      parent = row;
    } else if (caret <= row.offset + row.item.prefix.length && rows[index - 1]?.item?.depth < row.item.depth) {
      parent = rows[index - 1];
    } else {
      return false;
    }
    if (field.maxLength >= 0 && field.value.length >= field.maxLength) {
      showLengthLimit(field);
      return true;
    }
    // At the beginning of the child, the browser inserts a single soft break
    // even when the parent and child are separate editable DIVs. Inserting a
    // paragraph at the end of the parent would also split its block or marks.
    const from = parent.offset + parent.line.length + 1;
    field.setSelectionRange(from, from);
    if (field instanceof MessageEditor) {
      document.execCommand('insertLineBreak');
    } else {
      field.setRangeText('\n', from, from);
      field.dispatchEvent(new Event('input', {bubbles:true}));
    }
    field.setSelectionRange(from, from);
    return true;
  }

  function decorateSelection(field, kind) {
    if (kind === 'bullet' || kind === 'number') { editOutline(field, kind); return; }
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
      const prefix = /^> /u;
      const remove = lines.every(line => prefix.test(line));
      let offset = from;
      selectFrom = start; selectTo = end;
      replacement = lines.map((line, i) => {
        const existing = line.match(prefix)?.[0] || '';
        const insert = remove || existing ? '' : '> ';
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
      showLengthLimit(field);
      return;
    }
    field.setRangeText(replacement, from, to);
    field.focus({ preventScroll: true });
    field.setSelectionRange(selectFrom, selectTo);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function shortcut(field,e) {
    if (field.readOnly || e.isComposing || e.keyCode===229 || e.defaultPrevented || e.altKey ||
        window.MessengerSocial?.isSelecting(field)) return;
    if (!e.ctrlKey && !e.metaKey) {
      if (e.shiftKey && (e.key === 'Tab' || e.key === 'Enter') && insertOutlineGap(field)) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Tab' && editOutline(field, e.shiftKey ? 'outdent' : 'indent')) e.preventDefault();
      if (e.key === 'Enter' && e.shiftKey && continueOutline(field)) e.preventDefault();
      return;
    }
    if (e.shiftKey) return;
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
    field.addEventListener('keydown',event=>{
      if(!composing)shortcut(field,event);
    });
  }

  function inlineEditor(textarea) {
    const field=createEditor(textarea);
    if(field instanceof MessageEditor)bindClipboard(field);
    let composing = false;
    field.addEventListener('compositionstart', () => { composing = true; });
    field.addEventListener('compositionend', () => { composing = false; });
    field.addEventListener('keydown', event => { if (!composing) shortcut(field, event); });
    return field;
  }
  window.MessengerFormatting = Object.freeze({ render, bind, plainText, inlineEditor });
})();
