// Collection browser: filter by game/binder/text, sort, grid or list, totals, add & export.
import { deckBox } from '../boxview.js';
import { esc, money, searchIcon, debounce } from '../ui.js';
import { items, unitValue, itemTotal, state, save, card, card as cachedCard } from '../store.js';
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

let root, q = '', binder = '';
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
  // Pokémon binder shows every set even before you own anything, so you can browse them.
  if (view() === 'sets') return drawSets(out, list);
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
    ${mine && val ? `<span class="val">${money(val, { cents: val < 100 })}</span>` : ''}
  </a>`;
}
