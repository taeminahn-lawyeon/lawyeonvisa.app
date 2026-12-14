(() => {
  'use strict';

  const baseEmojis = new Map([
    ['👍', '좋아요'], ['✅', '확인'], ['👀', '보는 중'], ['🙌', '잘했어요'],
    ['❤️', '하트'], ['🎉', '축하해요'], ['🙏', '감사해요'], ['💡', '아이디어']
  ]);
  let emojis = new Map(baseEmojis), categories = new Map();
  function setReactionLibrary(rows) {
    const next = new Map(baseEmojis), groups = new Map();
    if (Array.isArray(rows)) for (const item of rows) {
      if (typeof item?.emoji === 'string' && typeof item.label === 'string' && typeof item.category === 'string') {
        next.set(item.emoji,item.label); groups.set(item.emoji,item.category);
      }
    }
    emojis = next; categories = groups;
  }
  const bindings = new WeakMap();
  let popup = null;
  let nextId = 0;

  function button(className, label, text) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.setAttribute('aria-label', label);
    element.title = label;
    element.textContent = text;
    return element;
  }

  function dismiss() {
    if (!popup) return;
    const {anchor, panel, cleanup} = popup;
    popup = null;
    cleanup();
    panel.remove();
    anchor.setAttribute('aria-expanded', 'false');
    anchor.removeAttribute('aria-controls');
    anchor.removeAttribute('aria-activedescendant');
  }

  function position() {
    if (!popup) return;
    const {anchor, panel} = popup;
    if (!anchor.isConnected || !anchor.getClientRects().length) {
      dismiss();
      return;
    }
    const box = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || document.documentElement.clientWidth;
    const height = viewport?.height || document.documentElement.clientHeight;
    panel.style.maxWidth = Math.max(0, width - 16) + 'px';
    panel.style.maxHeight = Math.max(0, Math.min(280, height - 16)) + 'px';
    const rect = panel.getBoundingClientRect();
    const above = box.top - top;
    const below = top + height - box.bottom;
    const desiredY = above >= rect.height + 6 || above > below ? box.top - rect.height - 6 : box.bottom + 6;
    const toolbar = popup.kind === 'emoji' && anchor.closest('.message-actions');
    const desiredX = toolbar ? toolbar.getBoundingClientRect().right - rect.width : box.left;
    panel.style.left = Math.max(left + 8, Math.min(desiredX, left + width - rect.width - 8)) + 'px';
    panel.style.top = Math.max(top + 8, Math.min(desiredY, top + height - rect.height - 8)) + 'px';
  }

  function openPopup(anchor, panel, kind) {
    dismiss();
    panel.id = 'team-social-list-' + ++nextId;
    panel.style.position = 'fixed';
    document.body.append(panel);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', panel.id);
    const listeners = new AbortController();
    const {signal} = listeners;
    const outside = event => {
      if (!anchor.contains(event.target) && !panel.contains(event.target)) dismiss();
    };
    document.addEventListener('pointerdown', outside, {capture: true, signal});
    document.addEventListener('focusin', outside, {signal});
    window.addEventListener('resize', position, {signal});
    document.addEventListener('scroll', position, {capture: true, passive: true, signal});
    window.visualViewport?.addEventListener('resize', position, {signal});
    window.visualViewport?.addEventListener('scroll', position, {signal});
    // A poll, channel switch, or sign-out can unmount or hide the active control.
    const observer = new MutationObserver(() => {
      if (!anchor.isConnected || !anchor.getClientRects().length) dismiss();
    });
    observer.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden']});
    popup = {anchor, panel, kind, cleanup() { listeners.abort(); observer.disconnect(); }};
    position();
  }

  function pickEmoji(anchor, current, change) {
    if (popup?.anchor === anchor) {
      dismiss();
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'team-social-picker team-emoji-picker';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', '이모지 반응 선택');
    const expanded = emojis.size > baseEmojis.size, choices = document.createElement('div');
    const search = document.createElement('input'), summary = document.createElement('span');
    let options = [];
    if (expanded) {
      panel.classList.add('team-emoji-library'); search.type='search'; search.placeholder='이름이나 이모지로 검색';
      search.setAttribute('aria-label','이모지 검색'); summary.setAttribute('role','status');
      summary.className='team-emoji-count'; choices.className='team-emoji-choices'; panel.append(search,summary,choices);
    }
    const target = expanded ? choices : panel;
    function draw() {
      target.replaceChildren(); options=[];
      const query=expanded ? search.value.trim().toLowerCase() : '';
      for (const [emoji, name] of emojis) {
      const category=categories.get(emoji) || '';
      if (query && ![emoji,name,category].some(value=>value.toLowerCase().includes(query))) continue;
      const mine = Boolean(current.find(entry => entry.emoji === emoji)?.mine);
      const choice = button('team-emoji-option', name + (mine ? ' 반응 취소' : ' 반응 추가'), emoji);
      choice.setAttribute('aria-pressed', String(mine));
      choice.addEventListener('click', () => {
        dismiss();
        anchor.focus({preventScroll: true});
        void change(emoji, !mine);
      });
      options.push(choice);
      if (expanded) choice.tabIndex=-1;
      target.append(choice);
      }
      if (expanded) summary.textContent=options.length ? options.length+'개 반응' : '일치하는 이모지가 없습니다.';
    }
    draw(); search.addEventListener('input',()=>{draw();position();});
    panel.addEventListener('keydown', event => {
      const index = options.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        anchor.focus({preventScroll: true});
      } else if (expanded && event.target===search) {
        if (event.isComposing || !options.length) return;
        if (event.key==='ArrowDown') {event.preventDefault(); options[0].focus();}
        else if (event.key==='Enter') {event.preventDefault(); options[0].click();}
      } else if (options.length && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + delta + options.length) % options.length;
        options[next].focus();
      }
    });
    openPopup(anchor, panel, 'emoji');
    (expanded ? search : options[0]).focus({preventScroll: true});
  }

  function reactions(row, {onChange}) {
    const group = document.createElement('div');
    group.className = 'team-reactions';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '메시지 반응');
    let values = row.reactions || [];
    let pending = false;
    const chips = document.createElement('span');
    chips.className = 'team-reaction-chips';
    const add = button('team-reaction-add', '이모지 반응 추가', '☺+');
    add.setAttribute('aria-expanded', 'false');
    add.addEventListener('click', () => pickEmoji(add, values, change));
    const status = document.createElement('span');
    status.className = 'team-reaction-error';
    status.setAttribute('role', 'status');
    group.append(chips, add, status);

    function render() {
      chips.replaceChildren();
      for (const entry of values) {
        if (!emojis.has(entry.emoji) || !(entry.count > 0)) continue;
        const label = emojis.get(entry.emoji) + ' ' + entry.count + '명, ' + (entry.mine ? '내 반응 취소' : '반응 추가');
        const chip = button('team-reaction' + (entry.mine ? ' is-mine' : ''), label, '');
        const glyph = document.createElement('span');
        glyph.className = 'team-reaction-emoji';
        glyph.textContent = entry.emoji;
        chip.append(glyph, ' ' + entry.count);
        chip.dataset.emoji = entry.emoji;
        chip.setAttribute('aria-pressed', String(Boolean(entry.mine)));
        chip.addEventListener('click', () => void change(entry.emoji, !entry.mine));
        chips.append(chip);
      }
    }

    async function change(emoji, active) {
      if (pending) return;
      pending = true;
      group.setAttribute('aria-busy', 'true');
      status.textContent = '';
      try {
        const updated = await onChange(emoji, active);
        if (!Array.isArray(updated)) return;
        const focused = group.contains(document.activeElement) || document.activeElement === add;
        values = updated;
        render();
        if (focused) {
          const target = [...chips.children].find(chip => chip.dataset.emoji === emoji);
          (target || add).focus({preventScroll: true});
        }
      } catch (error) {
        status.textContent = error?.message || '반응을 저장하지 못했습니다. 다시 시도해 주세요.';
      } finally {
        group.removeAttribute('aria-busy');
        pending = false;
      }
    }
    render();
    return group;
  }

  const mentionStart = /(?:^|[^\p{L}\p{N}\p{M}_@.])@([^\n\r@]{0,100})$/u;
  function queryAt(field) {
    const cursor = field.selectionStart;
    if (cursor == null || cursor !== field.selectionEnd) return null;
    const match = mentionStart.exec((field.plainText ?? field.value).slice(0, cursor));
    if (!match) return null;
    return {start: cursor - match[1].length - 1, end: cursor, query: match[1]};
  }

  function bindMentions(field, getMembers) {
    if (bindings.has(field)) return;
    const state = {composing: false, choices: [], index: 0};
    bindings.set(field, state);
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-haspopup', 'listbox');
    const isOpen = () => popup?.anchor === field && popup.kind === 'mentions';
    function select(index) {
      const range = queryAt(field);
      const name = state.choices[index];
      dismiss();
      if (!range || !name) return;
      const needsSpace = !/^\s/u.test((field.plainText ?? field.value).slice(range.end));
      field.setRangeText('@' + name + (needsSpace ? ' ' : ''), range.start, range.end, 'end');
      field.focus({preventScroll: true});
      field.dispatchEvent(new Event('input', {bubbles: true}));
    }
    function mark(index) {
      if (!isOpen()) return;
      state.index = index;
      const options = [...popup.panel.children];
      for (const [i, option] of options.entries()) option.setAttribute('aria-selected', String(i === index));
      field.setAttribute('aria-activedescendant', options[index].id);
      options[index].scrollIntoView({block: 'nearest'});
    }
    function refresh() {
      if (state.composing || document.activeElement !== field) return;
      const range = queryAt(field);
      const names = [...new Set((getMembers() || []).map(member => member.name).filter(Boolean))];
      const needle = range?.query.toLocaleLowerCase();
      const matches = range ? names.filter(name => name.toLocaleLowerCase().startsWith(needle)).slice(0, 8) : [];
      if (!matches.length) {
        if (isOpen()) dismiss();
        return;
      }
      if (isOpen() && matches.length === state.choices.length && matches.every((n, i) => n === state.choices[i])) return;
      state.choices = matches;
      const panel = document.createElement('div');
      panel.className = 'team-social-picker team-mention-picker';
      panel.setAttribute('role', 'listbox');
      panel.setAttribute('aria-label', '채널 멤버 멘션');
      matches.forEach((name, i) => {
        const option = document.createElement('div');
        option.id = 'team-mention-' + (nextId + 1) + '-' + i;
        option.className = 'team-mention-option';
        option.setAttribute('role', 'option');
        option.textContent = '@' + name;
        option.addEventListener('pointerdown', event => event.preventDefault());
        option.addEventListener('click', () => select(i));
        panel.append(option);
      });
      openPopup(field, panel, 'mentions');
      mark(0);
    }
    field.addEventListener('compositionstart', () => {
      state.composing = true;
      if (isOpen()) dismiss();
    });
    field.addEventListener('compositionend', () => { state.composing = false; refresh(); });
    field.addEventListener('input', refresh);
    field.addEventListener('click', refresh);
    field.addEventListener('blur', () => { if (isOpen()) dismiss(); });
    field.addEventListener('keyup', event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) refresh(); });
    field.addEventListener('keydown', event => {
      if (state.composing || event.isComposing || event.keyCode === 229 || !isOpen()) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Enter' || event.key === 'Tab') select(state.index);
      else if (event.key === 'Escape') dismiss();
      else mark((state.index + (event.key === 'ArrowDown' ? 1 : -1) + state.choices.length) % state.choices.length);
    }, true);
  }

  function highlight(container, members) {
    const names = [...new Set((members || []).map(member => member.name).filter(Boolean))];
    if (!names.length || !container.textContent.includes('@')) return;
    const alternatives = names.sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp('(^|[^\\p{L}\\p{N}\\p{M}_@.])(@(?:' + alternatives.join('|') + '))(?=$|[^\\p{L}\\p{N}\\p{M}_])', 'gu');
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement?.closest('a, .team-mention-token') && node.data.includes('@')) nodes.push(node);
    }
    for (const node of nodes) {
      let offset = 0;
      const fragment = document.createDocumentFragment();
      for (const match of node.data.matchAll(pattern)) {
        const start = match.index + match[1].length;
        fragment.append(node.data.slice(offset, start));
        const token = document.createElement('span');
        token.className = 'team-mention-token';
        token.textContent = match[2];
        fragment.append(token);
        offset = start + match[2].length;
      }
      if (offset) {
        fragment.append(node.data.slice(offset));
        node.replaceWith(fragment);
      }
    }
  }

  window.MessengerSocial = Object.freeze({
    reactions, bindMentions, highlight, dismiss, setReactionLibrary,
    isSelecting: field => popup?.anchor === field && popup.kind === 'mentions'
  });
})();
