// Title screen at launch. Light rays and drifting sparks; five cards from your own collection are
// dealt into a fan; the emblem bursts in with a shockwave; the name rises letter by letter and
// catches the light; then a greeting and your collection at a glance. About three seconds, or tap.
// Turn it off in Settings → Appearance.
import { state, items, decks, card } from './store.js';

const TIPS = [
  'Long-press a card in the deck builder to see it big.',
  'The Coach suggests swaps from thousands of decks with your commander.',
  'Pick a target bracket and the planner shows exactly what to change.',
  'An unfinished deck? Finish this deck fills the gaps with your own cards first.',
  'Scan a whole stack: switch the scanner to bulk mode.',
  'Deck check mode: scan your physical deck to see what changed.',
  'Mark cards For trade and friends can see them.',
  'Tap a card on its page to hold it up to the light.',
];

export const splashOn = () => { try { return localStorage.getItem('toploader:splash') !== 'off'; } catch { return true; } };
export function setSplash(on) { try { localStorage.setItem('toploader:splash', on ? 'on' : 'off'); } catch { /* private mode */ } }

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Five pictures from your collection: favor rarer, recently added cards, and no repeats.
function pickCards() {
  const seen = new Set();
  const pool = items().filter(i => i.image || card(i.key)?.image)
    .map(i => ({ i, w: (/mythic|rare|ultra|secret|special|illustration|hyper/i.test(i.rarity || card(i.key)?.rarity || '') ? 3 : 1) + (i.addedAt ? Math.max(0, 2 - (Date.now() - Date.parse(i.addedAt)) / (30 * 864e5)) : 0) + Math.random() * 2 }))
    .sort((a, b) => b.w - a.w);
  const out = [];
  for (const { i } of pool) {
    if (seen.has(i.name)) continue;
    seen.add(i.name);
    const c = card(i.key);
    out.push(c?.image || i.image?.replace('/low.webp', '/high.webp') || i.image);
    if (out.length === 5) break;
  }
  return out;
}

function sparks(canvas) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = canvas.width = innerWidth * dpr, H = canvas.height = innerHeight * dpr;
  const P = Array.from({ length: 70 }, () => ({
    x: Math.random() * W, y: H * (0.3 + Math.random() * 0.8), r: (0.6 + Math.random() * 1.8) * dpr,
    vy: (0.25 + Math.random() * 0.9) * dpr, vx: (Math.random() - 0.5) * 0.3 * dpr, a: Math.random() * Math.PI * 2,
    gold: Math.random() < 0.6,
  }));
  let raf = 0, t0 = performance.now(), live = true;
  const tick = now => {
    if (!live) return;
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    for (const p of P) {
      p.y -= p.vy; p.x += p.vx + Math.sin(t * 1.3 + p.a) * 0.25 * dpr;
      if (p.y < -10) { p.y = H + 10; p.x = Math.random() * W; }
      const tw = 0.45 + 0.55 * Math.sin(t * 3 + p.a);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
      g.addColorStop(0, p.gold ? `rgba(255,214,120,${0.9 * tw})` : `rgba(110,225,235,${0.8 * tw})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2); ctx.fill();
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => { live = false; cancelAnimationFrame(raf); };
}

export async function runSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  if (!splashOn()) { el.remove(); return; }
  const reduced = reducedMotion();

  // Greeting and the collection at a glance (no prices: this is about the cards).
  const h = new Date().getHours();
  const p = state.settings.profile;
  const name = (p?.name || '').trim().split(/\s+/)[0] || p?.handle || '';
  const hi = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const its = items();
  const count = its.reduce((t, i) => t + (i.qty || 1), 0);
  const sets = new Set(its.map(i => i.game + ':' + (i.setCode || i.set || ''))).size;
  const dk = decks().length;
  el.querySelector('#sp-hello').textContent = `${hi}${name ? `, ${name}` : ''}`;
  el.querySelector('#sp-stats').innerHTML = count
    ? `<span><b>${count.toLocaleString()}</b> card${count === 1 ? '' : 's'}</span><i></i><span><b>${sets}</b> set${sets === 1 ? '' : 's'}</span>${dk ? `<i></i><span><b>${dk}</b> deck${dk === 1 ? '' : 's'}</span>` : ''}`
    : '<span>Let’s start your collection</span>';
  el.querySelector('#sp-tip').textContent = 'Tip: ' + TIPS[Math.floor(Math.random() * TIPS.length)];

  // The name, one letter at a time.
  const word = el.querySelector('#sp-word');
  word.innerHTML = [...'Toploader'].map((ch, k) => `<span style="--k:${k}">${ch}</span>`).join('');

  // Deal your cards (wait briefly for the pictures; without them the emblem's own cards do the job).
  const imgs = pickCards();
  const fan = el.querySelector('#sp-fan');
  if (imgs.length >= 3) {
    const loaded = await Promise.race([
      Promise.all(imgs.map(src => new Promise(res => { const im = new Image(); im.onload = () => res(src); im.onerror = () => res(null); im.src = src; }))),
      new Promise(res => setTimeout(() => res(null), 700)),
    ]);
    const ok = (loaded || []).filter(Boolean);
    if (ok.length >= 3) {
      const n = ok.length, mid = (n - 1) / 2;
      fan.innerHTML = ok.map((src, k) => {
        const off = k - mid;
        return `<img src="${src}" alt="" style="--r:${off * 11}deg;--x:${off * 38}px;--y:${Math.abs(off) * 10}px;--d:${150 + k * 110}ms">`;
      }).join('');
      el.classList.add('has-fan');
    }
  }

  let stop = () => {};
  if (!reduced) stop = sparks(el.querySelector('.sp-fx'));
  requestAnimationFrame(() => el.classList.add('play'));

  let gone = false;
  const close = () => {
    if (gone) return; gone = true;
    el.classList.add('out');
    setTimeout(() => { stop(); el.remove(); }, reduced ? 0 : 650);
  };
  el.addEventListener('pointerdown', close, { once: true });
  setTimeout(close, reduced ? 1400 : 3400);
}
