// Collection browser: filter by game/binder/text, sort, grid or list, totals, add & export.
import { deckBox } from '../boxview.js';
import { esc, money, searchIcon, debounce } from '../ui.js';
import { items, unitValue, itemTotal, state, save, card, card as cachedCard, showPrices } from '../store.js';
import { openSearch, openAddMenu, binders } from './add.js';
import { openImport } from './import.js';
import { binderNav } from './binder-nav.js';
import { tile } from './home.js';
import { finishLabel } from '../api/cards.js';
import { gameOn } from '../config.js';
import { itemSetId, loadSetLite, cachedSetLite, setDirectory } from '../sets.js';
import { modal, toast } from '../ui.js';
import { reduced } from '../motion.js';
import { pokemonByIds } from '../api/pokemon.js';
import { openAddSheet } from './add.js';
import { openWantSheet } from './want.js';
import { deckUsage, norm } from '../decklist.js';
import { putRecord, deleteRecord, restoreRecord, batch, cacheCard } from '../store.js';
import { ownedCards, fillOwnedDetails } from '../deckops.js';
import { LANGS } from './add.js';
import { swipeRow, swipeToDelete } from '../swipe.js';

let root, q = '', binder = '';
let selecting = false;
const sel = new Set();
// Big binders render in chunks as you scroll; `shown` survives navigation so Back restores your place.
const CHUNK = 80;
let shown = CHUNK, io = null, lastKey = '', setIo = null;

// Pokémon collections are organized by set (owned cards framed in gold, missing ones marked Need); Magic by grid, list or box.
const viewOptions = () => gameOn('pokemon') ? [['sets', 'By set'], ['grid', 'Grid'], ['list', 'List']] : [['grid', 'Grid'], ['list', 'List'], ['box', 'Box']];
const view = () => { const st = state.settings; const v = gameOn('pokemon') ? (st.pview || 'sets') : (st.view || 'grid'); return viewOptions().some(o => o[0] === v) ? v : viewOptions()[0][0]; };

export async function onPull() {
  const { refreshPrices } = await import('../api/cards.js');
  const { toast } = await import('../ui.js');
  try { const n = await refreshPrices(); toast(`Prices updated for ${n} cards`); } catch { toast("Couldn't update prices. Try again in a moment."); }
}
export function leave() { io?.disconnect(); io = null; setIo?.disconnect(); setIo = null; selecting = false; sel.clear(); document.querySelector('#c-selbar')?.remove(); }

// View & sort: one sheet instead of three rows of controls.
function openView() {
  const st = state.settings;
  const m = modal('<div id="vw"></div>');
  const el = m.el.querySelector('#vw');
  const drawV = () => {
    el.innerHTML = `<h3>View &amp; sort <button class="btn sm" data-close>Done</button></h3>
      <h4 class="dc-h">Show as</h4>
      <div class="seg" id="vw-view">${viewOptions().map(([v, l]) => `<button data-v="${v}" class="${view() === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${view() === 'grid' ? `<h4 class="dc-h">Card size</h4><div class="seg" id="vw-size">${[[2, 'Large'], [3, 'Medium'], [4, 'Small']].map(([n, l]) => `<button data-n="${n}" class="${(st.density || 2) === n ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
      <h4 class="dc-h">Sort by</h4>
      <div class="pills pr-chips" id="vw-sort">${[['recent', 'Recently added'], ['name', 'Name'], ['set', 'Set & number'], ['value', 'Value'], ['total', 'Total value']].map(([v, l]) => `<button data-s="${v}" class="${st.sort === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="btn block ghost" id="vw-csv" style="margin-top:18px">Export as CSV</button>`;
  };
  el.addEventListener('click', e => {
    const v = e.target.closest('#vw-view [data-v]'); if (v) { if (gameOn('pokemon')) st.pview = v.dataset.v; else st.view = v.dataset.v; save(); drawV(); render(root); return; }
    const n = e.target.closest('#vw-size [data-n]'); if (n) { st.density = Number(n.dataset.n); save(); drawV(); draw(); return; }
    const so = e.target.closest('#vw-sort [data-s]'); if (so) { st.sort = so.dataset.s; save(); drawV(); draw(); return; }
    if (e.target.closest('#vw-csv')) { m.close(); exportCsv(); }
  });
  drawV();
}

export function render(el) {
  root = el;
  const st = state.settings;
  root.innerHTML = `
    ${binderNav('cards')}
    <header class="pg-head"><div><div class="pg-k" id="c-sum"></div><h1>${gameOn('pokemon') ? 'Binder' : 'Collection'}</h1></div>
      <div class="pg-acts">
        <button class="pg-ic" id="c-select" aria-label="Select cards" aria-pressed="false"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></svg></button>
        <button class="pg-ic primary" id="c-add" aria-label="Add cards"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button>
      </div></header>
    <div class="pg-search">
      <div class="search">${searchIcon}<input class="input" type="search" id="c-q" placeholder="Search your ${gameOn('pokemon') ? 'binder' : 'cards'}" value="${esc(q)}" aria-label="Filter your binder" enterkeyhint="search"></div>
      <button class="pg-ic" id="c-filter" aria-label="Filters"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg><span class="cnt" id="c-fcount"></span></button>
      <button class="pg-ic" id="c-viewbtn" aria-label="View and sort"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg></button>
    </div>
    <div class="chips" id="c-active"></div>
    <div class="chips" id="c-binders"></div>
    <div id="c-out" style="margin-top:12px"></div>`;

  root.querySelector('#c-add').onclick = () => openAddMenu();
  root.querySelector('#c-q').addEventListener('input', debounce(e => { q = e.target.value; draw(); }, 150));
  root.querySelector('#c-viewbtn').onclick = openView;
  root.querySelector('#c-binders').onclick = e => { const b = e.target.closest('button[data-b]'); if (!b) return; binder = binder === b.dataset.b ? '' : b.dataset.b; draw(); };
  root.querySelector('#c-filter').onclick = openFilters;
  root.querySelector('#c-select').onclick = () => { selecting = !selecting; sel.clear(); draw(); };
  root.querySelector('#c-active').onclick = e => { const b = e.target.closest('[data-clear]'); if (!b) return; clearFilter(b.dataset.clear); draw(); };
  root.querySelector('#c-out').addEventListener('click', e => {
    if (!selecting) return;
    const a = e.target.closest('[data-item]'); if (!a) return;
    e.preventDefault();
    const id = a.dataset.item;
    if (sel.has(id)) sel.delete(id); else sel.add(id);
    a.classList.toggle('picked', sel.has(id));
    a.setAttribute('aria-pressed', String(sel.has(id)));
    drawSelBar();
  }, true);
  draw();
}

export function refresh() { if (root?.isConnected) draw(); }

function filtered() {
  const st = state.settings;
  const t = q.trim().toLowerCase();
  const f = cf();
  const info = infoIndex();
  const use = f.deck ? { mtg: deckUsage('mtg'), pokemon: deckUsage('pokemon') } : null;
  let list = items().filter(i => (st.game === 'all' || i.game === st.game) && (!binder || i.binder === binder) &&
    (!t || `${i.name} ${i.set} ${i.setCode} ${i.number} ${i.binder}`.toLowerCase().includes(t)) && passes(i, f, info, use));
  const by = {
    value: (a, b) => (unitValue(b) ?? -1) - (unitValue(a) ?? -1),
    total: (a, b) => itemTotal(b) - itemTotal(a),
    recent: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    name: (a, b) => a.name.localeCompare(b.name),
    set: (a, b) => (a.set || '').localeCompare(b.set || '') || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }),
  }[st.sort] || (() => 0);
  return list.sort(by);
}

/* ---------- filters ---------- */
const MTG_COLORS = [['W', 'White'], ['U', 'Blue'], ['B', 'Black'], ['R', 'Red'], ['G', 'Green'], ['C', 'Colorless'], ['M', 'Multicolor']];
const MTG_TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle'];
const POKE_TYPES = ['Pokémon', 'Trainer', 'Energy'];
const PRICES = [[0, 'Any'], [1, '$1+'], [5, '$5+'], [20, '$20+'], [100, '$100+']];
const cf = () => (state.settings.cf ||= {});
const activeCount = f => ['colors', 'types', 'rarity'].reduce((n, k) => n + (f[k]?.length || 0), 0) + ['finish', 'set', 'deck', 'lang'].filter(k => f[k]).length + (f.min ? 1 : 0) + (f.trade ? 1 : 0) + (f.special ? 1 : 0);
// Card details (colors, type) by printing, falling back to any printing with the same name.
function infoIndex() {
  const byName = new Map();
  for (const c of Object.values(state.cards || {})) if (c?.name && (c.type || c.category)) byName.set(c.game + ':' + norm(c.name), c);
  return i => card(i.key) || byName.get(i.game + ':' + norm(i.name)) || null;
}
const typeOf = c => {
  if (!c) return null;
  if (c.game === 'mtg') return MTG_TYPES.find(t => (c.type || '').includes(t)) || null;
  const cat = String(c.category || c.supertype || '');
  return /^pok/i.test(cat) ? 'Pokémon' : /^trainer/i.test(cat) ? 'Trainer' : /^energy/i.test(cat) ? 'Energy' : null;
};
const isFoil = i => !['nonfoil', 'normal'].includes(i.finish || 'nonfoil');
function passes(i, f, info, use) {
  if (f.trade && !i.trade) return false;
  if (f.finish && (f.finish === 'foil') !== isFoil(i)) return false;
  if (f.min && (unitValue(i) ?? 0) < f.min) return false;
  if (f.set && i.setCode !== f.set) return false;
  if (f.lang && (f.lang === 'other' ? !i.lang : (i.lang || '') !== (f.lang === 'en' ? '' : f.lang))) return false;
  if (f.special && !(i.signed || i.altered || i.grade)) return false;
  if (f.rarity?.length && !f.rarity.includes((i.rarity || '').toLowerCase())) return false;
  if (f.deck) { const inDeck = (use[i.game]?.get(norm(i.name)) || []).length > 0; if ((f.deck === 'in') !== inDeck) return false; }
  if (f.colors?.length || f.types?.length) {
    const c = info(i);
    if (!c) return false;
    if (f.types?.length && !f.types.includes(typeOf(c))) return false;
    if (f.colors?.length && i.game === 'mtg') {
      const ci = c.colors || [];
      const ok = f.colors.some(x => x === 'C' ? !ci.length : x === 'M' ? ci.length > 1 : ci.includes(x));
      if (!ok) return false;
    }
  }
  return true;
}
function clearFilter(k) {
  const f = cf();
  if (k === 'all') { state.settings.cf = {}; save(); return; }
  const [key, val] = k.split(':');
  if (Array.isArray(f[key])) f[key] = f[key].filter(x => x !== val); else delete f[key];
  save();
}
function activeChips() {
  const f = cf(), out = [];
  const nameOf = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless', M: 'Multicolor' };
  for (const c of f.colors || []) out.push([`colors:${c}`, nameOf[c]]);
  for (const t of f.types || []) out.push([`types:${t}`, t]);
  for (const r of f.rarity || []) out.push([`rarity:${r}`, r[0].toUpperCase() + r.slice(1)]);
  if (f.finish) out.push(['finish', f.finish === 'foil' ? 'Foil' : 'Non-foil']);
  if (f.min) out.push(['min', `$${f.min}+`]);
  if (f.set) out.push(['set', f.set.toUpperCase()]);
  if (f.trade) out.push(['trade', 'For trade']);
  if (f.deck) out.push(['deck', f.deck === 'in' ? 'In a deck' : 'Not in any deck']);
  if (f.lang) out.push(['lang', f.lang === 'other' ? 'Not English' : (LANGS.find(([k]) => k === f.lang)?.[1] || 'English')]);
  if (f.special) out.push(['special', 'Graded, signed or altered']);
  return out;
}

function openFilters() {
  const st = state.settings;
  const game = st.game === 'pokemon' ? 'pokemon' : st.game === 'mtg' ? 'mtg' : (gameOn('mtg') && !gameOn('pokemon') ? 'mtg' : gameOn('pokemon') && !gameOn('mtg') ? 'pokemon' : 'all');
  const mine = items().filter(i => game === 'all' || i.game === game);
  const sets = [...new Map(mine.filter(i => i.setCode).map(i => [i.setCode, i.set || i.setCode])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const rarities = [...new Set(mine.map(i => (i.rarity || '').toLowerCase()).filter(Boolean))].sort((a, b) => ['common', 'uncommon', 'rare', 'mythic'].indexOf(a) - ['common', 'uncommon', 'rare', 'mythic'].indexOf(b) || a.localeCompare(b));
  const m = modal('<div id="cf"></div>');
  const el = m.el.querySelector('#cf');
  const f = cf();
  const chipRow = (key, opts, multi = true) => `<div class="pills pr-chips cf-row" data-key="${key}" data-multi="${multi}">${opts.map(([v, l]) => {
    const on = multi ? (f[key] || []).includes(v) : f[key] === v || (!f[key] && v === '');
    return `<button type="button" data-v="${esc(String(v))}" class="${on ? 'on' : ''}" aria-pressed="${on}">${esc(l)}</button>`;
  }).join('')}</div>`;
  const drawF = () => {
    const n = filtered().length;
    el.innerHTML = `<h3>Filters <button class="btn sm" data-close>Show ${n.toLocaleString()}</button></h3>
      ${game !== 'pokemon' ? `<h4 class="dc-h">Color${game === 'all' ? ' <small class="muted">(Magic)</small>' : ''}</h4>${chipRow('colors', MTG_COLORS)}` : ''}
      <h4 class="dc-h">Card type</h4>${chipRow('types', (game === 'mtg' ? MTG_TYPES : game === 'pokemon' ? POKE_TYPES : [...MTG_TYPES, ...POKE_TYPES]).map(t => [t, t]))}
      ${rarities.length ? `<h4 class="dc-h">Rarity</h4>${chipRow('rarity', rarities.map(r => [r, r[0].toUpperCase() + r.slice(1)]))}` : ''}
      <h4 class="dc-h">Finish</h4>${chipRow('finish', [['', 'Any'], ['foil', 'Foil'], ['nonfoil', 'Non-foil']], false)}
      <h4 class="dc-h">Value each</h4>${chipRow('min', PRICES, false)}
      <h4 class="dc-h">Decks</h4>${chipRow('deck', [['', 'Any'], ['in', 'In a deck'], ['out', 'Not in any deck']], false)}
      <h4 class="dc-h">Other</h4><div class="pills pr-chips cf-row" data-key="flags">
        <button type="button" data-flag="trade" class="${f.trade ? 'on' : ''}" aria-pressed="${!!f.trade}">For trade</button>
        <button type="button" data-flag="special" class="${f.special ? 'on' : ''}" aria-pressed="${!!f.special}">Graded, signed or altered</button></div>
      <div class="two" style="margin-top:12px">
        <label class="field"><span>Set</span><select class="input" id="cf-set"><option value="">Any set</option>${sets.map(([c, n]) => `<option value="${esc(c)}" ${f.set === c ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label class="field"><span>Language</span><select class="input" id="cf-lang"><option value="">Any</option><option value="en" ${f.lang === 'en' ? 'selected' : ''}>English</option><option value="other" ${f.lang === 'other' ? 'selected' : ''}>Not English</option>${LANGS.slice(1).map(([k, l]) => `<option value="${k}" ${f.lang === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      ${activeCount(f) ? '<button class="btn block" id="cf-clear" style="margin-top:8px">Clear all filters</button>' : ''}
      <p class="small muted" id="cf-note"></p>`;
  };
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const row = b.closest('.cf-row');
    if (b.id === 'cf-clear') { state.settings.cf = {}; save(); Object.keys(f).forEach(k => delete f[k]); drawF(); draw(); return; }
    if (b.dataset.flag) { f[b.dataset.flag] = !f[b.dataset.flag]; if (!f[b.dataset.flag]) delete f[b.dataset.flag]; }
    else if (row && b.dataset.v != null) {
      const key = row.dataset.key, v = key === 'min' ? Number(b.dataset.v) : b.dataset.v;
      if (row.dataset.multi === 'true') { const arr = f[key] || []; f[key] = arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]; if (!f[key].length) delete f[key]; }
      else if (!v) delete f[key]; else f[key] = v;
    } else return;
    save(); drawF(); draw();
  });
  el.addEventListener('change', e => {
    if (e.target.id === 'cf-set') { if (e.target.value) f.set = e.target.value; else delete f.set; }
    if (e.target.id === 'cf-lang') { if (e.target.value) f.lang = e.target.value; else delete f.lang; }
    save(); drawF(); draw();
  });
  drawF();
  // Color and type need card details; older collections may not have them yet.
  const need = game !== 'pokemon' && ownedCards('mtg').some(e => !e.card?.type);
  if (need) {
    el.querySelector('#cf-note').textContent = 'Getting card details for color and type filters…';
    fillOwnedDetails(ownedCards('mtg'), cacheCard).finally(() => { if (el.isConnected) { drawF(); draw(); } });
  }
}

/* ---------- select many ---------- */
function drawSelBar() {
  let bar = document.querySelector('#c-selbar');
  if (!selecting) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'c-selbar'; bar.className = 'selbar'; document.body.appendChild(bar); bar.addEventListener('click', selAction); }
  const n = sel.size;
  bar.innerHTML = `<div class="selbar-top"><b>${n ? `${n} selected` : 'Tap cards to select'}</b><span class="spacer"></span><button class="btn sm ghost" data-s="all">Select all ${filtered().length}</button><button class="btn sm" data-s="done">Done</button></div>
    <div class="selbar-acts">
      <button class="btn sm" data-s="binder" ${n ? '' : 'disabled'}>Binder</button>
      <button class="btn sm" data-s="trade" ${n ? '' : 'disabled'}>For trade</button>
      <button class="btn sm" data-s="cond" ${n ? '' : 'disabled'}>Condition</button>
      <button class="btn sm danger-text" data-s="delete" ${n ? '' : 'disabled'}>Delete</button></div>`;
}
function selAction(e) {
  const b = e.target.closest('[data-s]'); if (!b || b.disabled) return;
  const a = b.dataset.s;
  const chosen = () => items().filter(i => sel.has(i.id));
  const update = (fn, msg) => {
    const before = chosen().map(i => ({ ...i }));
    batch(() => chosen().forEach(i => putRecord('item', fn({ ...i }), i.id)));
    toast(msg, { action: { label: 'Undo', run: () => batch(() => before.forEach(i => putRecord('item', i, i.id))) } });
    draw();
  };
  if (a === 'done') { selecting = false; sel.clear(); draw(); return; }
  if (a === 'all') { filtered().forEach(i => sel.add(i.id)); draw(); return; }
  if (a === 'trade') {
    const allOn = chosen().every(i => i.trade);
    return update(i => ({ ...i, trade: !allOn }), allOn ? `Took ${sel.size} off your trade list` : `Marked ${sel.size} for trade`);
  }
  if (a === 'delete') {
    const list = chosen();
    batch(() => list.forEach(i => deleteRecord(i.id)));
    sel.clear();
    toast(`Deleted ${list.length} card${list.length === 1 ? '' : 's'}`, { action: { label: 'Undo', run: () => batch(() => list.forEach(i => restoreRecord(i.id))) } });
    draw(); return;
  }
  if (a === 'binder') {
    const bs = binders();
    const m = modal(`<h3>Move ${sel.size} to a binder <button class="btn sm" data-close>Cancel</button></h3>
      ${bs.length ? `<div class="pills" style="flex-wrap:wrap">${bs.map(x => `<button type="button" data-b="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}
      <form id="sb-new" class="row" style="margin-top:12px;gap:8px"><input class="input" id="sb-name" placeholder="New binder name" autocomplete="off"><button class="btn primary">Move</button></form>
      <button class="btn block" data-b="" style="margin-top:10px">No binder</button>`);
    const go = name => { m.close(); update(i => ({ ...i, binder: name }), name ? `Moved ${sel.size} to ${name}` : `Took ${sel.size} out of their binders`); };
    m.el.addEventListener('click', ev => { const x = ev.target.closest('[data-b]'); if (x) go(x.dataset.b); });
    m.el.querySelector('#sb-new').addEventListener('submit', ev => { ev.preventDefault(); const v = m.el.querySelector('#sb-name').value.trim(); if (v) go(v); });
    return;
  }
  if (a === 'cond') {
    const m = modal(`<h3>Condition for ${sel.size} <button class="btn sm" data-close>Cancel</button></h3>
      <div class="pills">${['NM', 'LP', 'MP', 'HP', 'DMG'].map(x => `<button type="button" data-c="${x}">${x}</button>`).join('')}</div>`);
    m.el.addEventListener('click', ev => { const x = ev.target.closest('[data-c]'); if (!x) return; m.close(); update(i => ({ ...i, condition: x.dataset.c }), `Set ${sel.size} to ${x.dataset.c}`); });
  }
}

function draw() {
  const list = filtered();
  const fN = activeCount(cf());
  root.querySelector('#c-fcount').textContent = fN ? String(fN) : '';
  root.querySelector('#c-filter').classList.toggle('on', !!fN);
  root.querySelector('#c-select').classList.toggle('on', selecting);
  root.querySelector('#c-select').setAttribute('aria-pressed', String(selecting));
  const chips = activeChips();
  root.querySelector('#c-active').innerHTML = chips.length ? chips.map(([k, l]) => `<button class="chip on" data-clear="${esc(k)}" aria-label="Remove filter ${esc(l)}">${esc(l)} ✕</button>`).join('') + (chips.length > 1 ? '<button class="chip" data-clear="all">Clear all</button>' : '') : '';
  root.classList.toggle('selecting', selecting);
  drawSelBar();
  const total = list.reduce((s, i) => s + itemTotal(i), 0);
  const count = list.reduce((s, i) => s + (i.qty || 1), 0);
  const sets = new Set(list.map(i => i.game + ':' + (i.setCode || i.set || ''))).size;
  root.querySelector('#c-sum').textContent = `${count.toLocaleString()} cards · ${sets} ${sets === 1 ? 'set' : 'sets'}${showPrices() ? ` · ${money(total)}` : ''}${binder ? ` in "${binder}"` : ''}`;
  const bs = binders();
  root.querySelector('#c-binders').innerHTML = bs.length ? bs.map(b => `<button class="chip ${b === binder ? 'on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('') : '';
  const out = root.querySelector('#c-out');
  // Pokémon binder shows every set even before you own anything, so you can browse them.
  if (view() === 'sets') return drawSets(out, list);
  if (!items().length) {
    out.innerHTML = `<div class="empty"><b>No cards yet</b>Scan, search, or import from another app.<div class="row" style="justify-content:center;margin-top:12px"><a class="btn primary" href="#/scan">Scan</a><button class="btn" id="c-import2">Import collection</button></div></div>`;
    out.querySelector('#c-import2').onclick = () => openImport();
    return;
  }
  if (!list.length) { out.innerHTML = '<div class="empty"><b>Nothing matches</b>Try clearing the filters.</div>'; return; }
  // Reset the window when the filter/sort changes.
  const key = [q, binder, state.settings.game, state.settings.sort, view(), JSON.stringify(cf())].join('|');
  if (key !== lastKey) { shown = CHUNK; lastKey = key; }
  const page = list.slice(0, shown);
  const more = list.length > shown;
  if (view() === 'sets') return drawSets(out, list);
  if (view() === 'box') {
    io?.disconnect();
    deckBox(out, list.map(i => ({
      key: i.key, name: i.name, image: card(i.key)?.imageLarge || i.image?.replace('/low.webp', '/high.webp'),
      sub: `${esc(i.set || '')} · #${esc(i.number || '')}${showPrices() ? ` · <b class="mono">${money(unitValue(i))}</b>` : ''}${i.qty > 1 ? ` · ×${i.qty}` : ''}`,
    })), { label: 'Your collection', brand: 'Collection', onOpen: c => { location.hash = '#/card/' + encodeURIComponent(c.key); } });
    return;
  }
  if (view() === 'list') {
    out.innerHTML = `<div class="list">${page.map(i => swipeRow(esc(i.id), `<a class="li${sel.has(i.id) ? ' picked' : ''}" data-item="${esc(i.id)}" href="#/card/${encodeURIComponent(i.key)}">
      <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt="">
      <div class="grow"><div class="t">${esc(i.name)}${i.qty > 1 ? ` <span class="muted">×${i.qty}</span>` : ''}</div>
        <div class="s">${esc(i.set || '')} · #${esc(i.number || '')} · ${esc(finishLabel(i.game, i.finish))}${i.grade ? ' · ' + esc(i.grade) : ''}${i.lang ? ' · ' + esc(i.lang.toUpperCase()) : ''}${i.signed ? ' · Signed' : ''}${i.altered ? ' · Altered' : ''}${i.binder ? ' · ' + esc(i.binder) : ''}${i.trade ? ' · <b class="trade-tag">Trade</b>' : ''}</div></div>
      ${showPrices() ? `<div class="v">${money(unitValue(i))}${i.qty > 1 ? `<small class="muted">${money(itemTotal(i))} total</small>` : ''}</div>` : ''}</a>`)).join('')}</div>`;
    // Swipe a row left to remove it (Undo in the toast). The card page's Remove picks how many and why.
    swipeToDelete(out, id => {
      const it = items().find(x => x.id === id);
      if (!it || selecting) return draw();
      deleteRecord(id);
      toast(`Removed ${it.qty > 1 ? `${it.qty}× ` : ''}${it.name}`, { action: { label: 'Undo', run: () => restoreRecord(id) } });
    });
  } else {
    out.innerHTML = `<div class="grid d${state.settings.density || 2}">${page.map(i => tile(i, unitValue(i), sel.has(i.id))).join('')}</div>`;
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
// Every Pokémon set is here: the ones you own cards from first (open), then every other set
// (closed until you open it). Inside a set, every card: all in full color; yours get a gold frame, missing ones a dashed outline and a Need tag.
let dirCache = null;
async function drawSets(out, list) {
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
  const mine = [...groups.values()].sort((a, b) => b.last.localeCompare(a.last));
  if (!dirCache) {
    out.innerHTML = (mine.length ? sectionsHtml(mine, t, true) : '') + '<div class="skeleton" style="height:60px;margin-top:8px"></div>';
    dirCache = await setDirectory('pokemon').catch(() => []);
    if (!out.isConnected) return;
  }
  const others = [...dirCache].reverse().filter(d => !groups.has(d.id))
    .map(d => ({ id: d.id, name: d.name, items: [], dir: d }))
    .filter(g => !t || g.name.toLowerCase().includes(t));
  for (const g of mine) g.dir = dirCache.find(d => d.id === g.id);
  const shownMine = t ? mine.filter(g => g.name.toLowerCase().includes(t) || g.items.some(i => i.name.toLowerCase().includes(t))) : mine;
  out.innerHTML = (shownMine.length ? `<h2 class="sets-h">Your sets</h2>${sectionsHtml(shownMine, t, true)}` : '')
    + (others.length ? `<h2 class="sets-h">All sets <small>${others.length}</small></h2>${sectionsHtml(others, t, false)}` : '');
  const all = new Map([...shownMine, ...others].map(g => [g.id, g]));
  const fill = async sec => {
    const g = all.get(sec.dataset.id);
    if (!g || sec.classList.contains('closed')) return;
    if (!cachedSetLite('pokemon', g.id)) {
      sec.classList.add('loading');
      await loadSetLite('pokemon', g.id).catch(() => null);
      sec.classList.remove('loading');
    }
    if (sec.isConnected) sec.innerHTML = setSection(g, t);
  };
  // Open sets fill in their card lists as they scroll into view.
  setIo = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { setIo.unobserve(e.target); fill(e.target); } }), { rootMargin: '600px 0px' });
  out.querySelectorAll('.setsec:not(.closed)').forEach(s => setIo.observe(s));
  out.onclick = e => {
    const tileEl = e.target.closest('.btile');
    if (tileEl) {
      e.preventDefault();
      const tiles = [...tileEl.parentElement.querySelectorAll('.btile')];
      return previewCard(tiles.map(t => ({ ...t.dataset })), tiles.indexOf(tileEl));
    }
    const h = e.target.closest('.setsec-h'); if (!h) return;
    const sec = h.closest('.setsec');
    sec.classList.toggle('closed');
    const open = !sec.classList.contains('closed');
    const o = { ...(state.settings.setOpen || {}) };
    o[sec.dataset.id] = open;
    state.settings.setOpen = o; save();
    h.setAttribute('aria-expanded', String(open));
    if (open) fill(sec);
  };
}
const isOpen = (id, owned) => { const o = state.settings.setOpen?.[id]; return o == null ? owned : o; };
const sectionsHtml = (gs, t, owned) => gs.map(g => `<section class="setsec${isOpen(g.id, owned) ? '' : ' closed'}" data-id="${esc(g.id)}">${setSection(g, t)}</section>`).join('');

// Tap a card in the binder: a full-color preview. Swipe left/right (or use the arrows/keys)
// to move through the rest of that set, in binder order.
function previewCard(list, start) {
  let i = start;
  const m = modal(`<h3><span id="pv-name"></span> <button class="btn sm" data-close>Close</button></h3>
    <div class="pv-swipe">
      <button class="pv-nav prev" aria-label="Previous card"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
      <div class="pv-art" id="pv-art"></div>
      <button class="pv-nav next" aria-label="Next card"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
    </div>
    <p class="pv-meta" id="pv-meta"></p>
    <p class="pv-own" id="pv-own"></p>
    <div class="row" style="gap:8px;justify-content:center;flex-wrap:wrap">
      <button class="btn primary" id="pv-add">+ Add to collection</button>
      <button class="btn" id="pv-want">♡ Want</button>
      <a class="btn" id="pv-open" data-close>Card details ›</a>
    </div>`);
  const el = m.el;
  el.classList.add('pv-sheet');
  const art = el.querySelector('#pv-art');
  const big = img => (img || '').replace('/low.webp', '/high.webp');
  const paint = () => {
    const { key, name, num, img, set } = list[i];
    const mine = items().filter(x => x.key === key);
    const qty = mine.reduce((s, x) => s + (x.qty || 1), 0);
    const value = mine.reduce((s, x) => s + (itemTotal(x) || 0), 0);
    el.querySelector('#pv-name').textContent = name;
    art.innerHTML = img ? `<img src="${esc(big(img))}" alt="${esc(name)}" draggable="false">` : `<span class="ph">${esc(name)}</span>`;
    el.querySelector('#pv-meta').textContent = `${set || ''} · #${num}${list.length > 1 ? ` · ${i + 1} of ${list.length}` : ''}`;
    const own = el.querySelector('#pv-own');
    own.className = 'pv-own' + (qty ? ' have' : ' need');
    own.innerHTML = qty ? `<span class="pv-dot"></span>You have <b>${qty}</b> · worth <b class="mono">${money(value)}</b>` : '<span class="pv-dot"></span>Still need this one';
    el.querySelector('#pv-open').href = `#/card/${encodeURIComponent(key)}`;
    el.querySelector('.prev').disabled = i === 0;
    el.querySelector('.next').disabled = i === list.length - 1;
    el.querySelectorAll('#pv-add,#pv-want').forEach(b => { b.disabled = false; });
    // Warm the neighbors so the next swipe is instant.
    [list[i - 1], list[i + 1]].forEach(n => { if (n?.img) new Image().src = big(n.img); });
  };
  const go = dir => {
    const n = i + dir;
    if (n < 0 || n >= list.length) {
      if (!reduced()) art.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * 14}px)` }, { transform: 'translateX(0)' }], { duration: 220, easing: 'ease-out' });
      return;
    }
    i = n;
    if (reduced()) return paint();
    art.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${-dir * 60}%) rotate(${-dir * 6}deg)`, opacity: 0 }], { duration: 140, easing: 'ease-in' })
      .finished.then(() => {
        paint();
        art.animate([{ transform: `translateX(${dir * 60}%) rotate(${dir * 6}deg)`, opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
      });
  };
  el.querySelector('.prev').onclick = () => go(-1);
  el.querySelector('.next').onclick = () => go(1);
  const onKey = e => {
    if (!el.isConnected) return document.removeEventListener('keydown', onKey);
    if (document.getElementById('modal-root').lastElementChild !== el.parentElement) return;
    if (e.key === 'ArrowLeft') go(-1);
    if (e.key === 'ArrowRight') go(1);
  };
  document.addEventListener('keydown', onKey);
  // Horizontal swipe on the card: it follows your finger, then flicks to the next one.
  let x0 = null, dx = 0;
  art.addEventListener('pointerdown', e => { x0 = e.clientX; dx = 0; art.setPointerCapture?.(e.pointerId); });
  art.addEventListener('pointermove', e => {
    if (x0 == null) return;
    dx = e.clientX - x0;
    if (Math.abs(dx) > 4) art.style.transform = `translateX(${dx}px) rotate(${dx / 30}deg)`;
  });
  const end = () => {
    if (x0 == null) return;
    x0 = null; art.style.transform = '';
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  };
  art.addEventListener('pointerup', end);
  art.addEventListener('pointercancel', end);
  paint();
  const full = async () => { const k = list[i].key; return cachedCard(k) || (await pokemonByIds([k.replace(/^pokemon:/, '')]).catch(() => []))[0]; };
  el.querySelector('#pv-add').onclick = async e => { e.currentTarget.disabled = true; const c = await full(); if (!c) { e.currentTarget.disabled = false; return toast("Couldn't load this card. Try again."); } m.close(); openAddSheet(c); };
  el.querySelector('#pv-want').onclick = async e => { e.currentTarget.disabled = true; const c = await full(); if (!c) { e.currentTarget.disabled = false; return toast("Couldn't load this card. Try again."); } m.close(); openWantSheet(c); };
}

function setSection(g, t) {
  const lite = cachedSetLite('pokemon', g.id);
  const byKey = new Map();
  for (const i of g.items) { if (!byKey.has(i.key)) byKey.set(i.key, []); byKey.get(i.key).push(i); }
  const value = g.items.reduce((s, i) => s + (itemTotal(i) || 0), 0);
  const cards = lite ? lite.cards : [...byKey.keys()].map(k => ({ key: k, ...byKey.get(k)[0] }));
  const total = lite ? (lite.set.official || lite.cards.length) : (g.dir?.official || null);
  const have = lite ? lite.cards.filter(c => byKey.has(c.key)).length : byKey.size;
  const pct = total ? Math.min(1, have / total) : 0;
  const setName = lite?.set.name || g.dir?.name || g.name;
  const shownCards = t ? cards.filter(c => (c.name || '').toLowerCase().includes(t) || String(c.number) === t) : cards;
  const sym = lite?.set.symbol || g.dir?.symbol;
  return `<button class="setsec-h" aria-expanded="${isOpen(g.id, g.items.length > 0)}">
      <span class="setsec-sym">${sym ? `<img src="${esc(sym)}" alt="" loading="lazy">` : `<b>${esc(String(g.id).toUpperCase().slice(0, 4))}</b>`}</span>
      <span class="grow"><span class="t">${esc(lite?.set.name || g.dir?.name || g.name)}</span>
        <span class="s"><b class="mono">${have}${total ? ` / ${total}` : ''}</b>${total ? ` · ${Math.round(pct * 100)}%` : ''}${value ? ` · <span class="mono">${money(value)}</span>` : ''}</span>
        ${total ? `<span class="bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></span>` : ''}</span>
      <span class="chev" aria-hidden="true"></span>
    </button>
    <div class="setsec-body">${shownCards.map(c => binderTile({ ...c, set: c.set || setName }, byKey.get(c.key))).join('') || '<p class="small muted">No matches in this set.</p>'}
      ${lite ? `<a class="setsec-more" href="#/set/pokemon/${encodeURIComponent(g.id)}">Set details, cost to finish and wishlist ›</a>` : '<p class="small muted setsec-wait">Loading this set…</p>'}</div>`;
}

function binderTile(c, mine) {
  const qty = mine ? mine.reduce((s, i) => s + (i.qty || 1), 0) : 0;
  const val = mine ? mine.reduce((s, i) => s + (itemTotal(i) || 0), 0) : 0;
  return `<a class="btile${mine ? '' : ' missing'}" href="#/card/${encodeURIComponent(c.key)}" data-key="${esc(c.key)}" data-name="${esc(c.name)}" data-num="${esc(c.number)}" data-img="${esc(c.image || '')}" data-set="${esc(c.set || '')}" title="${esc(c.name)} · #${esc(c.number)}${mine ? '' : ' · missing'}">
    ${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="${esc(c.name)}">` : `<span class="ph">${esc(c.name)}</span>`}
    <span class="num">${esc(c.number)}</span>
    ${mine ? `<span class="qty">${qty > 1 ? `×${qty}` : '✓'}</span>` : '<span class="need">Need</span>'}
    ${mine && val && showPrices() ? `<span class="val">${money(val, { cents: val < 100 })}</span>` : ''}
  </a>`;
}
