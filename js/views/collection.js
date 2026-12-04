// Collection browser: filter by game/binder/text, sort, grid or list, totals, add & export.
import { deckBox } from '../boxview.js';
import { esc, money, searchIcon, debounce } from '../ui.js';
import { items, unitValue, itemTotal, state, save, card } from '../store.js';
import { openSearch, openAddMenu, binders } from './add.js';
import { openImport } from './import.js';
import { binderNav } from './binder-nav.js';
import { tile } from './home.js';
import { finishLabel } from '../api/cards.js';

let root, q = '', binder = '';
// Big binders render in chunks as you scroll; `shown` survives navigation so Back restores your place.
const CHUNK = 80;
let shown = CHUNK, io = null, lastKey = '';

export async function onPull() {
  const { refreshPrices } = await import('../api/cards.js');
  const { toast } = await import('../ui.js');
  try { const n = await refreshPrices(); toast(`Prices updated for ${n} cards`); } catch { toast("Couldn't update prices. Try again in a moment."); }
}
export function leave() { io?.disconnect(); io = null; }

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
      <div class="seg" id="c-view"><button data-v="grid" class="${!['list', 'box'].includes(st.view) ? 'on' : ''}">Grid</button><button data-v="list" class="${st.view === 'list' ? 'on' : ''}">List</button><button data-v="box" class="${st.view === 'box' ? 'on' : ''}">Box</button></div>
    </div>
    <div class="chips" id="c-binders"></div>
    <div id="c-out" style="margin-top:12px"></div>
    <div class="row" style="justify-content:center;margin-top:20px"><button class="btn sm" id="c-csv">Export CSV</button></div>`;

  root.querySelector('#c-add').onclick = () => openAddMenu();
  root.querySelector('#c-q').addEventListener('input', debounce(e => { q = e.target.value; draw(); }, 150));
  root.querySelector('#c-game').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.game = b.dataset.g; save(); render(root); };
  root.querySelector('#c-view').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.view = b.dataset.v; save(); render(root); if (st.view === 'box') requestAnimationFrame(() => root.querySelector('#c-out')?.scrollIntoView({ block: 'center', behavior: 'smooth' })); };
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
  const key = [q, binder, state.settings.game, state.settings.sort, state.settings.view].join('|');
  if (key !== lastKey) { shown = CHUNK; lastKey = key; }
  const page = list.slice(0, shown);
  const more = list.length > shown;
  if (state.settings.view === 'box') {
    io?.disconnect();
    deckBox(out, list.map(i => ({
      key: i.key, name: i.name, image: card(i.key)?.imageLarge || i.image?.replace('/low.webp', '/high.webp'),
      sub: `${esc(i.set || '')} · #${esc(i.number || '')} · <b class="mono">${money(unitValue(i))}</b>${i.qty > 1 ? ` · ×${i.qty}` : ''}`,
    })), { label: 'Your collection', brand: 'Collection', onOpen: c => { location.hash = '#/card/' + encodeURIComponent(c.key); } });
    return;
  }
  if (state.settings.view === 'list') {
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
