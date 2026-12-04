// Small animation helpers. Everything here does nothing when the device asks for reduced motion.
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Counts a number up (or down) to its new value, like a display settling.
export function countTo(el, to, format, { from, ms = 900 } = {}) {
  if (!el || to == null || isNaN(to)) return;
  const start = from ?? 0;
  if (reduced() || start === to) { el.textContent = format(to); return; }
  const t0 = performance.now();
  const ease = t => 1 - Math.pow(1 - t, 3);
  const step = now => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - t0) / ms);
    el.textContent = format(start + (to - start) * ease(t));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Cards and rows rise into place, one after another, when a screen opens.
const RISE = '.tile, .list > .li, .nx, .mv, .h-actions > *, .start > *, .news-item, .deck-line, .stat, .power, .h-value, .hrow.strip > a, .set-row';
export function riseIn(view) {
  if (reduced()) return;
  const els = [...view.querySelectorAll(RISE)].filter(el => {
    const r = el.getBoundingClientRect();
    return r.top < innerHeight + 40 && r.bottom > -40;
  }).slice(0, 28);
  els.forEach((el, i) => {
    el.style.setProperty('--i', i);
    el.classList.add('rise');
    el.addEventListener('animationend', () => { el.classList.remove('rise'); el.style.removeProperty('--i'); }, { once: true });
  });
}

// A copy of the card picture flies down into the Collection tab, which gives a little bump.
export function flyToCollection(img) {
  const tab = document.querySelector('.tabbar a[data-tab="collection"]');
  if (!tab) return;
  bump(tab);
  if (!img || reduced()) return;
  const a = img.getBoundingClientRect();
  const b = tab.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const fly = img.cloneNode();
  fly.className = 'fly';
  fly.removeAttribute('loading');
  Object.assign(fly.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' });
  document.body.appendChild(fly);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const s = Math.max(0.12, 26 / a.width);
  fly.animate([
    { transform: 'translate(0,0) scale(1) rotate(0)', opacity: 1 },
    { transform: `translate(${dx * 0.45}px, ${dy * 0.2 - 60}px) scale(${(1 + s) / 2}) rotate(-8deg)`, opacity: 1, offset: 0.45 },
    { transform: `translate(${dx}px, ${dy}px) scale(${s}) rotate(4deg)`, opacity: 0.2 },
  ], { duration: 650, easing: 'cubic-bezier(.5,0,.3,1)' }).onfinish = () => { fly.remove(); bump(tab); };
}

export function bump(el) {
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

// Camera-style flash over an element.
export function flash(container) {
  if (!container || reduced()) return;
  const f = document.createElement('div');
  f.className = 'flash';
  container.appendChild(f);
  f.addEventListener('animationend', () => f.remove(), { once: true });
}

// The card picture tilts toward your finger or pointer, with light gliding across it.
export function tilt(el) {
  if (!el || reduced()) return;
  el.classList.add('tilt');
  const glare = document.createElement('span');
  glare.className = 'glare';
  el.appendChild(glare);
  const move = e => {
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (x < -0.2 || x > 1.2 || y < -0.2 || y > 1.2) return;
    el.style.transform = `perspective(900px) rotateY(${(x - 0.5) * 18}deg) rotateX(${(0.5 - y) * 18}deg) scale(1.02)`;
    el.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
    el.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
    el.style.setProperty('--go', '1');
    el.classList.add('held');
  };
  const reset = () => { el.style.transform = ''; el.style.setProperty('--go', '0'); el.classList.remove('held'); };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerdown', move);
  el.addEventListener('pointerleave', reset);
  el.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') reset(); });
  el.addEventListener('pointercancel', reset);
}
