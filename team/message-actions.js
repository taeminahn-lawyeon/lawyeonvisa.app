(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  let app, enabled = false, openMenu = null;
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
    if (!enabled) dismiss();
    if (byId('saved-open')) byId('saved-open').hidden = !enabled;
    if (byId('pins-open')) byId('pins-open').hidden = !enabled || !app?.getChannel();
  }
  function clear() { dismiss(); setEnabled(false); }
  function current(ctx) {
    return enabled && app.getSession() === ctx.session && app.getChannel()?.id === ctx.channel.id;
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
  function editOrDelete(ctx, action) {
    const edit = action === 'edit';
    const modal = app.beginDialog(edit ? '메시지 수정' : '메시지를 삭제하시겠습니까?');
    const form = node('form', 'message-change-form');
    let input;
    if (edit) {
      input = node('textarea', 'message-edit-input');
      input.maxLength = 12000; input.rows = 5;
      input.value = ctx.row.attachment_only ? '' : ctx.row.body;
      input.setAttribute('aria-label', '수정할 메시지');
      form.append(input);
    } else {
      form.append(node('p', 'delete-message-note', '본문과 첨부파일은 대화에서 사라지고 기존 스레드 답글은 보존됩니다.'));
    }
    const error = node('p', 'dialog-error');
    error.setAttribute('role', 'alert');
    const footer = node('div', 'message-action-footer');
    const submit = node('button', edit ? 'primary' : 'message-delete-confirm', edit ? '저장' : '삭제');
    submit.type = 'submit';
    footer.append(control('취소', () => app.closeDialog(), 'secondary'), submit);
    form.append(error, footer); modal.body.append(form);
    if (edit) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    else footer.firstElementChild.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.textContent = '';
      const data = {revision: ctx.row.revision};
      if (edit) {
        data.body = input.value.trim();
        if (!data.body && !ctx.row.attachments?.length && !ctx.row.files?.length && !ctx.row.attachment_only) {
          error.textContent = '메시지를 입력해 주세요.'; input.focus(); return;
        }
      }
      submit.disabled = true;
      try {
        await change(ctx, action, data);
        if (!modal.current() || !current(ctx)) return;
        app.closeDialog(); app.notify(edit ? '메시지를 수정했습니다.' : '메시지를 삭제했습니다.');
        void app.sync();
      } catch (err) {
        if (modal.current() && current(ctx) && !app.authError(err)) error.textContent = feedback(err);
      } finally { submit.disabled = false; }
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
  function attach(meta, row, channel) {
    if (!app || !channel || row.deleted_at) return;
    if (row.edited_at) meta.append(node('span', 'message-edited', '수정됨'));
    if (row.pinned) meta.append(node('span', 'message-marker', '고정됨'));
    if (row.saved) meta.append(node('span', 'message-marker', '저장됨'));
    const bar = node('span', 'message-actions');
    const trigger = control('···', open, 'message-more');
    trigger.title = '메시지 작업'; trigger.setAttribute('aria-label', '메시지 작업');
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
    bar.append(trigger); meta.append(bar);
    function open() {
      if (openMenu?.trigger === trigger) { dismiss(); return; }
      dismiss();
      const ctx = {row, channel, session: app.getSession()};
      const menu = node('span', 'message-menu');
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', '메시지 작업');
      function item(label, callback, danger = false) {
        const btn = control(label, () => { dismiss(); callback(); });
        btn.setAttribute('role', 'menuitem');
        if (danger) btn.classList.add('is-danger');
        menu.append(btn);
      }
      item('메시지 링크 복사', () => copyLink(row, channel));
      if (enabled && Number.isInteger(row.revision)) {
        item(row.saved ? '저장 취소' : '나중을 위해 저장', () => toggle(ctx, 'save', !row.saved));
        if (channel.can_post !== false) {
          item(row.pinned ? '고정 해제' : '대화에 고정', () => toggle(ctx, 'pin', !row.pinned));
          if (row.is_own) {
            item('메시지 수정', () => editOrDelete(ctx, 'edit'));
            item('메시지 삭제', () => editOrDelete(ctx, 'delete'), true);
          }
        }
      }
      bar.append(menu); trigger.setAttribute('aria-expanded', 'true');
      const scrollArea = bar.closest('.message-list')?.getBoundingClientRect();
      const visibleBottom = Math.min(innerHeight, scrollArea?.bottom ?? innerHeight);
      const spaceAbove = bar.getBoundingClientRect().top - (scrollArea?.top ?? 0);
      if (menu.getBoundingClientRect().bottom > visibleBottom - 8 && spaceAbove > menu.offsetHeight) {
        menu.classList.add('opens-up');
      }
      openMenu = { trigger, menu };
      menu.firstElementChild.focus({preventScroll:true});
    }
  }
  async function list(view) {
    if (!enabled) return;
    const channel = app.getChannel();
    if (view === 'pins' && !channel) return;
    const modal = app.beginDialog(view === 'pins' ? '고정한 메시지' : '저장한 메시지');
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
        const params = {view, ...(view === 'pins' ? {channel:channel.id} : {}), ...cursor};
        const data = await app.api(app.path('message-list', params));
        if (!modal.current() || session !== app.getSession()) return;
        for (const message of data.messages) holder.append(app.resultButton(message));
        status.textContent = holder.childElementCount ? '' : (view === 'pins' ? '이 대화에 고정한 메시지가 없습니다.' : '저장한 메시지가 없습니다.');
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
    byId('pins-open')?.addEventListener('click', () => list('pins'));
    byId('saved-open')?.addEventListener('click', () => list('saved'));
    document.addEventListener('click', e => {
      if (openMenu && !openMenu.trigger.parentElement?.contains(e.target)) dismiss();
    });
    document.addEventListener('keydown', e => {
      if (!openMenu) return;
      if (e.key === 'Escape') { e.preventDefault(); dismiss(true); return; }
      if (!openMenu.menu.contains(e.target) || !['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
      const options = Array.from(openMenu.menu.children);
      const index = options.indexOf(e.target);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1
        : (index + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length;
      e.preventDefault(); options[next].focus();
    }, true);
  }
  window.MessengerActions = { init, attach, setEnabled, clear };
})();
