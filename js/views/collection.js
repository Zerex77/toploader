// Collection browser: filter by game/binder/text, sort, grid or list, totals, add & export.
import { esc, money, searchIcon, debounce } from '../ui.js';
import { items, unitValue, itemTotal, state, save } from '../store.js';
import { openSearch, binders } from './add.js';
import { openImport } from './import.js';
import { tile } from './home.js';
import { finishLabel } from '../api/cards.js';

let root, q = '', binder = '';

export function render(el) {
  root = el;
  const st = state.settings;
  root.innerHTML = `
    <div class="row"><h1>Collection</h1><span class="spacer"></span><button class="btn" id="c-import">Import</button><button class="btn primary" id="c-add">+ Add card</button></div>
    <p class="sub" id="c-sum"></p>
    <div class="search">${searchIcon}<input class="input" id="c-q" placeholder="Filter by name, set or number" value="${esc(q)}"></div>
    <div class="row wrap" style="margin:10px 0">
      <div class="seg" id="c-game">${['all', 'pokemon', 'mtg'].map(g => `<button data-g="${g}" class="${st.game === g ? 'on' : ''}">${{ all: 'All', pokemon: 'Pokémon', mtg: 'MTG' }[g]}</button>`).join('')}</div>
      <select class="input" id="c-sort" style="width:auto">
        ${[['value', 'Value (high → low)'], ['total', 'Total value'], ['recent', 'Recently added'], ['name', 'Name'], ['set', 'Set & number']].map(([v, l]) => `<option value="${v}" ${st.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      <div class="seg" id="c-view"><button data-v="grid" class="${st.view !== 'list' ? 'on' : ''}">Grid</button><button data-v="list" class="${st.view === 'list' ? 'on' : ''}">List</button></div>
    </div>
    <div class="chips" id="c-binders"></div>
    <div id="c-out" style="margin-top:12px"></div>
    <h2>Backup</h2>
    <div class="row wrap"><button class="btn sm" id="c-csv">Export CSV</button><span class="small muted">Full backup and restore are under Account.</span></div>`;

  root.querySelector('#c-add').onclick = () => openSearch();
  root.querySelector('#c-import').onclick = () => openImport();
  root.querySelector('#c-q').addEventListener('input', debounce(e => { q = e.target.value; draw(); }, 150));
  root.querySelector('#c-game').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.game = b.dataset.g; save(); render(root); };
  root.querySelector('#c-view').onclick = e => { const b = e.target.closest('button'); if (!b) return; st.view = b.dataset.v; save(); render(root); };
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
    out.innerHTML = `<div class="empty"><b>No cards yet</b>Scan a card, search for one, or bring your collection over from Collectr, TCGplayer, ManaBox or Moxfield.<div class="row" style="justify-content:center;margin-top:12px"><a class="btn primary" href="#/scan">Scan</a><button class="btn" id="c-import2">Import collection</button></div></div>`;
    out.querySelector('#c-import2').onclick = () => openImport();
    return;
  }
  if (!list.length) { out.innerHTML = '<div class="empty"><b>Nothing matches</b>Try clearing the filters.</div>'; return; }
  if (state.settings.view === 'list') {
    out.innerHTML = `<div class="list">${list.map(i => `<a class="li" href="#/card/${encodeURIComponent(i.key)}">
      <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt="">
      <div class="grow"><div class="t">${esc(i.name)}${i.qty > 1 ? ` <span class="muted">×${i.qty}</span>` : ''}</div>
        <div class="s">${esc(i.set || '')} · #${esc(i.number || '')} · ${esc(finishLabel(i.game, i.finish))}${i.grade ? ' · ' + esc(i.grade) : ''}${i.binder ? ' · ' + esc(i.binder) : ''}</div></div>
      <div class="v">${money(unitValue(i))}${i.qty > 1 ? `<small class="muted">${money(itemTotal(i))} total</small>` : ''}</div></a>`).join('')}</div>`;
  } else {
    out.innerHTML = `<div class="grid">${list.map(i => tile(i, unitValue(i))).join('')}</div>`;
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
