// Collection browser: filter by game/binder/text, sort, grid or list, totals, add & export.
import { deckBox } from '../boxview.js';
import { esc, money, searchIcon, debounce } from '../ui.js';
import { items, unitValue, itemTotal, state, save, card } from '../store.js';
import { openSearch, openAddMenu, binders } from './add.js';
import { openImport } from './import.js';
import { binderNav } from './binder-nav.js';
import { tile } from './home.js';
import { finishLabel } from '../api/cards.js';
import { gameOn } from '../config.js';
import { itemSetId, loadSetLite, cachedSetLite } from '../sets.js';

let root, q = '', binder = '';
// Big binders render in chunks as you scroll; `shown` survives navigation so Back restores your place.
const CHUNK = 80;
let shown = CHUNK, io = null, lastKey = '', setIo = null;

// Pokémon collections are organized by set (owned in color, missing grayed out); Magic by grid, list or box.
const viewOptions = () => gameOn('pokemon') ? [['sets', 'By set'], ['grid', 'Grid'], ['list', 'List']] : [['grid', 'Grid'], ['list', 'List'], ['box', 'Box']];
const view = () => { const st = state.settings; const v = gameOn('pokemon') ? (st.pview || 'sets') : (st.view || 'grid'); return viewOptions().some(o => o[0] === v) ? v : viewOptions()[0][0]; };

export async function onPull() {
  const { refreshPrices } = await import('../api/cards.js');
  const { toast } = await import('../ui.js');
  try { const n = await refreshPrices(); toast(`Prices updated for ${n} cards`); } catch { toast("Couldn't update prices. Try again in a moment."); }
}
export function leave() { io?.disconnect(); io = null; setIo?.disconnect(); setIo = null; }

export function render(el) {
  root = el;
  const st = state.settings;
  root.innerHTML = `
    ${binderNav('cards')}
    <div class="row"><h1>Collection</h1><span class="spacer"></span><button class="btn primary" id="c-add">+ Add cards</button></div>
    <p class="sub" id="c-sum"></p>
    <div class="search">${searchIcon}<input class="input" type="search" id="c-q" placeholder="Filter by name, set or number" value="${esc(q)}" aria-label="Filter your binder" enterkeyhint="search"></div>
    <div class="row wrap" style="margin:10px 0">
      <div class="seg" id="c-game">${['all', 'pokemon', 'mtg'].map(g => `<button data-g="${g}" class="${st.game === g ? 'on' : ''}">${{ all: 'All', pokemon: 'Pokémon', mtg: 'MTG' }[g]}</button>`).join('')}</div>
      <select class="input" id="c-sort" style="width:auto">
        ${[['value', 'Value (high → low)'], ['total', 'Total value'], ['recent', 'Recently added'], ['name', 'Name'], ['set', 'Set & number']].map(([v, l]) => `<option value="${v}" ${st.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      <div class="seg" id="c-view">${viewOptions().map(([v, l]) => `<button data-v="${v}" class="${view() === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="chips" id="c-binders"></div>
    <div id="c-out" style="margin-top:12px"></div>
    <div class="row" style="justify-content:center;margin-top:20px"><button class="btn sm" id="c-csv">Export CSV</button></div>`;

  root.querySelector('#c-add').onclick = () => openAddMenu();
  root.querySelector('#c-q').addEventListener('input', debounce(e => { q = e.target.value; draw(); }, 150));
  root.querySelector('#c-game').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.game = b.dataset.g; save(); render(root); };
  root.querySelector('#c-view').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (gameOn('pokemon')) st.pview = b.dataset.v; else st.view = b.dataset.v; save(); render(root); if (view() === 'box') requestAnimationFrame(() => root.querySelector('#c-out')?.scrollIntoView({ block: 'center', behavior: 'smooth' })); };
  root.querySelector('#c-sort').onchange = e => { st.sort = e.target.value; save(); draw(); };
  root.querySelector('#c-binders').onclick = e => { const b = e.target.closest('button[data-b]'); if (!b) return; binder = binder === b.dataset.b ? '' : b.dataset.b; draw(); };
  root.querySelector('#c-csv').onclick = exportCsv;
  draw();
}

export function refresh() { if (root?.isConnected) draw(); }

function filtered() {
  const st = state.settings;
  const t = q.trim().toLowerCase();
  let list = items().filter(i => (st.game === 'all' || i.game === st.game) && (!binder || i.binder === binder) &&
    (!t || `${i.name} ${i.set} ${i.setCode} ${i.number} ${i.binder}`.toLowerCase().includes(t)));
  const by = {
    value: (a, b) => (unitValue(b) ?? -1) - (unitValue(a) ?? -1),
    total: (a, b) => itemTotal(b) - itemTotal(a),
    recent: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    name: (a, b) => a.name.localeCompare(b.name),
    set: (a, b) => (a.set || '').localeCompare(b.set || '') || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }),
  }[st.sort] || (() => 0);
  return list.sort(by);
}

function draw() {
  const list = filtered();
  const total = list.reduce((s, i) => s + itemTotal(i), 0);
  const count = list.reduce((s, i) => s + (i.qty || 1), 0);
  root.querySelector('#c-sum').textContent = `${count.toLocaleString()} cards · ${money(total)}${binder ? ` in "${binder}"` : ''}`;
  const bs = binders();
  root.querySelector('#c-binders').innerHTML = bs.length ? bs.map(b => `<button class="chip ${b === binder ? 'on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('') : '';
  const out = root.querySelector('#c-out');
  if (!items().length) {
    out.innerHTML = `<div class="empty"><b>No cards yet</b>Scan, search, or import from another app.<div class="row" style="justify-content:center;margin-top:12px"><a class="btn primary" href="#/scan">Scan</a><button class="btn" id="c-import2">Import collection</button></div></div>`;
    out.querySelector('#c-import2').onclick = () => openImport();
    return;
  }
  if (!list.length) { out.innerHTML = '<div class="empty"><b>Nothing matches</b>Try clearing the filters.</div>'; return; }
  // Reset the window when the filter/sort changes.
  const key = [q, binder, state.settings.game, state.settings.sort, view()].join('|');
  if (key !== lastKey) { shown = CHUNK; lastKey = key; }
  const page = list.slice(0, shown);
  const more = list.length > shown;
  if (view() === 'sets') return drawSets(out, list);
  if (view() === 'box') {
    io?.disconnect();
    deckBox(out, list.map(i => ({
      key: i.key, name: i.name, image: card(i.key)?.imageLarge || i.image?.replace('/low.webp', '/high.webp'),
      sub: `${esc(i.set || '')} · #${esc(i.number || '')} · <b class="mono">${money(unitValue(i))}</b>${i.qty > 1 ? ` · ×${i.qty}` : ''}`,
    })), { label: 'Your collection', brand: 'Collection', onOpen: c => { location.hash = '#/card/' + encodeURIComponent(c.key); } });
    return;
  }
  if (view() === 'list') {
    out.innerHTML = `<div class="list">${page.map(i => `<a class="li" href="#/card/${encodeURIComponent(i.key)}">
      <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt="">
      <div class="grow"><div class="t">${esc(i.name)}${i.qty > 1 ? ` <span class="muted">×${i.qty}</span>` : ''}</div>
        <div class="s">${esc(i.set || '')} · #${esc(i.number || '')} · ${esc(finishLabel(i.game, i.finish))}${i.grade ? ' · ' + esc(i.grade) : ''}${i.binder ? ' · ' + esc(i.binder) : ''}</div></div>
      <div class="v">${money(unitValue(i))}${i.qty > 1 ? `<small class="muted">${money(itemTotal(i))} total</small>` : ''}</div></a>`).join('')}</div>`;
  } else {
    out.innerHTML = `<div class="grid">${page.map(i => tile(i, unitValue(i))).join('')}</div>`;
  }
  io?.disconnect();
  if (more) {
    out.insertAdjacentHTML('beforeend', `<div class="more-sentinel" aria-hidden="true"></div><p class="small muted" style="text-align:center">Showing ${shown.toLocaleString()} of ${list.length.toLocaleString()}</p>`);
    io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { shown += CHUNK; draw(); } }, { rootMargin: '800px 0px' });
    io.observe(out.querySelector('.more-sentinel'));
  }
}

function exportCsv() {
  const head = ['Game', 'Name', 'Set', 'Set code', 'Number', 'Rarity', 'Finish', 'Condition', 'Grade', 'Qty', 'Unit value', 'Total value', 'Paid each', 'Binder', 'Notes'];
  const rows = items().map(i => [i.game, i.name, i.set, i.setCode, i.number, i.rarity, finishLabel(i.game, i.finish), i.condition, i.grade, i.qty, unitValue(i)?.toFixed(2) ?? '', itemTotal(i).toFixed(2), i.paid ?? '', i.binder, i.notes]);
  const csv = [head, ...rows].map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `toploader-collection-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

// ---------- Pokémon: your binder, set by set ----------
// Each set you own cards from gets a section with every card in the set: yours in full color
// (with how many and what they're worth), the ones you're missing grayed out.
function drawSets(out, list) {
  setIo?.disconnect();
  const t = q.trim().toLowerCase();
  const groups = new Map();
  for (const i of list) {
    const id = itemSetId(i) || 'unknown';
    if (!groups.has(id)) groups.set(id, { id, name: i.set || id, items: [], last: '' });
    const g = groups.get(id);
    g.items.push(i);
    if ((i.addedAt || '') > g.last) g.last = i.addedAt || '';
  }
  const sets = [...groups.values()].sort((a, b) => b.last.localeCompare(a.last));
  const closed = state.settings.closedSets || {};
  out.innerHTML = sets.map(g => `<section class="setsec${closed[g.id] ? ' closed' : ''}" data-id="${esc(g.id)}">${setSection(g, t)}</section>`).join('');
  // Fill in each set's full card list as it scrolls into view.
  setIo = new IntersectionObserver(es => es.forEach(async e => {
    if (!e.isIntersecting) return;
    const sec = e.target; setIo.unobserve(sec);
    const g = groups.get(sec.dataset.id);
    if (!g || cachedSetLite('pokemon', g.id)) return;
    sec.classList.add('loading');
    await loadSetLite('pokemon', g.id).catch(() => null);
    if (sec.isConnected) { sec.classList.remove('loading'); sec.innerHTML = setSection(g, t); }
  }), { rootMargin: '600px 0px' });
  out.querySelectorAll('.setsec').forEach(s => setIo.observe(s));
  out.onclick = e => {
    const h = e.target.closest('.setsec-h'); if (!h) return;
    const sec = h.closest('.setsec');
    sec.classList.toggle('closed');
    const c = { ...(state.settings.closedSets || {}) };
    if (sec.classList.contains('closed')) c[sec.dataset.id] = 1; else delete c[sec.dataset.id];
    state.settings.closedSets = c; save();
    h.setAttribute('aria-expanded', String(!sec.classList.contains('closed')));
  };
}

function setSection(g, t) {
  const lite = cachedSetLite('pokemon', g.id);
  const byKey = new Map();
  for (const i of g.items) { if (!byKey.has(i.key)) byKey.set(i.key, []); byKey.get(i.key).push(i); }
  const value = g.items.reduce((s, i) => s + (itemTotal(i) || 0), 0);
  const cards = lite ? lite.cards : [...byKey.keys()].map(k => ({ key: k, ...byKey.get(k)[0] }));
  const total = lite ? (lite.set.official || lite.cards.length) : null;
  const have = lite ? lite.cards.filter(c => byKey.has(c.key)).length : byKey.size;
  const pct = total ? Math.min(1, have / total) : 0;
  const shownCards = t ? cards.filter(c => (c.name || '').toLowerCase().includes(t) || String(c.number) === t) : cards;
  const sym = lite?.set.symbol;
  return `<button class="setsec-h" aria-expanded="${!(state.settings.closedSets || {})[g.id]}">
      <span class="setsec-sym">${sym ? `<img src="${esc(sym)}" alt="" loading="lazy">` : `<b>${esc(String(g.id).toUpperCase().slice(0, 4))}</b>`}</span>
      <span class="grow"><span class="t">${esc(lite?.set.name || g.name)}</span>
        <span class="s"><b class="mono">${have}${total ? ` / ${total}` : ''}</b>${total ? ` · ${Math.round(pct * 100)}%` : ''} · <span class="mono">${money(value)}</span></span>
        ${total ? `<span class="bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></span>` : ''}</span>
      <span class="chev" aria-hidden="true"></span>
    </button>
    <div class="setsec-body">${shownCards.map(c => binderTile(c, byKey.get(c.key))).join('') || '<p class="small muted">No matches in this set.</p>'}
      ${lite ? `<a class="setsec-more" href="#/set/pokemon/${encodeURIComponent(g.id)}">Set details, cost to finish and wishlist ›</a>` : '<p class="small muted setsec-wait">Loading the rest of this set…</p>'}</div>`;
}

function binderTile(c, mine) {
  const qty = mine ? mine.reduce((s, i) => s + (i.qty || 1), 0) : 0;
  const val = mine ? mine.reduce((s, i) => s + (itemTotal(i) || 0), 0) : 0;
  return `<a class="btile${mine ? '' : ' missing'}" href="#/card/${encodeURIComponent(c.key)}" title="${esc(c.name)} · #${esc(c.number)}${mine ? '' : ' · missing'}">
    ${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="${esc(c.name)}">` : `<span class="ph">${esc(c.name)}</span>`}
    <span class="num">${esc(c.number)}</span>
    ${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}
    ${mine && val ? `<span class="val">${money(val, { cents: val < 100 })}</span>` : ''}
  </a>`;
}
