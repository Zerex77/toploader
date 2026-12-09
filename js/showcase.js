// Card showcase: a card lifts out of wherever you tapped it and flies to the middle of the screen,
// over a blurred wash of its own art. Drag it to tilt it in the light (foils shimmer), swipe sideways
// for the next card, pull down or tap × to put it back. Whatever the caller needs (stats, actions)
// sits in a sheet under the card.
//
// showcase({ items, index, from, fromFor, render, onClick, onSubmit, onClose })
//   render(item, i) -> { name, img, imgL, foil, html }
//   from: the element the first card flies out of; fromFor(i): where card i lives now (to fly back to)
//   onClick(event, api) for clicks in the sheet. Returns api { el, body, close, redraw, item, index, go }.
import { esc } from './ui.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.2,.85,.25,1)';
const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

export function showcase({ items, index = 0, from = null, fromFor = null, render, onClick, onSubmit, onClose }) {
  const root = document.getElementById('modal-root');
  const opener = document.activeElement;
  let i = Math.max(0, Math.min(index, items.length - 1));
  let view = render(items[i], i);
  let closed = false, busy = false;

  const ov = document.createElement('div');
  ov.className = 'sc';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', view.name);
  ov.innerHTML = `
    <div class="sc-bg" aria-hidden="true"><img class="sc-blur" alt=""></div>
    <div class="sc-scroll">
      <div class="sc-top">
        <button type="button" class="sc-x" aria-label="Close">${X}</button>
        <span class="sc-count" aria-live="polite"></span>
      </div>
      <div class="sc-stage">
        <div class="sc-card" tabindex="-1"><img class="sc-img" alt="" draggable="false"><span class="sc-sheen" aria-hidden="true"></span></div>
      </div>
      <div class="sc-body"></div>
    </div>`;
  root.appendChild(ov);
  document.body.classList.add('sheet-open');
  const $ = s => ov.querySelector(s);
  const card = $('.sc-card'), img = $('.sc-img'), body = $('.sc-body'), blur = $('.sc-blur'), scroll = $('.sc-scroll');

  // Taps meant for the screen underneath (the second tap of a double tap, a finger still lifting
  // from a long press) must not land on the sheet's buttons.
  ov.classList.add('shield');
  setTimeout(() => ov.classList.remove('shield'), 380);

  const paint = () => {
    img.src = view.imgL || view.img || '';
    img.alt = view.name;
    blur.src = view.img || view.imgL || '';
    card.classList.toggle('foil', !!view.foil);
    card.classList.toggle('noimg', !view.img && !view.imgL);
    card.dataset.name = view.name;
    body.innerHTML = view.html || '';
    $('.sc-count').textContent = items.length > 1 ? `${i + 1} of ${items.length}` : '';
    ov.setAttribute('aria-label', view.name);
  };
  paint();

  // Fly out of the tapped tile.
  let hidden = null;
  const rectOf = el => (el && el.isConnected ? el.getBoundingClientRect() : null);
  const visible = r => r && r.width > 4 && r.bottom > 0 && r.top < innerHeight;
  const flyFrom = r => {
    const to = card.getBoundingClientRect();
    return `translate(${r.left - to.left}px, ${r.top - to.top}px) scale(${r.width / to.width}, ${r.height / to.height})`;
  };
  requestAnimationFrame(() => {
    ov.classList.add('in');
    if (reduced()) return;
    const r = rectOf(from);
    if (visible(r)) {
      hidden = from; from.style.visibility = 'hidden';
      card.animate([{ transform: flyFrom(r), borderRadius: '6px' }, { transform: 'none' }], { duration: 460, easing: EASE });
    } else card.animate([{ transform: 'translateY(40px) scale(.9)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: EASE });
    body.animate([{ transform: 'translateY(60px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 480, delay: 90, easing: EASE, fill: 'backwards' });
  });
  setTimeout(() => $('.sc-x').focus({ preventScroll: true }), 50);

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    const finish = () => {
      if (hidden) hidden.style.visibility = '';
      ov.remove();
      if (!root.querySelector('.modal-bg, .sc')) document.body.classList.remove('sheet-open');
      if (opener?.isConnected) opener.focus?.({ preventScroll: true });
      onClose?.();
    };
    if (reduced()) return finish();
    ov.classList.remove('in');
    ov.classList.add('out');
    const back = fromFor ? fromFor(i) : (i === index ? from : null);
    if (back !== hidden && hidden) { hidden.style.visibility = ''; hidden = null; }
    const r = rectOf(back);
    if (visible(r)) {
      if (back !== hidden) { hidden = back; back.style.visibility = 'hidden'; }
      card.animate([{ transform: getComputedStyle(card).transform === 'none' ? 'none' : getComputedStyle(card).transform }, { transform: flyFrom(r), borderRadius: '6px' }], { duration: 360, easing: EASE, fill: 'forwards' }).onfinish = finish;
    } else {
      card.animate([{ opacity: 1 }, { transform: 'translateY(80px) scale(.85)', opacity: 0 }], { duration: 260, easing: 'ease-in', fill: 'forwards' }).onfinish = finish;
    }
    body.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(40px)' }], { duration: 200, fill: 'forwards' });
  };

  // Next / previous card: the card slides away and the next one slides in.
  const go = async step => {
    if (busy || items.length < 2) return;
    busy = true;
    const ni = (i + step + items.length) % items.length;
    const next = render(items[ni], ni);
    const pre = new Image();
    pre.src = next.imgL || next.img || '';
    const ready = pre.decode ? pre.decode().catch(() => {}) : Promise.resolve();
    if (!reduced()) await card.animate([{ transform: card.style.transform || 'none' }, { transform: `translateX(${-step * 110}%) rotate(${-step * 8}deg)`, opacity: 0 }], { duration: 200, easing: 'ease-in' }).finished.catch(() => {});
    await Promise.race([ready, new Promise(r => setTimeout(r, 400))]);
    i = ni; view = next;
    card.style.transform = '';
    paint();
    if (!reduced()) {
      card.animate([{ transform: `translateX(${step * 110}%) rotate(${step * 8}deg)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: EASE });
      body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
    }
    busy = false;
  };

  // Drag the card: it tilts toward your finger; a long sideways swipe changes card, a pull down closes.
  let drag = null;
  card.addEventListener('pointerdown', e => {
    if (busy) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    card.setPointerCapture(e.pointerId);
    card.classList.add('held');
  });
  card.addEventListener('pointermove', e => {
    const r = card.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), py = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    card.style.setProperty('--px', px); card.style.setProperty('--py', py);
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const ry = (px - 0.5) * 22, rx = (0.5 - py) * 22;
    const tx = items.length > 1 ? dx * 0.55 : dx * 0.15, ty = Math.max(0, dy) * 0.6;
    card.style.transform = `translate(${tx}px, ${ty}px) rotateX(${rx}deg) rotateY(${ry}deg)`;
    ov.style.setProperty('--pull', Math.min(1, Math.max(0, dy) / 260));
  });
  const release = e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag = null;
    card.classList.remove('held');
    ov.style.setProperty('--pull', 0);
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) && items.length > 1) return go(dx < 0 ? 1 : -1);
    if (dy > 110 && dy > Math.abs(dx)) return close();
    card.style.transform = '';
  };
  card.addEventListener('pointerup', release);
  card.addEventListener('pointercancel', release);
  card.addEventListener('pointerleave', () => { if (!drag) { card.style.removeProperty('--px'); card.style.removeProperty('--py'); } });

  // Scrolling the sheet up shrinks the card a little, like a header.
  scroll.addEventListener('scroll', () => {
    const k = Math.min(1, scroll.scrollTop / 320);
    $('.sc-stage').style.setProperty('--shrink', k);
    $('.sc-top').classList.toggle('scrolled', scroll.scrollTop > $('.sc-body').offsetTop - 70);
  }, { passive: true });

  ov.addEventListener('click', e => {
    if (e.target.closest('.sc-x')) return close();
    if (e.target === ov || e.target.classList.contains('sc-stage') || e.target.classList.contains('sc-top')) return close();
    if (e.target.closest('.sc-body')) onClick?.(e, api);
  });
  ov.addEventListener('submit', e => onSubmit?.(e, api));
  const onKey = e => {
    if (root.lastElementChild !== ov) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) go(1);
    else if (e.key === 'ArrowLeft' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) go(-1);
  };
  document.addEventListener('keydown', onKey);

  const api = {
    el: ov, body, close, go,
    item: () => items[i], index: () => i,
    // Re-render the sheet (after an edit), keeping the scroll position.
    redraw: () => { if (closed) return; const y = scroll.scrollTop; view = render(items[i], i); const keepImg = img.src; paint(); if (img.src !== keepImg) img.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 200 }); scroll.scrollTop = y; },
    closed: () => closed,
  };
  return api;
}

// Small helpers for sheets built on the showcase.
export const scStat = (k, v, sub = '') => `<div class="sc-stat"><small>${esc(k)}</small><b>${v}</b>${sub ? `<i>${sub}</i>` : ''}</div>`;
export const scBtn = (id, label, icon, cls = '') => `<button type="button" class="sc-act ${cls}" data-act="${esc(id)}"><span class="sc-ic">${icon}</span><span>${esc(label)}</span></button>`;
export const ICONS = {
  print: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="10" height="14" rx="2"/><path d="M17 7.5l2.5.7-3.2 11.6-7-1.9"/></svg>',
  maybe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.6" r=".6" fill="currentColor"/></svg>',
  todeck: '<svg viewBox="0 0 24 24"><rect x="6" y="3" width="12" height="16" rx="2"/><path d="M12 8v6M9 11h6"/></svg>',
  crown: '<svg viewBox="0 0 24 24"><path d="M4 8l4 4 4-7 4 7 4-4-1.6 10H5.6z"/><path d="M6 20h12"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".7" fill="currentColor"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M6 12h12"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M4 12V5a1 1 0 0 1 1-1h7l8 8-8 8z"/><circle cx="8.5" cy="8.5" r="1.3"/></svg>',
};
