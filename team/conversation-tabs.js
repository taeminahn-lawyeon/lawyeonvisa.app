(() => {
  'use strict';
  const tabs = document.getElementById('conversation-tabs');
  const chat = document.getElementById('conversation-chat');
  const panel = document.getElementById('conversation-items');
  if (!tabs || !chat || !panel) return;
  const bookmarks = document.getElementById('room-bookmarks');
  const buttons = [...tabs.querySelectorAll('[role=tab]')];
  const list = panel.querySelector('ul');
  const status = panel.querySelector('[role=status]');
  const more = panel.querySelector('button');
  const dateFormat = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', year:'numeric', month:'short', day:'numeric'});
  let app, channel, session, generation = 0, view = 'messages';
  let next = null, loading = false, pages = 0, firstPage = '', retryAppend = null;
  const buttonFor = name => buttons.find(button => button.dataset.view === name);
  const isWork = name => name === 'canvas' || name === 'tasks';
  function node(tag, cls, text) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text) element.textContent = text;
    return element;
  }
  function reset() {
    generation++;
    loading = false; retryAppend = null;
    next = null; pages = 0; firstPage = '';
    list.replaceChildren(); status.textContent = ''; more.hidden = true;
    panel.removeAttribute('aria-busy');
  }
  function select(name) {
    if (name === view || (name !== 'messages' && (!channel || buttonFor(name).hidden))) return;
    reset(); view = name;
    for (const button of buttons) {
      const active = button.dataset.view === view;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    chat.hidden = view !== 'messages';
    panel.hidden = view === 'messages' || view === 'bookmarks' || isWork(view);
    if (bookmarks) {
      bookmarks.hidden = view !== 'bookmarks';
      if (bookmarks.hidden) window.PersonalWorkspace?.clearBookmarks();
      else void window.PersonalWorkspace?.bookmarksPanel(bookmarks,channel);
    }
    window.ChannelWork?.show(isWork(view) ? view : null);
    if (!panel.hidden) {
      panel.setAttribute('aria-labelledby', buttonFor(view).id);
      panel.scrollTop = 0;
      void load(false);
    }
  }
  function setContext(active, marker, files, pins, work = false, personal = false) {
    if (channel?.id !== active?.id || session !== marker) {
      select('messages'); reset();
    }
    channel = active; session = marker;
    window.ChannelWork?.context(active, marker, work);
    buttonFor('files').hidden = !files;
    buttonFor('pins').hidden = !pins;
    buttonFor('canvas').hidden = buttonFor('tasks').hidden = !work;
    if (buttonFor('bookmarks')) buttonFor('bookmarks').hidden = !personal;
    tabs.hidden = !channel || (!files && !pins && !work && !personal);
    if (buttonFor(view).hidden || tabs.hidden) select('messages');
  }
  function fileItem(file) {
    const item = node('li','conversation-file');
    const download = node('button','conversation-filename',file.name);
    download.type = 'button'; download.title = file.name;
    const label = node('span','conversation-download-label','다운로드');
    label.setAttribute('aria-hidden','true'); download.append(label);
    download.setAttribute('aria-label', file.name + ' 다운로드');
    const channelId = channel.id;
    download.addEventListener('click', () => app.saveFile(file, channelId, download));
    const info = node('span','conversation-file-meta',[app.fileSize(file.size),file.author_name,dateFormat.format(new Date(file.created_at))].filter(Boolean).join(' · '));
    const source = node('a','conversation-source','원문 보기');
    const href = new URL(location.href);
    href.search = ''; href.hash = '';
    href.searchParams.set('channel',channelId);
    href.searchParams.set('thread',file.root_id);
    href.searchParams.set('message',file.message_id);
    source.href = href.href;
    source.setAttribute('aria-label',file.name + '이 첨부된 메시지 보기');
    source.addEventListener('click',event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      select('messages'); app.openThread(file.root_id, file.message_id);
      document.getElementById('replies')?.focus({preventScroll:true});
    });
    item.append(download,info,source); return item;
  }
  function pinItem(message) {
    const item = node('li','conversation-pin');
    item.append(app.resultButton(message)); return item;
  }
  async function load(append, quiet = false) {
    if (!channel || !app || view === 'messages' || loading || (append && !next)) return;
    const version = generation, channelId = channel.id;
    loading = true; more.disabled = true;
    if (!quiet) { status.textContent = '불러오는 중…'; panel.setAttribute('aria-busy','true'); }
    try {
      const files = view === 'files';
      const params = {channel:channelId, ...(files ? {} : {view:'pins'}), ...(append ? next : {})};
      const data = await app.api(app.path(files ? 'conversation-files' : 'message-list',params));
      if (version !== generation) return;
      const rows = files ? data.files : data.messages;
      const signature = JSON.stringify([rows,data.next]);
      if (!append && quiet && firstPage === signature && retryAppend === null) return;
      if (!append) { firstPage = signature; pages = 0; }
      const items = rows.map(files ? fileItem : pinItem);
      if (append) list.append(...items); else list.replaceChildren(...items);
      next = data.next; pages++; retryAppend = null;
      more.textContent = '더 보기'; more.hidden = !next;
      status.textContent = list.childElementCount ? '' : (files ? '이 대화에 공유한 파일이 없습니다.' : '이 대화에 고정한 메시지가 없습니다.');
    } catch (err) {
      if (version !== generation || app.authError(err)) return;
      if (err.status === 403 || err.status === 404) {
        list.replaceChildren(); next = null; pages = 0; firstPage = '';
      }
      retryAppend = append && Boolean(next); status.textContent = err.message;
      more.textContent = '다시 시도'; more.hidden = false;
    } finally {
      if (version === generation) { loading = false; more.disabled = false; panel.removeAttribute('aria-busy'); }
    }
  }
  function init(hooks) {
    app = hooks;
    window.ChannelWork?.init(hooks);
    buttons.forEach(button => button.addEventListener('click',() => select(button.dataset.view)));
    tabs.addEventListener('keydown',event => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      const available = buttons.filter(button => !button.hidden);
      const i = available.indexOf(event.target);
      if (i < 0) return;
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? available.length-1 :
        (i+(event.key === 'ArrowRight' ? 1 : -1)+available.length)%available.length;
      event.preventDefault(); available[index].focus(); select(available[index].dataset.view);
    });
    more.addEventListener('click',() => load(retryAppend ?? Boolean(next)));
  }
  window.ConversationTabs = {init,setContext,messages:() => select('messages'),
    refresh() {
      if (view === 'bookmarks') return window.PersonalWorkspace?.refreshBookmarks();
      if (isWork(view)) return window.ChannelWork?.refresh();
      if (pages === 1 && retryAppend === null && panel.scrollTop < 60) return load(false,true);
    }};
})();
