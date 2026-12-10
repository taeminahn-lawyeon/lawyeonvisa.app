(() => {
  'use strict';

  const tags = { '**': 'strong', '*': 'strong', '__': 'strong', '_': 'em', '~~': 's', '~': 's' };
  const listLine = /^ {0,3}([-+*]|\d{1,9}[.)])[ \t]+(.*)$/u;
  const quoteLine = /^ {0,3}>[ \t]?(.*)$/u;
  const fenceLine = /^ {0,3}(`{3,})(?:[\w.+#-]+)?[ \t]*$/u;

  function inline(target, text, appendText) {
    const tokens = /\\[\\*_`~#>+.!()\[\]-]|https?:\/\/[^\s<>"']+|```[^`\n]*```|`[^`\n]+`|\*\*|__|~~|[*_~]/giu;
    const stack = [{ mark: '', content: target }];
    let offset = 0, match;
    while ((match = tokens.exec(text))) {
      const frame = stack.at(-1);
      const mark = match[0], at = match.index;
      if (at > offset) appendText(frame.content, text.slice(offset, at));
      if (mark.startsWith('\\')) {
        frame.content.append(mark.slice(1));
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
        code.textContent = value.join('\n'); block.append(code); target.append(block);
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
          inline(li, item[2], appendText); block.append(li); index++;
        }
        target.append(block);
      } else if (quoteLine.test(line)) {
        const block = document.createElement('blockquote'), value = [];
        while (index < lines.length && quoteLine.test(lines[index])) {
          value.push(lines[index++].replace(quoteLine, '$1'));
        }
        inline(block, value.join('\n'), appendText); target.append(block);
      } else {
        const part = document.createElement('div'), value = [lines[index++]];
        while (index < lines.length && !fenceLine.test(lines[index]) && !listLine.test(lines[index]) && !quoteLine.test(lines[index])) {
          value.push(lines[index++]);
        }
        inline(part, value.join('\n'), appendText);
        if (!part.hasChildNodes()) part.append(document.createElement('br'));
        target.append(part);
      }
    }
  }

  const options = [
    ['bold', '굵게', 'B'], ['italic', '기울임', 'I'], ['strike', '취소선', 'S'],
    ['code', '인라인 코드', '</>'], ['fence', '코드 블록', '{ }'],
    ['quote', '인용', '❝'], ['bullet', '글머리 기호 목록', '• 목록'], ['number', '번호 목록', '1. 목록']
  ];

  function decorateSelection(field, kind) {
    const value = field.value, start = field.selectionStart, end = field.selectionEnd;
    const selected = value.slice(start, end);
    let from = start, to = end, replacement, selectFrom, selectTo;
    const wrapper = { bold: '*', italic: '_', strike: '~', code: '`' }[kind];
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
    for (const [kind, name, caption] of options) {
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
    field.addEventListener('keydown', e => {
      if (composing || e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      const kind = { b: 'bold', i: 'italic' }[e.key.toLowerCase()];
      if (kind) { e.preventDefault(); decorateSelection(field, kind); }
    });
  }

  window.MessengerFormatting = Object.freeze({ render, bind });
})();
