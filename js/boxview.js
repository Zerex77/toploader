// Deck box: cards stand in a box with the front one pulled up so you can see it.
// Scroll, swipe or use the arrow keys: the front card goes to the back of the box
// and the next one comes up, like flipping through a real deck box.
import { esc } from './ui.js';
import { reduced } from './motion.js';

const VIS = 7;          // cards drawn at once (the rest are "deeper" in the box)
const STEP = 13;        // how much higher each card further back sits
const SHRINK = 0.045;   // how much smaller each card further back looks

export function deckBox(el, list, { onOpen, label = 'Cards', start = 0, brand = 'Toploader', theme = '' } = {}) {
  let cards = list;
  const N = cards.length;
  if (!N) { el.innerHTML = ''; return { destroy() {} }; }
  const S = Math.min(VIS, N);
  let cur = Math.max(0, Math.min(start, N - 1));
  let busy = false, queued = 0, acc = 0, wheelT = 0;

  el.innerHTML = `<div class="dbox">
    <div class="dbox-stage" tabindex="0" role="group" aria-roledescription="deck box" aria-label="${esc(label)}. Swipe, scroll or use the arrow keys to flip through.">
      <div class="dbox-well"></div>
      <div class="dbox-slots"></div>
      <div class="dbox-front" aria-hidden="true">
        <span class="dbox-brand">${esc(brand)}</span>
        <span class="dbox-lcd"><b class="dbox-n"></b></span>
        <span class="dbox-led"></span>
      </div>
    </div>
    <div class="dbox-meta">
      <button class="dbox-btn" data-d="-1" aria-label="Previous card"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
      <div class="dbox-info" aria-live="polite"><div class="t"></div><div class="s"></div></div>
      <button class="dbox-btn" data-d="1" aria-label="Next card"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
    </div>
  </div>`;
  const stage = el.querySelector('.dbox-stage');
  if (theme) el.querySelector('.dbox').style.cssText = theme;
  const host = el.querySelector('.dbox-slots');

  // A card without a picture yet shows its name on a plain card back until the picture arrives.
  const fill = (slot, i) => {
    const c = cards[i];
    const sig = `${c.image}|${c.owned}|${c.name}`;
    if (slot.dataset.i == i && slot.dataset.sig === sig) return;
    slot.dataset.i = i;
    slot.dataset.sig = sig;
    slot.classList.toggle('missing', c.owned === false);
    slot.innerHTML = (c.image ? `<img src="${esc(c.image)}" alt="" draggable="false">` : `<span class="ph"><b>${esc(c.name)}</b><i></i></span>`)
      + (c.owned === false ? '<span class="stamp">MISSING</span>' : '');
    slot.setAttribute('aria-label', `${c.name}. Open card`);
  };
  // order[k] = the slot showing the card k places behind the front one.
  const order = Array.from({ length: S }, (_, k) => {
    const s = document.createElement('button');
    s.className = 'dbox-card';
    s.tabIndex = -1;
    fill(s, (cur + k) % N);
    host.appendChild(s);
    return s;
  });

  const H = () => order[0].offsetHeight || 300;
  const lean = i => (((i * 37) % 5) - 2) * 0.5;
  const pose = (k, i) => {
    if (k === 0) return { transform: `translate3d(0, ${-raise()}px, 0) rotate(0deg) scale(1)`, zIndex: 60, dim: 1 };
    return { transform: `translate3d(0, ${-k * STEP}px, 0) rotate(${lean(i)}deg) scale(${1 - k * SHRINK})`, zIndex: 40 - k, dim: 1 - k * 0.08 };
  };
  const raise = () => Math.round(H() * 0.5);
  const place = (slot, k) => {
    const p = pose(k, +slot.dataset.i);
    slot.style.transform = p.transform;
    slot.style.zIndex = p.zIndex;
    slot.style.setProperty('--dim', p.dim);
    slot.classList.toggle('front', k === 0);
    slot.tabIndex = k === 0 ? 0 : -1;
  };
  const layout = (skip) => order.forEach((s, k) => { if (s !== skip) place(s, k); });
  const info = () => {
    const c = cards[cur];
    el.querySelector('.dbox-info .t').textContent = c.name;
    el.querySelector('.dbox-info .s').innerHTML = c.sub || '';
    el.querySelector('.dbox-n').textContent = `${String(cur + 1).padStart(String(N).length, '0')}/${N}`;
  };

  function step(d) {
    if (N < 2) return;
    if (busy) { queued = Math.max(-4, Math.min(4, queued + d)); return; }
    busy = true;
    const fast = Math.abs(queued) > 0;
    const dur = reduced() ? 0 : fast ? 200 : 380;
    el.style.setProperty('--dur', dur + 'ms');
    const back = pose(S - 1, 0);
    const lift = `translate3d(0, ${-(raise() + H() * 0.62)}px, 0) rotate(-5deg) scale(1.02)`;
    const above = `translate3d(0, ${-((S - 1) * STEP + H() * 0.75)}px, 0) rotate(3deg) scale(${1 - (S - 1) * SHRINK})`;
    let moving, frames;
    if (d > 0) {
      moving = order.shift(); order.push(moving);
      cur = (cur + 1) % N;
      frames = [
        { transform: pose(0).transform, zIndex: 60, opacity: 1 },
        { transform: lift, zIndex: 60, opacity: 1, offset: 0.42 },
        { transform: above, zIndex: 1, opacity: 1, offset: 0.43 },
        { transform: back.transform, zIndex: 1, opacity: N > S ? 0 : 1 },
      ];
    } else {
      moving = order.pop(); order.unshift(moving);
      cur = (cur - 1 + N) % N;
      if (N > S) fill(moving, cur);
      frames = [
        { transform: back.transform, zIndex: 1, opacity: N > S ? 0 : 1 },
        { transform: above, zIndex: 1, opacity: 1, offset: 0.5 },
        { transform: lift, zIndex: 60, opacity: 1, offset: 0.51 },
        { transform: pose(0).transform, zIndex: 60, opacity: 1 },
      ];
    }
    layout(moving);
    info();
    // Put the moving card at its final spot right away (no CSS transition), so when the
    // animation ends nothing has to move again. The animation plays on top of that.
    moving.style.transition = 'none';
    place(moving, order.indexOf(moving));
    const done = () => {
      if (d > 0 && N > S) {
        fill(moving, (cur + S - 1) % N);
        if (dur) moving.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
      }
      requestAnimationFrame(() => { moving.style.transition = ''; });
      busy = false;
      if (queued) { const q = Math.sign(queued); queued -= q; step(q); }
    };
    if (!dur) return done();
    const a = moving.animate(frames, { duration: dur * 1.25, easing: 'cubic-bezier(.45,.05,.25,1)' });
    a.onfinish = () => { a.cancel(); done(); };
    navigator.vibrate?.(6);
  }

  // Input: wheel, swipe, tap, keys, buttons.
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const now = performance.now();
    if (now - wheelT > 250) acc = 0;
    wheelT = now;
    acc += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(acc) >= 45) { step(Math.sign(acc)); acc = 0; }
  }, { passive: false });
  let p0 = null;
  stage.addEventListener('pointerdown', e => { p0 = { x: e.clientX, y: e.clientY, t: e.target }; });
  stage.addEventListener('pointerup', e => {
    if (!p0) return;
    const dx = e.clientX - p0.x, dy = e.clientY - p0.y;
    const t = p0.t; p0 = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) > 26) {
      const v = Math.abs(dy) > Math.abs(dx) ? -dy : -dx;
      const n = Math.min(4, Math.max(1, Math.round(Math.abs(v) / 120)));
      for (let k = 0; k < n; k++) step(Math.sign(v));
      return;
    }
    if (t.closest('.dbox-card.front')) onOpen?.(cards[cur], cur);
  });
  stage.addEventListener('keydown', e => {
    if (['ArrowDown', 'ArrowRight', ' '].includes(e.key)) { e.preventDefault(); step(1); }
    else if (['ArrowUp', 'ArrowLeft'].includes(e.key)) { e.preventDefault(); step(-1); }
    else if (e.key === 'Enter') onOpen?.(cards[cur], cur);
  });
  el.querySelectorAll('.dbox-btn').forEach(b => b.onclick = () => step(+b.dataset.d));

  layout();
  info();
  // The cards are already in the box: when it opens, the front one is pulled up out of it.
  if (!reduced()) order[0].animate([{ transform: pose(1, +order[0].dataset.i).transform.replace(/translate3d\([^)]*\)/, 'translate3d(0, 0, 0)') }, { transform: pose(0).transform }], { duration: 560, delay: 120, easing: 'cubic-bezier(.3,.8,.25,1.08)', fill: 'backwards' });
  return {
    destroy() { el.innerHTML = ''; },
    get index() { return cur; },
    // New details for the same cards (pictures loaded, owned status known): refresh in place.
    update(next) {
      if (!el.isConnected || next.length !== N) return;
      cards = next;
      order.forEach((s, k) => { if (!busy || k) fill(s, (cur + k) % N); });
      info();
    },
  };
}
