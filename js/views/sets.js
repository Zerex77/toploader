// Sets you collect, with completion bars.
import { activeGame } from '../config.js';
import { esc, modal, debounce, searchIcon } from '../ui.js';
import { binderNav } from './binder-nav.js';
import { ownedBySet, tracked, setDirectory, setKey, itemSetId } from '../sets.js';
import { state } from '../store.js';

let root, dirs = {};

export function render(el) {
  root = el;
  draw();
  Promise.all([activeGame()].map(g => setDirectory(g).then(d => { dirs[g] = d; }).catch(() => {}))).then(() => root.isConnected && draw());
}
export function refresh() { if (root?.isConnected) draw(); }

function rows() {
  const by = ownedBySet();
  const keys = new Set([...by.keys(), ...tracked().map(t => t.key)]);
  return [...keys].map(k => {
    const [game, id] = k.split(/:(.+)/);
    const info = dirs[game]?.find(x => x.id.toLowerCase() === id) || null;
    const cached = state.setCache?.[k];
    const its = by.get(k) || [];
    const uniq = new Set(its.map(i => i.key));
    const base = info?.official || cached?.set.official || null;
    const numbered = [...uniq].filter(key => { const it = its.find(i => i.key === key); const n = parseInt(it.number, 10); return /^\d+$/.test(String(it.number)) && n >= 1 && (!base || n <= base); }).length;
    return { k, game, id, name: info?.name || cached?.set.name || its[0]?.set || tracked().find(t => t.key === k)?.name || id, symbol: info?.symbol || '', base, have: base ? numbered : uniq.size, extra: uniq.size - numbered, tracked: tracked().some(t => t.key === k) };
  }).filter(r => r.id).sort((a, b) => (b.base ? b.have / b.base : 0) - (a.base ? a.have / a.base : 0));
}

function draw() {
  const list = rows();
  root.innerHTML = `
    ${binderNav('sets')}
    <header class="pg-head"><div><div class="pg-k">Sets you\u2019re completing</div><h1>Sets</h1></div><div class="pg-acts"><button class="pg-ic primary" id="s-add" aria-label="Track a set"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button></div></header>
    ${list.length ? `<div class="list">${list.map(r => `<a class="li" href="#/set/${r.game}/${encodeURIComponent(r.id)}">
      ${r.symbol ? `<img class="sym" src="${esc(r.symbol)}" alt="" loading="lazy">` : `<span class="sym fallback" aria-hidden="true">${esc(r.id.slice(0, 4).toUpperCase())}</span>`}
      <div class="grow"><div class="t">${esc(r.name)}</div>
        <div class="bar"><i style="width:${r.base ? Math.min(100, Math.round(100 * r.have / r.base)) : 0}%"></i></div></div>
      <div class="v">${r.base ? `${r.have}/${r.base}` : r.have}${r.extra > 0 && r.base ? `<small>+${r.extra} secret</small>` : `<small>${r.base ? Math.round(100 * r.have / r.base) + '%' : ''}</small>`}</div></a>`).join('')}</div>`
      : '<div class="empty"><b>No sets yet</b>Add cards, or track a set to see what you\'re missing.</div>'}`;
  root.querySelector('#s-add').onclick = pickSet;
}

function pickSet() {
  let game = activeGame();
  const m = modal(`<h3>Track a set <button class="btn sm" data-close>Close</button></h3>
    <div class="seg" id="p-game" style="margin-bottom:10px"><button data-g="pokemon" class="${game === 'pokemon' ? 'on' : ''}">Pokémon</button><button data-g="mtg" class="${game === 'mtg' ? 'on' : ''}">MTG</button></div>
    <div class="search">${searchIcon}<input class="input" id="p-q" placeholder="Set name"></div>
    <div class="list" id="p-out" style="margin-top:8px"></div>`);
  const out = m.el.querySelector('#p-out'), q = m.el.querySelector('#p-q');
  const show = async () => {
    out.innerHTML = '<div class="skeleton"></div>';
    const d = dirs[game] || (dirs[game] = await setDirectory(game).catch(() => []));
    const t = q.value.trim().toLowerCase();
    const list = (game === 'mtg' ? d.filter(x => ['expansion', 'core', 'masters', 'draft_innovation', 'commander', 'funny'].includes(x.type)) : [...d].reverse())
      .filter(x => !t || x.name.toLowerCase().includes(t) || x.id.toLowerCase() === t).slice(0, 60);
    out.innerHTML = list.map(x => `<a class="li" href="#/set/${game}/${encodeURIComponent(x.id)}">${x.symbol ? `<img class="sym" src="${esc(x.symbol)}" alt="" loading="lazy">` : `<span class="sym fallback" aria-hidden="true">${esc(x.id.slice(0, 4).toUpperCase())}</span>`}<div class="grow"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.id.toUpperCase())}${x.official ? ` · ${x.official} cards` : ''}</div></div></a>`).join('') || '<div class="empty">No sets found</div>';
  };
  m.el.querySelector('#p-game').onclick = e => { const b = e.target.closest('button'); if (!b) return; game = b.dataset.g; m.el.querySelectorAll('#p-game button').forEach(x => x.classList.toggle('on', x === b)); show(); };
  q.addEventListener('input', debounce(show, 200));
  out.addEventListener('click', e => { if (e.target.closest('a')) m.close(); });
  show();
}

export { itemSetId, setKey };
