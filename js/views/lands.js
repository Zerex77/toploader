// Basic lands in bulk: a stepper per basic in the deck's colors, plus "fill the deck" split by color.
import { esc, modal, toast } from '../ui.js';
import { state, save as saveState } from '../store.js';
import { isBasic, norm } from '../decklist.js';
import { BASIC_LANDS, basicImage, deckColors, colorWeights, splitLands, setBasic, commanders } from '../deckops.js';

const COLOR_NAME = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

export function openLands({ deck, save }) {
  const d0 = deck();
  const isCmd = d0.format === 'commander' || commanders(d0).length > 0;
  const size = isCmd ? 100 : 60;
  const targetKey = isCmd ? 'landTarget' : 'landTarget60';
  let target = state.settings[targetKey] || (isCmd ? 37 : 24);
  let colors = deckColors(d0);
  let showAll = !colors.length;
  const m = modal('<div id="ld"></div>');
  m.el.classList.add('ld-sheet');
  const root = m.el.querySelector('#ld');

  const main = d => d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side');
  const qtyOf = (d, name) => main(d).filter(c => c.board !== 'commander' && c.name.toLowerCase() === name.toLowerCase()).reduce((t, c) => t + c.qty, 0);
  const counts = d => {
    const total = main(d).reduce((t, c) => t + c.qty, 0);
    const basics = main(d).filter(c => isBasic(c.name)).reduce((t, c) => t + c.qty, 0);
    const otherLands = main(d).filter(c => !isBasic(c.name) && /\bLand\b/.test(d.priced?.[norm(c.name)]?.t || '') && !/^(Instant|Sorcery)/.test(d.priced?.[norm(c.name)]?.t || '')).reduce((t, c) => t + c.qty, 0);
    return { total, basics, otherLands, lands: basics + otherLands };
  };
  const shownLands = () => BASIC_LANDS.filter(([k, n]) => showAll || colors.includes(k) || qtyOf(deck(), n) > 0 || (!colors.length && k !== 'C'));

  const draw = () => {
    const d = deck(), c = counts(d);
    const open = size - c.total;
    const toTarget = Math.max(0, Math.min(target - c.lands, open));
    root.innerHTML = `
      <h3>Basic lands <button class="btn sm" data-close>Done</button></h3>
      <div class="ld-stats">
        <div><b class="mono">${c.total}</b><span>of ${size} cards</span></div>
        <div><b class="mono">${c.lands}</b><span>lands${c.otherLands ? ` (${c.otherLands} nonbasic)` : ''}</span></div>
        <div><b class="mono ${open < 0 ? 'neg' : ''}">${open >= 0 ? open : `+${-open}`}</b><span>${open >= 0 ? 'slots open' : 'over'}</span></div>
      </div>
      <div class="ld-list">${shownLands().map(([k, n]) => {
        const q = qtyOf(d, n);
        return `<div class="ld-row" data-n="${n}">
          <img src="${esc(basicImage(n))}" alt="" loading="lazy">
          <div class="grow"><div class="t">${n}</div><div class="s">${COLOR_NAME[k]}</div></div>
          <div class="stepper"><button type="button" data-d="-1" aria-label="One fewer ${n}" ${q ? '' : 'disabled'}>−</button><span class="mono">${q}</span><button type="button" data-d="1" aria-label="One more ${n}">+</button></div>
        </div>`;
      }).join('')}</div>
      ${!showAll ? '<button type="button" class="btn sm ghost" id="ld-all">Show every basic land</button>' : ''}
      <div class="ld-target"><span>Land target</span>
        <div class="stepper"><button type="button" data-t="-1" aria-label="Lower land target">−</button><span class="mono">${target}</span><button type="button" data-t="1" aria-label="Raise land target">+</button></div></div>
      <div class="ld-acts">
        ${toTarget > 0 ? `<button class="btn primary block" id="ld-fill" data-n="${toTarget}">Add ${toTarget} basic${toTarget === 1 ? '' : 's'} (reach ${c.lands + toTarget} lands)</button>`
          : c.lands >= target ? `<p class="small ok-text" style="margin:0">You're at ${c.lands} lands${c.lands > target ? `, ${c.lands - target} over your target` : ''}.</p>` : ''}
        ${open > 0 && open !== toTarget ? `<button class="btn block" id="ld-fillall" data-n="${open}">Fill all ${open} open slot${open === 1 ? '' : 's'} with basics</button>` : ''}
        ${c.basics ? '<button class="btn block" id="ld-rebalance">Re-split basics by color</button>' : ''}
        ${c.basics ? '<button class="btn block danger-text" id="ld-clear">Remove all basics</button>' : ''}
      </div>
      <p class="small muted">${colors.length ? `Split follows how many cards of each color are in the deck${commanders(d).length ? ' (inside your commander’s colors)' : ''}.` : 'Add a commander or some colored cards and the split will follow your colors.'} ${isCmd ? 'Commander decks usually run about 36–38 lands.' : 'Sixty-card decks usually run about 22–26 lands.'}</p>`;
  };

  const apply = (d, split) => {
    let next = d;
    for (const [k, n] of BASIC_LANDS) if (k in split || qtyOf(d, n)) next = setBasic(next, n, (split[k] || 0));
    return next;
  };
  root.addEventListener('click', e => {
    const t = e.target;
    const step = t.closest('[data-d]');
    if (step) {
      const n = t.closest('.ld-row').dataset.n, d = deck();
      save(setBasic(d, n, Math.max(0, qtyOf(d, n) + Number(step.dataset.d))));
      navigator.vibrate?.(6);
      return draw();
    }
    if (t.closest('#ld-all')) { showAll = true; return draw(); }
    const ts = t.closest('[data-t]');
    if (ts) { target = Math.max(0, Math.min(size, target + Number(ts.dataset.t))); state.settings[targetKey] = target; saveState(); return draw(); }
    const playColors = colors.length ? colors : ['W', 'U', 'B', 'R', 'G'];
    const fill = t.closest('#ld-fill, #ld-fillall');
    if (fill) {
      const d = deck(), howMany = Number(fill.dataset.n);
      const add = splitLands(howMany, colorWeights(d, playColors));
      const now = {};
      for (const [k, n] of BASIC_LANDS) { const q = qtyOf(d, n) + (add[k] || 0); if (q) now[k] = q; }
      save(apply(d, now));
      toast(`Added ${howMany} basic land${howMany === 1 ? '' : 's'}`, { action: { label: 'Undo', run: () => { save(d); draw(); } } });
      return draw();
    }
    if (t.closest('#ld-rebalance')) {
      const d = deck(), c = counts(d);
      save(apply(d, splitLands(c.basics, colorWeights(d, playColors))));
      toast('Basics re-split by color', { action: { label: 'Undo', run: () => { save(d); draw(); } } });
      return draw();
    }
    if (t.closest('#ld-clear')) {
      const d = deck();
      let next = d;
      for (const [, n] of BASIC_LANDS) next = setBasic(next, n, 0);
      save(next);
      toast('Removed the basic lands', { action: { label: 'Undo', run: () => { save(d); draw(); } } });
      return draw();
    }
  });
  draw();
  return m;
}
