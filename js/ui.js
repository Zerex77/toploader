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

export function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

// Modal returns a {el, close} handle. onClose fires once.
export function modal(html, { onClose } = {}) {
  const root = $('#modal-root');
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(bg);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    bg.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  bg.addEventListener('click', e => { if (e.target === bg) close(); });
  document.addEventListener('keydown', onKey);
  bg.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  return { el: bg.firstElementChild, close };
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
  if (pts.length < 2) return `<svg viewBox="0 0 ${w} ${h}"><text x="${w / 2}" y="${h / 2}" fill="#8A96A7" font-size="12" font-family="JetBrains Mono, monospace" text-anchor="middle">History builds up as prices are tracked daily</text></svg>`;
  const vs = pts.map(p => p.v);
  const min = Math.min(...vs), max = Math.max(...vs);
  const span = max - min || 1;
  const x = i => (i / (pts.length - 1)) * (w - 4) + 2;
  const y = v => h - 6 - ((v - min) / span) * (h - 14);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const up = vs[vs.length - 1] >= vs[0];
  const color = holo ? '#3FF0D6' : up ? '#39E58C' : '#FF5C7A';
  const id = 'g' + Math.random().toString(36).slice(2, 8);
  const stroke = holo ? `url(#${id}s)` : color;
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".25"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>
    <linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="#3FF0D6"/><stop offset=".6" stop-color="#8B7CFF"/><stop offset="1" stop-color="#FF5FCB"/></linearGradient></defs>
    ${area ? `<path d="${line} L${x(pts.length - 1)},${h} L${x(0)},${h} Z" fill="url(#${id})"/>` : ''}
    <path d="${line}" fill="none" stroke="${stroke}" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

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
