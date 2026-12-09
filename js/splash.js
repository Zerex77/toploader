// Title screen at launch: the logo deals itself in, a greeting, your collection at a glance and a tip.
// It fades by itself after a moment (or on tap). Turn it off in Settings → Appearance.
import { state, portfolio } from './store.js';
import { money } from './ui.js';

const T0 = performance.now();
const TIPS = [
  'Long-press a card in the deck builder to see it big.',
  'The Coach tab suggests swaps from thousands of decks with your commander.',
  'Swipe a card left in your collection list to remove it.',
  'Scan a whole stack: switch the scanner to bulk mode.',
  'Deck check mode: scan your physical deck to see what changed.',
  'Cost to build shows what you can pull from other decks before buying.',
  'Mark cards For trade and friends can see them.',
  'Undo is always one tap away while you build.',
];

export const splashOn = () => { try { return localStorage.getItem('toploader:splash') !== 'off'; } catch { return true; } };
export function setSplash(on) { try { localStorage.setItem('toploader:splash', on ? 'on' : 'off'); } catch { /* private mode */ } }

export function runSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  if (!splashOn()) { el.remove(); return; }
  const h = new Date().getHours();
  const p = state.settings.profile;
  const name = (p?.name || '').trim().split(/\s+/)[0] || p?.handle || '';
  const hi = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const pf = portfolio();
  el.querySelector('#sp-hello').textContent = `${hi}${name ? `, ${name}` : ''}`;
  el.querySelector('#sp-stats').innerHTML = pf.count
    ? `<b>${pf.count.toLocaleString()}</b> card${pf.count === 1 ? '' : 's'}<span>·</span><b>${money(pf.total)}</b>`
    : 'Let’s start your collection';
  el.querySelector('#sp-tip').textContent = 'Tip: ' + TIPS[Math.floor(Math.random() * TIPS.length)];
  el.classList.add('ready');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let gone = false;
  const close = () => {
    if (gone) return; gone = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), reduced ? 0 : 450);
  };
  el.addEventListener('pointerdown', close, { once: true });
  // Long enough to read the greeting, short enough not to be in the way.
  setTimeout(close, Math.max(400, (reduced ? 1100 : 2200) - (performance.now() - T0)));
}
