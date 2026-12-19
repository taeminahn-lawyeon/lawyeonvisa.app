// Keep each list's navigation local to its section. No extra history entries.
(function () {
  'use strict';
  const pageSize = 8;
  const ko = document.documentElement.lang === 'ko';

  function init(list) {
    const section = list.closest('section');
    const title = section.querySelector('h2').textContent.trim();
    const rows = Array.from(list.querySelectorAll('.doc-row'));
    const empty = section.querySelector('.doc-empty');
    const filters = section.querySelector('.cat-toggle');
    // English cases previously had no filters. Keep that compact layout while they fit.
    if (filters.hidden && rows.length > pageSize) filters.hidden = false;
    const tabs = Array.from(filters.querySelectorAll('.ct'));
    const categories = tabs.map(tab => tab.dataset.cat);
    const isInsight = section.id === 'insights';
    const key = 'homeList:' + document.documentElement.lang + ':' + list.id;

    const pager = document.createElement('nav');
    pager.className = 'list-pager';
    pager.setAttribute('aria-label', title + (ko ? ' 페이지' : ' pages'));
    pager.hidden = true;
    function arrow(direction, label) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-controls', list.id);
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        if (button.disabled) return;
        render(category, page + direction);
        const first = list.querySelector('.doc-row:not(.hidden)');
        if (first) first.focus({ preventScroll: true });
        section.querySelector('.list-head').scrollIntoView({ block: 'start' });
      });
      return button;
    }
    const previous = arrow(-1, ko ? '이전 페이지' : 'Previous page');
    const next = arrow(1, ko ? '다음 페이지' : 'Next page');
    const count = document.createElement('span');
    count.className = 'pager-count';
    count.setAttribute('aria-hidden', 'true');
    const status = document.createElement('span');
    status.className = 'pager-status';
    status.setAttribute('role', 'status');
    pager.append(previous, count, next, status);
    list.after(pager);

    let category, page;
    function render(cat, requestedPage, fromTab = false) {
      category = cat;
      const matches = rows.filter(row => cat === 'all' || row.dataset.cat === cat);
      const total = Math.ceil(matches.length / pageSize);
      page = Math.max(1, Math.min(requestedPage, total));
      const start = (page - 1) * pageSize;
      const visible = new Set(matches.slice(start, start + pageSize));
      rows.forEach(row => row.classList.toggle('hidden', !visible.has(row)));
      tabs.forEach(tab => {
        const active = tab.dataset.cat === cat;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-pressed', String(active));
      });
      empty.style.display = matches.length ? 'none' : '';
      pager.hidden = total <= 1;
      previous.disabled = page === 1;
      next.disabled = page >= total;
      count.textContent = page + ' / ' + total;
      status.textContent = ko ? '전체 ' + total + '페이지 중 ' + page + '페이지' : 'Page ' + page + ' of ' + total;

      // Back/forward should use this history entry. A link from the article
      // to the list creates a new entry, so also retain the selection per tab.
      const selection = { category, page };
      try {
        const url = new URL(location.href);
        if (isInsight && (fromTab || url.searchParams.get('cat') === 'admin')) {
          url.searchParams.set('cat', cat);
          if (fromTab) url.hash = section.id;
        }
        history.replaceState({ ...history.state, [key]: selection }, '', url);
      } catch (_) {}
      try {
        sessionStorage.setItem(key, JSON.stringify(selection));
        if (isInsight) sessionStorage.setItem('insightCat', category);
      } catch (_) {}
    }

    function restore() {
      const entry = history.state && history.state[key];
      let last, oldCategory;
      try {
        last = JSON.parse(sessionStorage.getItem(key));
        if (isInsight) oldCategory = sessionStorage.getItem('insightCat');
      } catch (_) {}
      const query = isInsight && new URLSearchParams(location.search).get('cat');
      // The old Administrative Affairs link led to the pension refund article.
      // The separate Recent Cases list still has its own admin category.
      const normalize = value => isInsight && value === 'admin' ? 'residence' : value;
      const cat = filters.hidden ? 'all' :
        [query, entry?.category, last?.category, oldCategory].map(normalize).find(c => categories.includes(c)) || categories[0];
      const returning = document.referrer.startsWith(location.origin + '/') || location.hash === '#' + section.id;
      const saved = entry || (returning && last);
      render(cat, saved?.category === cat && Number.isInteger(saved.page) ? saved.page : 1);
      const active = filters.querySelector('.ct.active');
      if (active && filters.scrollWidth > filters.clientWidth) {
        filters.scrollLeft += active.getBoundingClientRect().left - filters.getBoundingClientRect().left;
      }
    }

    tabs.forEach(tab => tab.addEventListener('click', () => {
      if (category !== tab.dataset.cat) render(tab.dataset.cat, 1, true);
    }));
    restore();
    window.addEventListener('popstate', event => {
      if (event.state && event.state[key]) restore();
    });
  }

  document.querySelectorAll('#insightList, #case-list').forEach(init);
})();
