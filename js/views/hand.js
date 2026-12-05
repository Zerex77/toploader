// Sample hand: shuffle the deck (not the commander or maybeboard), deal 7, draw more, mulligan.
import { esc, modal } from '../ui.js';
import { norm } from '../decklist.js';
import { reduced } from '../motion.js';

export function openHand(d) {
  const lib0 = d.cards.filter(c => !['commander', 'maybe', 'side'].includes(c.board))
    .flatMap(c => Array.from({ length: c.qty }, () => ({ name: c.name, image: d.priced?.[norm(c.name)]?.image || (d.game === 'mtg' ? `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(c.name.split(' // ')[0])}` : '') })));
  let lib = [], hand = [], mulls = 0;
  const m = modal(`<h3>Sample hand <button class="btn sm" data-close>Done</button></h3>
    <div class="hand" id="hd"></div>
    <p class="small muted" id="hd-meta" style="text-align:center;margin:8px 0 12px"></p>
    <div class="row" style="justify-content:center;gap:10px"><button class="btn" id="hd-mull">New hand</button><button class="btn primary" id="hd-draw">Draw a card</button></div>`);
  m.el.classList.add('hand-sheet');
  const box = m.el.querySelector('#hd');
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const lay = (fresh = 0) => {
    const n = hand.length;
    const spread = Math.min(10, 70 / Math.max(1, n));
    const cw = Math.min(110, box.clientWidth * 0.3 || 110);
    const step = n > 1 ? Math.min(cw * 0.62, ((box.clientWidth || 340) - cw * 1.5) / (n - 1)) : 0;
    box.style.setProperty('--cw', cw + 'px');
    box.innerHTML = hand.map((c, i) => {
      const k = i - (n - 1) / 2;
      return `<div class="hcard" style="--r:${(k * spread * 0.55).toFixed(1)}deg;--x:${(k * step).toFixed(0)}px;--y:${(Math.abs(k) ** 1.6 * 2.2).toFixed(0)}px;z-index:${i}" title="${esc(c.name)}">
        ${c.image ? `<img src="${esc(c.image)}" alt="${esc(c.name)}">` : `<span class="ph"><b>${esc(c.name)}</b></span>`}</div>`;
    }).join('');
    if (!reduced()) [...box.children].slice(n - fresh).forEach((el, j) => el.animate([{ transform: 'translate(0, 260px) rotate(12deg)', opacity: 0 }, { opacity: 1, offset: 0.4 }, {}], { duration: 420, delay: j * 80, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }));
    m.el.querySelector('#hd-meta').textContent = `${hand.length} in hand · ${lib.length} left in library${mulls ? ` · mulligan ${mulls}` : ''}`;
    m.el.querySelector('#hd-draw').disabled = !lib.length;
  };
  const deal = () => { lib = shuffle([...lib0]); hand = lib.splice(0, 7); lay(hand.length); };
  m.el.querySelector('#hd-mull').onclick = () => { mulls++; deal(); };
  m.el.querySelector('#hd-draw').onclick = () => { if (lib.length) { hand.push(lib.shift()); lay(1); } };
  if (!lib0.length) { box.innerHTML = '<p class="muted">This deck has no cards to draw yet.</p>'; return m; }
  deal();
  return m;
}
