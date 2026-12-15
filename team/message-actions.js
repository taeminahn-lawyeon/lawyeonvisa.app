(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  let app, enabled = false, openMenu = null, editor = null;
  const messages = new WeakMap();
  function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }
  function control(label, action, className = 'message-menu-item') {
    const result = node('button', className, label);
    result.type = 'button';
    result.addEventListener('click', action);
    return result;
  }
  function dismiss(restoreFocus = false) {
    if (!openMenu) return;
    const { menu, trigger } = openMenu;
    menu.remove(); trigger.setAttribute('aria-expanded', 'false');
    openMenu = null;
    if (restoreFocus && trigger.isConnected) trigger.focus();
  }
  function setEnabled(value) {
    enabled = value === true;
    if (!enabled) {
      dismiss();
      if (editor) endEdit(false);
    }
    if (byId('saved-open')) byId('saved-open').hidden = !enabled;
    if (byId('pins-open')) byId('pins-open').hidden = !enabled || !app?.getChannel();
  }
  function clear() { dismiss(); setEnabled(false); }
  function current(ctx) {
    return enabled && app.getSession() === ctx.session && app.getChannel()?.id === ctx.channel.id;
  }
  function canEditRow(row) {
    return !row.deleted_at && Number.isInteger(row.revision) &&
      (row.display_author === 'relo' ? row.can_edit_relo === true : row.is_own === true);
  }
  function canEdit(ctx) {
    return ctx && current(ctx) && canEditRow(ctx.row) && app.getChannel().can_post !== false;
  }
  function canDelete(ctx) {
    return canEdit(ctx) && ctx.row.is_own === true && ctx.row.display_author !== 'relo';
  }
  function feedback(err) {
    return err.status === 409 ? '다른 곳에서 메시지가 변경되었습니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.' : err.message;
  }
  async function copyLink(row, channel) {
    const url = new URL(location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('channel', channel.id);
    url.searchParams.set('thread', row.parent_id || row.id);
    url.searchParams.set('message', row.id);
    try {
      await navigator.clipboard.writeText(url.href);
      app.notify('메시지 링크를 복사했습니다.');
    } catch {
      const modal = app.beginDialog('메시지 링크');
      const input = node('input', 'message-permalink');
      input.type = 'text'; input.readOnly = true; input.value = url.href;
      input.setAttribute('aria-label', '복사할 메시지 링크');
      modal.body.append(input); input.focus(); input.select();
    }
  }
  function change(ctx, action, payload = {}) {
    if (!current(ctx)) throw new Error('현재 대화를 다시 열어주세요.');
    return app.api(app.path('message-action', {channel: ctx.channel.id}), {
      messageId: ctx.row.id, action, ...payload
    });
  }
  function editingId(holder) {
    return editor && holder.contains(editor.form) ? editor.ctx.row.id : null;
  }
  function endEdit(restoreFocus = true) {
    if (!editor) return;
    const { ctx, holder, article, form } = editor;
    editor = null;
    article.classList.remove('is-editing');
    form.remove();
    if (!current(ctx) || !article.isConnected) return;
    app.refreshView?.(holder.id);
    if (restoreFocus) {
      const restored = [...holder.querySelectorAll('article')].find(el => el.dataset.messageId === ctx.row.id);
      (restored?.querySelector('.message-more') || restored || holder).focus({preventScroll:true});
    }
  }
  function editMessage(article) {
    const ctx = article && messages.get(article.querySelector('.message-meta'));
    if (!canEdit(ctx)) return false;
    dismiss();
    if (editor?.form.isConnected) {
      editor.input.focus();
      if (editor.article !== article) app.notify('먼저 수정 중인 메시지를 저장하거나 취소해 주세요.');
      return true;
    }
    const holder = article.closest('.message-list');
    const body = article.querySelector('.message-body');
    if (!holder || !body) return false;
    const form = node('form', 'message-inline-editor');
    let input = node('textarea', 'message-edit-input');
    input.maxLength = 12000;
    input.value = ctx.row.attachment_only ? '' : ctx.row.body;
    input.rows = Math.min(8, Math.max(2, input.value.split('\n').length));
    input.setAttribute('aria-label', '수정할 메시지');
    input=window.MessengerFormatting?.inlineEditor(input) || input;
    const error = node('p', 'dialog-error');
    error.setAttribute('role', 'alert');
    const footer = node('div', 'message-action-footer');
    const cancel = control('취소', () => endEdit(), 'secondary');
    const submit = node('button', 'primary', '저장');
    submit.type = 'submit';
    footer.append(cancel, submit);
    form.append(input, error, footer); body.after(form);
    article.classList.add('is-editing');
    editor = { ctx, input, article, form, holder };
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    let composing = false;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('keydown', event => {
      if (composing || event.isComposing || event.keyCode === 229) {
        if (event.key === 'Escape') event.stopPropagation();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!submit.disabled) endEdit();
      } else if (event.target === input && event.key === 'Enter' && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (!submit.disabled) form.requestSubmit(submit);
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || !form.isConnected || !canEdit(ctx) || editor?.form !== form) return;
      const text = input.value.trim();
      if (!text && !ctx.row.attachments?.length && !ctx.row.attachment_only) {
        error.textContent = '메시지를 입력해 주세요.'; input.focus(); return;
      }
      if (text === (ctx.row.attachment_only ? '' : ctx.row.body)) { endEdit(); return; }
      error.textContent = '';
      submit.disabled = cancel.disabled = input.readOnly = true;
      try {
        await change(ctx, 'edit', {body: text, revision: ctx.row.revision});
        if (!current(ctx)) return;
        app.messageChanged?.(ctx.row.id, ctx.row.revision, {body:text, attachment_only:!text});
        if (editor?.form === form) endEdit();
        app.notify('메시지를 수정했습니다.'); void app.sync();
      } catch (err) {
        if (editor?.form === form && current(ctx) && !app.authError(err)) error.textContent = feedback(err);
      } finally { submit.disabled = cancel.disabled = input.readOnly = false; }
    });
    return true;
  }
  function confirmDelete(ctx) {
    if (!canDelete(ctx)) return;
    ctx.trigger.focus({preventScroll:true});
    const modal = app.beginDialog('메시지를 삭제하시겠습니까?');
    const form = node('form', 'message-change-form');
    form.dataset.sourceMessage=ctx.row.id;
    form.dataset.sourceRoot=ctx.row.parent_id || ctx.row.id;
    const preview = node('blockquote', 'delete-message-preview');
    preview.setAttribute('aria-label', '삭제할 메시지');
    if (!ctx.row.attachment_only && ctx.row.body) preview.append(node('p', '', window.MessengerFormatting?.plainText(ctx.row.body) ?? ctx.row.body));
    for (const file of ctx.row.attachments || []) preview.append(node('p', 'delete-file-name', file.name));
    const note = node('p', 'delete-message-note', ctx.row.parent_id
      ? '이 답글과 첨부파일이 대화에서 사라집니다.'
      : '이 메시지와 첨부파일, 스레드의 모든 답글이 함께 숨겨집니다.');
    const error = node('p', 'dialog-error');
    error.setAttribute('role', 'alert');
    const footer = node('div', 'message-action-footer');
    const cancel = control('취소', () => app.closeDialog(), 'secondary');
    const submit = node('button', 'message-delete-confirm', '삭제');
    submit.type = 'submit'; footer.append(cancel, submit);
    form.append(preview, note, error, footer); modal.body.append(form);
    cancel.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || !canDelete(ctx)) return;
      submit.disabled = cancel.disabled = true;
      error.textContent = '';
      try {
        await change(ctx, 'delete', {revision: ctx.row.revision});
        if (!current(ctx)) return;
        if (modal.current()) app.closeDialog();
        app.messageChanged?.(ctx.row.id, ctx.row.revision, {deleted_at: new Date().toISOString(),parent_id:ctx.row.parent_id});
        app.notify('메시지를 삭제했습니다.'); void app.sync();
      } catch (err) {
        if (modal.current() && current(ctx) && !app.authError(err)) error.textContent = feedback(err);
      } finally {
        submit.disabled = cancel.disabled = false;
      }
    });
  }
  async function toggle(ctx, action, active) {
    try {
      await change(ctx, action, {active});
      if (!current(ctx)) return;
      app.notify(action === 'pin' ? (active ? '대화에 메시지를 고정했습니다.' : '고정을 해제했습니다.')
        : (active ? '메시지를 저장했습니다.' : '저장 목록에서 제거했습니다.'));
      void app.sync();
    } catch (err) { if (current(ctx) && !app.authError(err)) app.notify(feedback(err)); }
  }
  function actionIcon(button, pathData) {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', pathData);
    icon.append(path);
    button.replaceChildren(icon);
  }
  // Keep the original controls and their event handlers together, even in narrow threads.
  function arrange(content) {
    const meta = content.querySelector('.message-meta');
    if (!meta) return;
    const add = content.querySelector('.team-reaction-add');
    const reply = content.querySelector('.reply-link.is-empty');
    const bar = meta.querySelector('.message-actions') || node('span', 'message-actions');
    const more = bar.querySelector('.message-more');
    if (!add && !reply && !more) return;
    const details = node('span', 'message-details');
    bar.remove();
    details.append(...meta.childNodes);
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '메시지 도구');
    meta.append(details, bar);
    if (add) {
      actionIcon(add, 'M14 2.2A10 10 0 1 0 21.8 10 M16 5h6 M19 2v6 M8 14a5 5 0 0 0 8 0 M9 10h.01 M15 10h.01');
      bar.insertBefore(add, more);
    }
    if (reply) {
      reply.title = '스레드에 답글 쓰기';
      reply.setAttribute('aria-label', reply.title);
      actionIcon(reply, 'M7 3.5h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6L5 21v-4a4 4 0 0 1-2-3.5v-6a4 4 0 0 1 4-4Z M8 9h8 M8 13h5');
      bar.insertBefore(reply, more);
    }
  }
  function attach(meta, row, channel) {
    if (!app || !channel || row.deleted_at) return;
    if (row.edited_at) meta.append(node('span', 'message-edited', '수정됨'));
    if (row.pinned) meta.append(node('span', 'message-marker', '고정됨'));
    if (row.saved) meta.append(node('span', 'message-marker', '저장됨'));
    const bar = node('span', 'message-actions');
    const trigger = control('', open, 'message-more');
    actionIcon(trigger, 'M5 12h.01 M12 12h.01 M19 12h.01');
    const ctx = {row, channel, session: app.getSession(), trigger, open};
    messages.set(meta, ctx);
    if (canDelete(ctx)) bar.classList.add('is-own');
    trigger.title = canDelete(ctx) ? '메시지 수정·삭제 및 추가 작업' :
      canEdit(ctx) ? '메시지 수정 및 추가 작업' : '메시지 작업';
    trigger.setAttribute('aria-label', '메시지 작업');
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
    bar.append(trigger); meta.append(bar);
    function open(event) {
      if (openMenu?.trigger === trigger && event?.type !== 'contextmenu') { dismiss(true); return; }
      dismiss();
      const menu = node('span', 'message-menu');
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', '메시지 작업');
      function item(label, callback, key, danger = false) {
        const btn = control(label, () => { dismiss(true); callback(); });
        btn.setAttribute('role', 'menuitem');
        if (key) {
          const shortcut = node('kbd', '', key);
          shortcut.setAttribute('aria-hidden', 'true'); btn.append(shortcut);
          btn.setAttribute('aria-keyshortcuts', key);
        }
        if (danger) btn.classList.add('is-danger');
        menu.append(btn);
      }
      const article = trigger.closest('article');
      if (canEdit(ctx)) item('메시지 수정', () => editMessage(article), 'E');
      const follow = !row.deleted_at && window.PersonalWorkspace?.followLabel(row);
      if (follow) item(follow, () => window.PersonalWorkspace.toggleFollow(row,channel));
      if (!row.deleted_at && window.MessengerSharing?.enabled()) item('메시지 전달', () => window.MessengerSharing.forward(row,channel));
      item('메시지 링크 복사', () => copyLink(row, channel));
      if (enabled && Number.isInteger(row.revision)) {
        item(row.saved ? '저장 취소' : '나중을 위해 저장', () => toggle(ctx, 'save', !row.saved));
        if (channel.can_post !== false) {
          item(row.pinned ? '고정 해제' : '대화에 고정', () => toggle(ctx, 'pin', !row.pinned));
          if (canDelete(ctx)) item('메시지 삭제', () => confirmDelete(ctx), 'Delete', true);
        }
      }
      document.body.append(menu); trigger.setAttribute('aria-expanded', 'true');
      const rect = trigger.getBoundingClientRect();
      const pointer = event?.type === 'contextmenu' && (event.clientX !== 0 || event.clientY !== 0);
      const x = pointer ? event.clientX : rect.right - menu.offsetWidth;
      const below = pointer ? event.clientY : rect.bottom + 4;
      const above = (pointer ? event.clientY : rect.top - 4) - menu.offsetHeight;
      menu.style.left = Math.max(6, Math.min(x, document.documentElement.clientWidth - menu.offsetWidth - 6)) + 'px';
      menu.style.top = Math.max(6, below + menu.offsetHeight <= innerHeight - 6 ? below : above) + 'px';
      openMenu = { trigger, menu, ctx, article };
      menu.firstElementChild.focus({preventScroll:true});
    }
  }
  async function listPins() {
    if (!enabled) return;
    const channel = app.getChannel();
    if (!channel) return;
    const modal = app.beginDialog('고정한 메시지');
    const session = app.getSession();
    const holder = node('div', 'picker-list');
    const status = node('p', 'search-status', '불러오는 중…');
    status.setAttribute('role', 'status');
    const more = control('더 보기', load, 'history-button');
    more.hidden = true;
    modal.body.append(holder, status, more);
    let cursor = null, loading = false;
    await load();
    async function load() {
      if (loading) return;
      loading = more.disabled = true;
      try {
        const params = {view:'pins', channel:channel.id, ...cursor};
        const data = await app.api(app.path('message-list', params));
        if (!modal.current() || session !== app.getSession()) return;
        for (const message of data.messages) holder.append(app.resultButton(message));
        status.textContent = holder.childElementCount ? '' : '이 대화에 고정한 메시지가 없습니다.';
        cursor = data.next;
        more.textContent = '더 보기'; more.hidden = !cursor;
      } catch (err) {
        if (modal.current() && session === app.getSession() && !app.authError(err)) {
          status.textContent = feedback(err); more.textContent = '다시 시도'; more.hidden = false;
        }
      } finally { loading = more.disabled = false; }
    }
  }
  function init(hooks) {
    app = hooks;
    byId('pins-open')?.addEventListener('click', listPins);
    document.addEventListener('click', e => {
      if (openMenu && !openMenu.menu.contains(e.target) && !openMenu.trigger.contains(e.target)) dismiss();
    });
    document.addEventListener('contextmenu', e => {
      if (e.defaultPrevented || e.shiftKey || e.target.closest?.('a, button, input, textarea, select, [contenteditable="true"]') ||
          window.getSelection()?.isCollapsed === false) return;
      const article = e.target.closest?.('article.message');
      const ctx = article && messages.get(article.querySelector('.message-meta'));
      if (ctx) { e.preventDefault(); ctx.open(e); }
    });
    document.addEventListener('scroll', e => {
      if (openMenu && !openMenu.menu.contains(e.target)) dismiss();
    }, true);
    window.addEventListener('resize', () => dismiss());
    document.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (openMenu && !openMenu.trigger.isConnected) { dismiss(); return; }
      const article = openMenu?.menu.contains(e.target) ? openMenu.article : e.target.closest?.('article.message');
      if (article && (e.target === article || openMenu?.menu.contains(e.target)) &&
          !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat) {
        const ctx = messages.get(article.querySelector('.message-meta'));
        const edit = e.key.toLowerCase() === 'e' && canEdit(ctx);
        const remove = (e.key === 'Delete' || e.key === 'Backspace') && canDelete(ctx);
        if (edit || remove) {
          e.preventDefault(); dismiss();
          if (edit) editMessage(article);
          else confirmDelete(ctx);
          return;
        }
      }
      if (!openMenu) return;
      if (e.key === 'Escape') { e.preventDefault(); dismiss(true); return; }
      if (e.key === 'Tab') { dismiss(true); return; }
      if (!openMenu.menu.contains(e.target) || !['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
      const options = Array.from(openMenu.menu.children);
      const index = options.indexOf(e.target);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1
        : (index + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length;
      e.preventDefault(); options[next].focus();
    }, true);
  }
  window.MessengerActions = { init, attach, arrange, setEnabled, clear, editMessage, editingId, canEditRow };
})();
