(() => {
  'use strict';
  const workspace = document.getElementById('workspace');
  const rail = document.getElementById('team-sidebar');
  const divider = document.getElementById('sidebar-width');
  const thread = document.getElementById('thread');
  const compact = matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)');
  const storageKey = 'lawyeon.team.sidebarWidth';
  let preferred, drag;
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(saved) && saved > 0) preferred = saved;
  } catch { /* The divider also works when browser storage is unavailable. */ }

  function bounds() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const minimum = Math.round(13 * rem);
    const threadWidth = thread.hidden ? 0 : thread.getBoundingClientRect().width;
    const maximum = Math.floor(Math.min(32 * rem, workspace.clientWidth - threadWidth - 17 * rem));
    return [minimum, Math.max(minimum, maximum)];
  }
  function update() {
    if (compact.matches || !workspace.clientWidth) return;
    const [min, max] = bounds();
    if (preferred === undefined) {
      workspace.removeAttribute('data-sidebar-width');
      workspace.style.removeProperty('--sidebar-width');
    } else {
      const width = Math.max(min, Math.min(max, preferred));
      workspace.style.setProperty('--sidebar-width', width + 'px');
      workspace.setAttribute('data-sidebar-width', '');
    }
    const width = Math.round(rail.getBoundingClientRect().width);
    divider.setAttribute('aria-valuemin', String(min));
    divider.setAttribute('aria-valuemax', String(max));
    divider.setAttribute('aria-valuenow', String(width));
    divider.setAttribute('aria-valuetext', width + '픽셀');
  }
  function change(width) {
    const [min, max] = bounds();
    preferred = Math.round(Math.max(min, Math.min(max, width)));
    update();
  }
  function save() {
    try {
      if (preferred === undefined) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(preferred));
    } catch { /* The chosen width still applies for this page. */ }
  }
  function reset() { preferred = undefined; update(); save(); }
  divider.addEventListener('keydown', event => {
    const width = rail.getBoundingClientRect().width;
    if (event.key === 'ArrowLeft') change(width - 16);
    else if (event.key === 'ArrowRight') change(width + 16);
    else if (event.key === 'Home') change(bounds()[0]);
    else if (event.key === 'End') change(bounds()[1]);
    else if (event.key === 'Enter') reset();
    else return;
    event.preventDefault(); save();
  });
  divider.addEventListener('dblclick', reset);
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    drag = {id: event.pointerId, x: event.clientX, width: rail.getBoundingClientRect().width, previous: preferred};
    divider.setPointerCapture(event.pointerId);
    divider.setAttribute('data-dragging', '');
  });
  divider.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) change(drag.width + event.clientX - drag.x);
  });
  function finish(event) {
    if (drag?.id !== event.pointerId) return;
    if (event.type === 'pointerup') {
      if (event.clientX !== drag.x) change(drag.width + event.clientX - drag.x);
    } else preferred = drag.previous;
    drag = null;
    divider.removeAttribute('data-dragging');
    update(); save();
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(event, finish);
  const sizeObserver = new ResizeObserver(update);
  sizeObserver.observe(workspace);
  sizeObserver.observe(thread);
  compact.addEventListener('change', update);
  divider.hidden = false;
  update();
})();
