// Small UI helpers shared by all views.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function money(v, { cents = true } = {}) {
  if (v == null || isNaN(v)) return '—';
  const n = Number(v);
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
}

export function pct(v) {
  if (v == null || !isFinite(v)) return '';
  const s = (v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0);
  return (v > 0 ? '+' : '') + s + '%';
}

export function deltaHtml(change, base) {
  if (change == null || !base) return '<span class="delta muted">—</span>';
  const cls = change > 0.004 ? 'up' : change < -0.004 ? 'down' : 'muted';
  const arrow = change > 0.004 ? '▲' : change < -0.004 ? '▼' : '';
  return `<span class="delta ${cls}">${arrow} ${money(Math.abs(change))} (${pct(change / base)})</span>`;
}

// toast('Saved') · toast('Deleted', { action: { label: 'Undo', run }, ms: 5000 }) · toast(msg, 3000)
export function toast(msg, opts = {}) {
  if (typeof opts === 'number') opts = { ms: opts };
  const { action = null, ms = action ? 5000 : 2600, kind = '' } = opts;
  const el = $('#toast');
  el.className = kind;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { hide(); action.run(); };
  // Restart the entrance animation.
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toast._t);
  function hide() { el.classList.remove('show'); }
  if (ms !== Infinity) toast._t = setTimeout(hide, ms);
  return { hide };
}

// Bottom sheet (centered dialog on wide screens). Returns {el, close}; onClose fires once.
// Swipe down on the handle or title to dismiss; Escape closes; focus stays inside and returns after.
// Keep sheets inside the visible area while the on-screen keyboard is up. iOS doesn't shrink the
// page for the keyboard; it slides the whole view up instead, which pushed sheet headers off-screen.
// Pin the sheet backdrop to the visual viewport so the sheet sits right on top of the keyboard.
let kbWatch = false;
function watchKeyboard() {
  if (kbWatch || !window.visualViewport) return;
  kbWatch = true;
  const vv = visualViewport, html = document.documentElement;
  let raf = 0;
  const sync = () => {
    raf = 0;
    const open = innerHeight - vv.height > 120;
    html.classList.toggle('kb-open', open);
    if (open) {
      html.style.setProperty('--vv-top', vv.offsetTop + 'px');
      html.style.setProperty('--vv-h', vv.height + 'px');
    } else { html.style.removeProperty('--vv-top'); html.style.removeProperty('--vv-h'); }
  };
  const later = () => { if (!raf) raf = requestAnimationFrame(sync); };
  vv.addEventListener('resize', later);
  vv.addEventListener('scroll', later);
  addEventListener('focusout', () => setTimeout(later, 60));
  sync();
}

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export function modal(html, { onClose } = {}) {
  const root = $('#modal-root');
  const opener = document.activeElement;
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" tabindex="-1"><div class="grab" aria-hidden="true"></div>${html}</div>`;
  root.appendChild(bg);
  // Ignore taps for a moment: a quick second tap meant for the screen behind must not hit the sheet.
  bg.classList.add('shield');
  setTimeout(() => bg.classList.remove('shield'), 350);
  const sheet = bg.firstElementChild;
  const title = sheet.querySelector('h3');
  if (title) { title.id ||= 'dlg-' + Math.random().toString(36).slice(2, 8); sheet.setAttribute('aria-labelledby', title.id); }
  document.body.classList.add('sheet-open');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    const done = () => {
      bg.remove();
      if (!root.children.length) document.body.classList.remove('sheet-open');
      if (opener?.isConnected) opener.focus?.({ preventScroll: true });
      onClose?.();
    };
    if (reduceMotion()) return done();
    bg.classList.add('closing');
    setTimeout(done, 180);
  };
  const focusables = () => [...sheet.querySelectorAll('a[href],button:not([disabled]),input:not([type=hidden]):not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])')].filter(x => x.offsetParent !== null);
  const onKey = e => {
    if (root.lastElementChild !== bg) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Tab') {
      const f = focusables(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  bg.addEventListener('click', e => { if (e.target === bg) close(); });
  document.addEventListener('keydown', onKey);
  // Delegated, so buttons drawn into the sheet later can close it too.
  bg.addEventListener('click', e => { if (e.target.closest?.('[data-close]')) close(); });
  // Focus the first field (not on touch, where it would pop the keyboard), else the sheet itself.
  requestAnimationFrame(() => {
    const field = matchMedia('(hover: hover)').matches && sheet.querySelector('input:not([type=hidden]):not([type=file]),textarea');
    (field || sheet).focus({ preventScroll: true });
  });
  // Swipe down to dismiss: from the handle/title, or anywhere once the content is scrolled to the top.
  // Touch events (not pointer events) so a tall, scrollable sheet can't steal the gesture: on iOS
  // a pan inside a scroller cancels pointer events, which is why only short sheets used to close.
  let t0 = null, dy = 0, live = false;
  const scrolledDown = el => {
    for (let n = el; n && n !== bg; n = n.parentElement) if (n.scrollTop > 0 && n.scrollHeight > n.clientHeight) return true;
    return false;
  };
  sheet.addEventListener('touchstart', e => {
    t0 = null; live = false; dy = 0;
    if (innerWidth >= 720 || e.touches.length !== 1) return;
    const tg = e.target;
    if (tg.closest('input,textarea,select,.tray-strip,.curve,.dbox-stage,.pv-art')) return;
    const handle = !!tg.closest('.grab, h3') && !tg.closest('button');
    if (!handle && scrolledDown(tg)) return;
    t0 = { x: e.touches[0].clientX, y: e.touches[0].clientY, handle, tg };
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (!t0) return;
    const ddx = e.touches[0].clientX - t0.x, ddy = e.touches[0].clientY - t0.y;
    if (!live) {
      if (Math.abs(ddx) > Math.abs(ddy) + 4) { t0 = null; return; } // sideways: let chip rows scroll
      if (ddy < -4) { if (!t0.handle) t0 = null; return; }        // upward: normal scrolling
      if (ddy < 8) return;
      if (!t0.handle && scrolledDown(t0.tg)) { t0 = null; return; }
      live = true;
      document.activeElement?.blur?.();
      sheet.style.transition = 'none';
    }
    e.preventDefault();
    dy = Math.max(0, ddy - 8);
    sheet.style.transform = `translateY(${dy}px)`;
    bg.style.setProperty('--dim', String(Math.max(0, 1 - dy / 400)));
  }, { passive: false });
  const end = () => {
    const was = live; t0 = null; live = false;
    if (!was) return;
    sheet.style.transition = '';
    if (dy > 110) { sheet.style.transform = 'translateY(100%)'; close(); }
    else { sheet.style.transform = ''; bg.style.removeProperty('--dim'); }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
  // Search fields: the keyboard's Search key runs the search and puts the keyboard away,
  // and starting to scroll the results puts it away too, so the list gets the whole screen.
  sheet.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches?.('input[type=search], input[enterkeyhint=search]')) { e.preventDefault(); e.target.blur(); }
  });
  sheet.addEventListener('touchmove', e => {
    const a = document.activeElement;
    if (a && sheet.contains(a) && a.matches('input,textarea') && !e.target.closest('input,textarea')) a.blur();
  }, { passive: true });
  watchKeyboard();
  return { el: sheet, close };
}

// Consistent page header with a back button. back: a hash, or true for history.back().
export function pageHeader(title, { back = true, sub = '', actions = '' } = {}) {
  const href = typeof back === 'string' ? back : '#/home';
  return `<div class="navbar">
    ${back ? `<a class="back-btn" href="${esc(href)}" ${back === true ? 'data-back' : ''} aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a>` : ''}
    <div class="nb-title"><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    ${actions ? `<div class="nb-actions">${actions}</div>` : ''}</div>`;
}

// Friendly failure state with a retry button. Pass a short "what" ("popular decks").
export function errorState(what, retryId) {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return `<div class="empty err"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>
    <b>${offline ? "You're offline" : `Couldn't load ${esc(what)}`}</b><span>${offline ? 'This will load when you reconnect.' : 'The service may be busy. Try again in a moment.'}</span>
    ${retryId ? `<button class="btn sm" id="${esc(retryId)}">Try again</button>` : ''}</div>`;
}

// Pull down at the top of the page to refresh. Returns a detach function.
export function pullToRefresh(el, run) {
  if (!('ontouchstart' in window)) return () => {};
  let y0 = null, dy = 0, busy = false;
  const ind = document.createElement('div');
  ind.className = 'ptr';
  ind.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>';
  el.prepend(ind);
  const start = e => { if (busy || scrollY > 0 || document.body.classList.contains('sheet-open') || e.target.closest?.('.dbox-stage')) return; y0 = e.touches[0].clientY; dy = 0; };
  const move = e => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (dy <= 0) { ind.style.cssText = ''; return; }
    const d = Math.min(90, dy * 0.5);
    ind.style.cssText = `opacity:${Math.min(1, d / 60)};transform:translate(-50%,${d}px) rotate(${d * 4}deg)`;
    ind.classList.toggle('ready', d >= 60);
  };
  const end = async () => {
    if (y0 == null) return;
    const go = Math.min(90, dy * 0.5) >= 60;
    y0 = null;
    if (!go) { ind.style.cssText = ''; return; }
    busy = true;
    ind.classList.add('spin');
    ind.style.cssText = 'opacity:1;transform:translate(-50%,56px)';
    navigator.vibrate?.(10);
    try { await run(); } finally { busy = false; ind.classList.remove('spin', 'ready'); ind.style.cssText = ''; }
  };
  addEventListener('touchstart', start, { passive: true });
  addEventListener('touchmove', move, { passive: true });
  addEventListener('touchend', end);
  return () => { removeEventListener('touchstart', start); removeEventListener('touchmove', move); removeEventListener('touchend', end); ind.remove(); };
}

export function confirmBox(text, okLabel = 'Delete') {
  return new Promise(resolve => {
    const m = modal(`<h3>${esc(text)}</h3>
      <div class="row"><button class="btn block" data-no>Cancel</button><button class="btn block primary" data-yes>${esc(okLabel)}</button></div>`,
      { onClose: () => resolve(false) });
    m.el.querySelector('[data-no]').onclick = () => m.close();
    m.el.querySelector('[data-yes]').onclick = () => { resolve(true); m.close(); };
  });
}

// Sparkline / area chart from [{d, v}] points.
export function sparkline(points, { w = 300, h = 80, area = true, holo = false } = {}) {
  const pts = points.filter(p => p.v != null);
  if (pts.length < 2) return `<div class="chart-empty"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="M0 ${h * 0.62} C ${w * 0.25} ${h * 0.5}, ${w * 0.5} ${h * 0.72}, ${w} ${h * 0.45}" fill="none" style="stroke:var(--line-strong)" stroke-width="2" stroke-dasharray="4 6" vector-effect="non-scaling-stroke"/></svg><span>History builds day by day</span></div>`;
  const vs = pts.map(p => p.v);
  const min = Math.min(...vs), max = Math.max(...vs);
  const span = max - min || 1;
  const x = i => (i / (pts.length - 1)) * (w - 4) + 2;
  const y = v => h - 6 - ((v - min) / span) * (h - 14);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const up = vs[vs.length - 1] >= vs[0];
  const color = holo ? 'var(--accent)' : up ? 'var(--up)' : 'var(--down)';
  const id = 'g' + Math.random().toString(36).slice(2, 8);
  const stroke = color;
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" style="stop-color:${color}" stop-opacity=".25"/><stop offset="1" style="stop-color:${color}" stop-opacity="0"/></linearGradient></defs>
    ${area ? `<path d="${line} L${x(pts.length - 1)},${h} L${x(0)},${h} Z" fill="url(#${id})"/>` : ''}
    <path d="${line}" fill="none" style="stroke:${stroke}" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

/* ---------- theme ---------- */
// 'system' follows the device; the choice is mirrored to localStorage so the first paint is right.
const darkMQ = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
export function applyTheme(choice = 'system') {
  const t = choice === 'system' ? (darkMQ?.matches === false ? 'light' : 'dark') : choice;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#D5DADB' : '#0C1317');
  try { localStorage.setItem('toploader:theme', choice); } catch {}
  applyTheme.choice = choice;
}
darkMQ?.addEventListener?.('change', () => { if ((applyTheme.choice || 'system') === 'system') applyTheme('system'); });

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

export const today = () => new Date().toISOString().slice(0, 10);

export function timeAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + 'd ago';
  return new Date(iso).toLocaleDateString();
}

export const gameChip = g => g === 'pokemon' ? '<span class="chip poke">POKÉMON</span>' : '<span class="chip mtg">MTG</span>';

export const searchIcon = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
