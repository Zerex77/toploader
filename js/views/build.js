// Deck builder (#/build/<deckId>): an Arena-style screen. Your collection (or every card) as a big
// card grid with color, cost, type and role filters; tap a card to add it. The deck sits in a tray at
// the bottom with its count and curve, and opens into the full list, the maybeboard and a deck check.
// The Coach tab suggests cards to add, cut and swap from what other players run with your commander.
// Every change saves right away, with Undo and Redo.
import { esc, money, toast, modal, debounce, searchIcon, confirmBox } from '../ui.js';
import { getRecord, state, save as saveState, cacheCard, on } from '../store.js';
import { norm, isBasic, ownedIndex, deckUsage, mtgInfo, buildPlan } from '../decklist.js';
import { addToDeck, infoFor, printFromItem, ownedCards, fillOwnedDetails, saveDeckRecord, commanders, setCommander, deckColors, colorWeights, splitLands, setBasic, basicImage } from '../deckops.js';
import { browseMtg, searchForDeck } from '../api/mtg.js';
import { searchPokemon } from '../api/pokemon.js';
import { analyzeMtg, analyzePokemon } from '../power.js';
import { manaHtml } from '../mana.js';
import { canCoach, loadCoach, coach, typeGroup } from '../coach.js';
import { diffDecks, showDeckDiff } from './deckdiff.js';
import { showcase, scStat, scBtn, ICONS } from '../showcase.js';
import { reduced, bump } from '../motion.js';

const COLORS = ['W', 'U', 'B', 'R', 'G'];
const MTG_TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land'];
const POKE_TYPES = ['Pokémon', 'Trainer', 'Energy'];
const ROLES = [['ramp', 'Ramp', 'ramp'], ['draw', 'Card draw', 'draw'], ['removal', 'Removal', 'removal'], ['wipe', 'Board wipes', 'board-wipe'], ['counter', 'Counterspells', 'counterspell'], ['tutor', 'Tutors', 'tutor']];
const RARITY = [['common', 'C'], ['uncommon', 'U'], ['rare', 'R'], ['mythic', 'M']];
const PLURAL = { Creature: 'Creatures', Planeswalker: 'Planeswalkers', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Battle: 'Battles', Land: 'Lands', Other: 'Other' };

// Undo/redo survive leaving the builder (for this app session), per deck.
const stacks = new Map();

let root, id, tray, f, grid = [], allPage = 1, allMore = false, allQuery = '', loadingAll = false;
let coachData = null, coachErr = null, celebrated = false, unsub = null, filled = false, owned = [];

const S = () => (state.settings.bld ||= { size: 3, prices: state.settings.prices === true, tap: 'add', haptics: true, sound: true, hideIn: false });
const setS = (k, v) => { S()[k] = v; saveState(); };
const deck = () => getRecord(id)?.data;
// Undo history is kept on the phone too, so it survives closing the app.
const UKEY = () => 'toploader:undo:' + id;
const stack = () => {
  if (!stacks.has(id)) {
    let st = { undo: [], redo: [] };
    try { const v = JSON.parse(localStorage.getItem(UKEY()) || 'null'); if (v?.undo) st = v; } catch { /* none */ }
    stacks.set(id, st);
  }
  return stacks.get(id);
};
const keepStack = () => { try { const st = stack(); localStorage.setItem(UKEY(), JSON.stringify({ undo: st.undo.slice(-40), redo: st.redo.slice(-40) })); } catch { /* storage full: undo still works this session */ } };
// A snapshot is the card list and commander; card details (prices, images) are only ever added, so they stay.
const snap = d => JSON.parse(JSON.stringify({ cards: d.cards, commander: d.commander || '', image: d.image || null, format: d.format }));
const isCmdDeck = d => d.game === 'mtg' && (d.format === 'commander' || commanders(d).length > 0);
const size = d => (isCmdDeck(d) ? 100 : 60);
const mainCards = d => d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side');
const total = d => mainCards(d).reduce((t, c) => t + c.qty, 0);
const inDeckN = (d, name) => mainCards(d).filter(c => norm(c.name) === norm(name)).reduce((t, c) => t + c.qty, 0);
const landTarget = d => state.settings[isCmdDeck(d) ? 'landTarget' : 'landTarget60'] || (isCmdDeck(d) ? 37 : 24);
const identity = d => {
  if (d.game !== 'mtg' || !commanders(d).length) return null;
  return [...new Set(commanders(d).flatMap(c => d.priced?.[norm(c.name)]?.ci || []))];
};

/* ---------- feedback: haptics, sound, flying cards, confetti ---------- */

function haptic(kind = 'light') {
  if (!S().haptics) return;
  const H = window.Capacitor?.Plugins?.Haptics;
  if (H) H.impact({ style: kind === 'heavy' ? 'HEAVY' : kind === 'medium' ? 'MEDIUM' : 'LIGHT' }).catch(() => {});
  else navigator.vibrate?.(kind === 'heavy' ? 30 : 8);
}
let actx = null;
function blip(up = true) {
  if (!S().sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
    const n = total(deck());
    o.type = 'triangle';
    o.frequency.setValueAtTime(up ? 520 + Math.min(n, 100) * 3 : 300, t);
    o.frequency.exponentialRampToValueAtTime(up ? 880 + Math.min(n, 100) * 3 : 200, t + 0.08);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.15);
  } catch { /* no audio */ }
}
function flyToTray(img) {
  const target = tray?.querySelector('.bt-count');
  if (!target) return;
  bump(target);
  if (!img || reduced()) return;
  const a = img.getBoundingClientRect(), b = target.getBoundingClientRect();
  if (!a.width) return;
  const fly = img.cloneNode();
  fly.className = 'fly';
  Object.assign(fly.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' });
  document.body.appendChild(fly);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2), dy = b.top + b.height / 2 - (a.top + a.height / 2);
  fly.animate([
    { transform: 'translate(0,0) scale(1) rotate(0)', opacity: 1 },
    { transform: `translate(${dx * 0.4}px, ${dy * 0.3 - 40}px) scale(.6) rotate(-6deg)`, opacity: 1, offset: 0.4 },
    { transform: `translate(${dx}px, ${dy}px) scale(.12) rotate(6deg)`, opacity: 0.3 },
  ], { duration: 520, easing: 'cubic-bezier(.5,0,.3,1)' }).onfinish = () => fly.remove();
}
function confetti() {
  if (reduced()) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const cols = ['var(--gold)', 'var(--accent-text)', 'var(--m-w)', 'var(--m-u)', 'var(--m-b)', 'var(--m-r)', 'var(--m-g)'];
  for (let i = 0; i < 70; i++) {
    const s = document.createElement('i');
    s.style.cssText = `left:${Math.random() * 100}%;background:${cols[i % cols.length]};animation-delay:${Math.random() * 0.35}s;--dx:${(Math.random() - 0.5) * 160}px;--r:${Math.random() * 720 - 360}deg`;
    box.appendChild(s);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 2600);
}

/* ---------- saving: every change, with undo ---------- */

function commit(next, { quiet = false } = {}) {
  const cur = deck();
  const st = stack();
  st.undo.push(snap(cur));
  if (st.undo.length > 100) st.undo.shift();
  st.redo = [];
  saveDeckRecord(id, next);
  keepStack();
  markBuilding();
  afterChange(quiet);
}
function afterChange(quiet) {
  savedPing();
  drawTray();
  refreshTiles();
  if (f.src === 'coach') drawCoach();
  if (panelOpen) drawPanel();
  const d = deck();
  if (!quiet && total(d) === size(d) && !celebrated) {
    const a = d.game === 'mtg' ? analyzeMtg(d, null) : null;
    if (!a || a.checks.every(c => c.ok || /banned/i.test(c.label))) {
      celebrated = true;
      haptic('heavy'); confetti();
      toast(`${size(d)} cards. ${d.name || 'Your deck'} is complete!`);
    }
  }
  if (total(d) < size(d)) celebrated = false;
}
function undo() {
  return serial(() => {
    const st = stack(); if (!st.undo.length) return;
    st.redo.push(snap(deck()));
    saveDeckRecord(id, { ...deck(), ...st.undo.pop() });
    keepStack(); haptic(); blip(false); afterChange(true);
  });
}
function redo() {
  return serial(() => {
    const st = stack(); if (!st.redo.length) return;
    st.undo.push(snap(deck()));
    saveDeckRecord(id, { ...deck(), ...st.redo.pop() });
    keepStack(); haptic(); blip(); afterChange(true);
  });
}
// Home's "Keep building" card: the deck you last worked on in the builder.
function markBuilding() { try { localStorage.setItem('toploader:lastBuild', JSON.stringify({ id, t: Date.now() })); } catch { /* private mode */ } }
let pingT;
function savedPing() {
  const el = root?.querySelector('#bd-saved'); if (!el) return;
  el.textContent = 'Saved'; el.classList.add('on');
  clearTimeout(pingT); pingT = setTimeout(() => el.classList.remove('on'), 1400);
  const st = stack();
  root.querySelector('#bd-undo').disabled = !st.undo.length;
  root.querySelector('#bd-redo').disabled = !st.redo.length;
}

/* ---------- deck edits ---------- */

// Every edit runs one at a time, in tap order, on the deck as it is right then: fast taps can't
// overwrite each other.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}
function commitSafe(next, opts) {
  try { commit(next, opts); return true; } catch (e) {
    console.error(e);
    toast('Couldn’t save that change. Your deck is safe; try again.');
    return false;
  }
}

function addCard(entry, { board = 'main', img = null } = {}) {
  return serial(async () => {
    if (!deck()) return;
    const print = entry.item && deck().game === 'mtg' ? printFromItem(entry.item) : null;
    const info = entry.info || infoFor(deck().game, entry.card);
    let r = await addToDeck(deck(), entry.name, { board, info, print });
    // The lookup may have taken a moment: apply the add to the deck as it is now.
    if (!r.error) r = await addToDeck(deck(), entry.name, { board, info: r.deck.priced?.[norm(entry.name)] || info, print });
    if (r.error) {
      haptic('medium');
      const t = root?.querySelector(`.bd-tile[data-n="${CSS.escape(entry.name)}"]`);
      t?.animate?.([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 240 });
      toast(r.error);
      return;
    }
    if (!commitSafe({ ...deck(), cards: r.deck.cards, priced: r.deck.priced })) return;
    haptic(); blip();
    if (board === 'main') flyToTray(img);
    else toast(`${entry.name} is on the maybeboard`);
  });
}
function removeOne(name, board = 'main') { return serial(() => removeOneNow(name, board)); }
function removeOneNow(name, board) {
  const cur = deck();
  const cards = cur.cards.map(c => ({ ...c }));
  const i = cards.findIndex(c => norm(c.name) === norm(name) && (board === 'any' ? c.board !== 'maybe' && c.board !== 'side' : (c.board || 'main') === board));
  if (i < 0) return;
  if (cards[i].qty > 1) cards[i].qty -= 1; else cards.splice(i, 1);
  const wasCmd = board === 'commander';
  commitSafe({ ...cur, cards, ...(wasCmd ? { commander: cards.find(c => c.board === 'commander')?.name || '' } : {}) });
  haptic(); blip(false);
}
function toMaybe(name) { return serial(() => toMaybeNow(name)); }
function toMaybeNow(name) {
  const cur = deck();
  let cards = cur.cards.map(c => ({ ...c }));
  const i = cards.findIndex(c => c.board === 'main' && norm(c.name) === norm(name));
  if (i < 0) return;
  const line = cards[i];
  if (line.qty > 1) line.qty -= 1; else cards.splice(i, 1);
  if (!cards.some(c => c.board === 'maybe' && norm(c.name) === norm(name))) cards.push({ ...line, qty: 1, board: 'maybe' });
  commitSafe({ ...cur, cards });
  toast(`Moved ${name} to the maybeboard`);
}
function maybeToDeck(name) {
  const cur = deck();
  const m = cur.cards.find(c => c.board === 'maybe' && norm(c.name) === norm(name));
  if (!m) return;
  addCard({ name: m.name, info: cur.priced?.[norm(name)] || null, item: null });
}

/* ---------- the grid's cards: your collection, every card, or the coach's picks ---------- */

function ownedEntries() {
  const d = deck();
  return owned.map(e => {
    const c = e.card;
    const info = d.game === 'mtg' && c?.variants ? mtgInfo(c) : infoFor(d.game, c);
    return { name: e.name, img: e.best.image || c?.image, imgL: c?.imageLarge || c?.image, card: c, item: e.best, own: e.qty, info,
      type: c?.type || c?.supertype || c?.category || '', ci: c?.colors || null, cmc: c?.cmcValue ?? c?.cmc ?? null, rarity: c?.rarity || e.best.rarity || '',
      price: e.value || info?.price || null, roles: info?.roles || [], mc: c?.manaCost || '', oracle: c?.oracle || '' };
  });
}
function fromCard(c, ownIdx) {
  const d = deck();
  const info = d.game === 'mtg' ? mtgInfo(c) : infoFor(d.game, c);
  return { name: c.name, img: c.image, imgL: c.imageLarge || c.image, card: c, item: null, own: ownIdx.get(norm(c.name)) || 0, info,
    type: c.type || c.supertype || c.category || '', ci: c.colors || null, cmc: c.cmcValue ?? c.cmc ?? null, rarity: c.rarity || '',
    price: info?.price ?? null, roles: info?.roles || [], mc: c.manaCost || '', oracle: c.oracle || '' };
}
const pokeType = e => { const t = String(e.card?.category || e.type || ''); return /^pok/i.test(t) ? 'Pokémon' : /^trainer/i.test(t) ? 'Trainer' : /^energy/i.test(t) ? 'Energy' : ''; };

function passes(e, d) {
  const ident = identity(d);
  if (d.game === 'mtg') {
    if (f.fits && ident && e.ci && !e.ci.every(c => ident.includes(c))) return false;
    if (f.colors.size) {
      const ci = e.ci || [];
      const ok = [...f.colors].some(c => c === 'M' ? ci.length > 1 : c === 'C' ? ci.length === 0 : ci.includes(c));
      if (!ok) return false;
    }
    if (f.mv != null && (e.cmc == null || (f.mv === 7 ? e.cmc < 7 : Math.floor(e.cmc) !== f.mv) || typeGroup(e.type) === 'Land')) return false;
    if (f.type && !(e.type || '').includes(f.type)) return false;
    if (f.role && !e.roles.includes(f.role)) return false;
    if (f.rarity && e.rarity !== f.rarity) return false;
  } else if (f.type && pokeType(e) !== f.type) return false;
  if (f.q) {
    const w = f.q.toLowerCase();
    if (!(e.name.toLowerCase().includes(w) || (e.type || '').toLowerCase().includes(w) || (e.oracle || '').toLowerCase().includes(w))) return false;
  }
  if (f.hideIn && inDeckN(d, e.name) && !isBasic(e.name)) return false;
  if (commanders(d).some(c => norm(c.name) === norm(e.name))) return false;
  return true;
}
const SORTS = [['cost', 'Cost'], ['name', 'Name'], ['price', 'Price'], ['own', 'Copies'], ['pop', 'Popular']];
function sortList(list) {
  const by = f.sort;
  if (by === 'pop') return list;
  const land = e => typeGroup(e.type) === 'Land';
  return [...list].sort((a, b) => by === 'name' ? a.name.localeCompare(b.name)
    : by === 'price' ? (b.price ?? -1) - (a.price ?? -1)
    : by === 'own' ? b.own - a.own || a.name.localeCompare(b.name)
    : (land(a) - land(b)) || (a.cmc ?? 99) - (b.cmc ?? 99) || a.name.localeCompare(b.name));
}

// Scryfall query for "All cards" from the filters.
function scryQuery(d) {
  const ident = identity(d);
  const parts = [f.q.trim()];
  if (ident && f.fits) parts.push(`id<=${ident.length ? ident.join('').toLowerCase() : 'c'}`);
  if (isCmdDeck(d)) parts.push('legal:commander');
  if (f.colors.size) parts.push('(' + [...f.colors].map(c => c === 'M' ? 'id>=2' : c === 'C' ? 'id=c' : `id>=${c.toLowerCase()}`).join(' or ') + ')');
  if (f.mv != null) parts.push(f.mv === 7 ? 'mv>=7' : `mv=${f.mv}`, '-t:land');
  if (f.type) parts.push(`t:${f.type.toLowerCase()}`);
  if (f.role) parts.push(`otag:${ROLES.find(r => r[0] === f.role)[2]}`);
  if (f.rarity) parts.push(`r:${f.rarity}`);
  return parts.filter(Boolean).join(' ');
}

async function loadAll(more = false) {
  const d = deck();
  const out = root.querySelector('#bd-grid');
  if (d.game !== 'mtg') {
    if (f.q.trim().length < 2) { grid = []; out.innerHTML = emptyMsg('Type a Pokémon or card name to search every card.'); return; }
    out.innerHTML = skeleton();
    const q = f.q;
    const res = await searchPokemon(q, { limit: 60 }).catch(() => []);
    if (q !== f.q || f.src !== 'all') return;
    const idx = ownedIndex(d.game);
    grid = res.map(c => fromCard(c, idx)).filter(e => passes(e, d));
    return drawGrid();
  }
  const q = scryQuery(d);
  if (!more) { allPage = 1; allQuery = q; out.innerHTML = skeleton(); }
  if (loadingAll) return;
  loadingAll = true;
  try {
    const res = await browseMtg(q, allPage).catch(() => ({ cards: [], more: false }));
    if (q !== scryQuery(deck()) || f.src !== 'all') return;
    const idx = ownedIndex(d.game);
    const add = res.cards.map(c => fromCard(c, idx));
    grid = more ? [...grid, ...add] : add;
    allMore = res.more;
    if (f.ownedOnly) grid = grid.filter(e => e.own);
    drawGrid();
  } finally { loadingAll = false; }
}

const skeleton = () => `<div class="bd-cards s${S().size}">${Array.from({ length: 9 }, () => '<div class="bd-tile skel"></div>').join('')}</div>`;
const emptyMsg = t => `<div class="bd-empty">${t}</div>`;

function tileHtml(e, d, extra = '') {
  const n = inDeckN(d, e.name);
  const maybe = d.cards.some(c => c.board === 'maybe' && norm(c.name) === norm(e.name));
  return `<button type="button" class="bd-tile${e.own ? '' : ' unowned'}${n ? ' in' : ''}" data-n="${esc(e.name)}" aria-label="${esc(e.name)}${e.own ? `, you own ${e.own}` : ', not owned'}${n ? `, ${n} in deck` : ''}">
    ${e.img ? `<img src="${esc(e.img)}" alt="" loading="lazy" draggable="false">` : `<span class="bd-ph">${esc(e.name)}</span>`}
    ${e.own ? `<span class="bd-own">×${e.own}</span>` : '<span class="bd-own none">Need</span>'}
    ${n ? `<span class="bd-in">${n > 1 ? n : '✓'}</span>` : maybe ? '<span class="bd-in maybe">?</span>' : ''}
    ${S().prices && e.price != null ? `<span class="bd-price">${money(e.price)}</span>` : ''}${extra}</button>`;
}

function drawGrid() {
  const d = deck();
  const out = root.querySelector('#bd-grid');
  let list = f.src === 'mine' ? sortList(ownedEntries().filter(e => passes(e, d))) : sortList(grid);
  if (f.src === 'all' && f.hideIn) list = list.filter(e => !inDeckN(d, e.name) || isBasic(e.name));
  shown = list;
  const count = root.querySelector('#bd-count');
  if (count) count.textContent = f.src === 'mine' ? `${list.length} of your cards` : `${list.length}${allMore ? '+' : ''} cards`;
  if (!list.length) {
    out.innerHTML = emptyMsg(f.src === 'mine'
      ? (owned.length ? `None of your cards match these filters.${activeFilters() ? ' <button class="btn sm" id="bd-clear">Clear filters</button>' : ''}<br><button class="btn sm" data-src="all" style="margin-top:8px">Search every card</button>` : `No ${d.game === 'mtg' ? 'Magic' : 'Pokémon'} cards in your collection yet. Scan or add some, or browse every card.<br><button class="btn sm" data-src="all" style="margin-top:8px">Browse every card</button>`)
      : `No cards match.${activeFilters() ? ' <button class="btn sm" id="bd-clear">Clear filters</button>' : ''}`);
    return;
  }
  // Keep the number of big card pictures on screen sane (old phones run out of memory).
  const limit = Math.max(90, mineShown);
  out.innerHTML = `<div class="bd-cards s${S().size}">${list.slice(0, limit).map(e => tileHtml(e, d)).join('')}</div>
    ${list.length > limit ? `<button class="btn block" id="bd-more">Show more (${list.length - limit})</button>` : ''}
    ${f.src === 'all' && allMore && list.length <= limit ? '<button class="btn block" id="bd-more-all">Load more cards</button>' : ''}`;
}
let shown = [], mineShown = 90;

// Update the badges on the tiles in place after a deck change (no re-render, no scroll jump).
function refreshTiles() {
  const d = deck();
  root.querySelectorAll('.bd-tile[data-n]').forEach(t => {
    const name = t.dataset.n;
    const n = inDeckN(d, name);
    const maybe = d.cards.some(c => c.board === 'maybe' && norm(c.name) === norm(name));
    t.classList.toggle('in', n > 0);
    let b = t.querySelector('.bd-in');
    if (!n && !maybe) { b?.remove(); return; }
    if (!b) { b = document.createElement('span'); b.className = 'bd-in'; t.appendChild(b); }
    b.classList.toggle('maybe', !n);
    b.textContent = n ? (n > 1 ? n : '✓') : '?';
  });
  if (f.hideIn && f.src !== 'coach') {
    root.querySelectorAll('.bd-tile.in').forEach(t => { if (!isBasic(t.dataset.n)) t.animate?.([{ opacity: 1 }, { opacity: 0, transform: 'scale(.8)' }], { duration: 200 }).finished.then(() => t.remove()).catch(() => t.remove()); });
  }
}

/* ---------- filters ---------- */

const activeFilters = () => f.colors.size + (f.mv != null) + !!f.type + !!f.role + !!f.rarity + !!f.q;
function drawFilters() {
  const d = deck();
  const box = root.querySelector('#bd-chips');
  if (f.src === 'coach') { root.querySelector('#bd-filters').hidden = true; return; }
  root.querySelector('#bd-filters').hidden = false;
  const ident = identity(d);
  const chip = (attr, val, label, on, aria = '') => `<button type="button" ${attr}="${esc(val)}" class="${on ? 'on' : ''}" aria-pressed="${on}" ${aria ? `aria-label="${esc(aria)}"` : ''}>${label}</button>`;
  const cols = d.game === 'mtg' ? COLORS.filter(c => !ident || !f.fits || ident.includes(c)) : [];
  box.innerHTML = d.game === 'mtg'
    ? [
      ...cols.map(c => chip('data-c', c, `<i class="ms ms-${c.toLowerCase()}"></i>`, f.colors.has(c), { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' }[c])),
      chip('data-c', 'M', '<i class="ms bd-multi"></i>', f.colors.has('M'), 'Multicolor'),
      chip('data-c', 'C', '<i class="ms ms-c">◇</i>', f.colors.has('C'), 'Colorless'),
      '<span class="b-sep" aria-hidden="true"></span>',
      ...[0, 1, 2, 3, 4, 5, 6, 7].map(v => chip('data-mv', v, v === 7 ? '7+' : String(v), f.mv === v, `Mana value ${v === 7 ? '7 or more' : v}`)),
      '<span class="b-sep" aria-hidden="true"></span>',
      ...MTG_TYPES.map(t => chip('data-t', t, PLURAL[t], f.type === t)),
      '<span class="b-sep" aria-hidden="true"></span>',
      ...ROLES.map(([k, l]) => chip('data-r', k, l, f.role === k)),
      '<span class="b-sep" aria-hidden="true"></span>',
      ...RARITY.map(([k, l]) => chip('data-ra', k, `<b class="rar rar-${k}">${l}</b>`, f.rarity === k, k[0].toUpperCase() + k.slice(1))),
    ].join('')
    : POKE_TYPES.map(t => chip('data-t', t, t, f.type === t)).join('');
  root.querySelector('#bd-sort').innerHTML = SORTS.filter(([k]) => k !== 'pop' || f.src === 'all').map(([k, l]) => `<option value="${k}" ${f.sort === k ? 'selected' : ''}>${l}</option>`).join('');
  const toggles = root.querySelector('#bd-toggles');
  toggles.innerHTML = [
    ident ? chip('data-tg', 'fits', 'Commander colors', f.fits) : '',
    chip('data-tg', 'hideIn', 'Hide cards in deck', f.hideIn),
    f.src === 'all' ? chip('data-tg', 'ownedOnly', 'Only cards I own', f.ownedOnly) : '',
    activeFilters() ? '<button type="button" id="bd-clear" class="bd-clear">Clear ×</button>' : '',
  ].join('');
}
function refilter() {
  mineShown = 90;
  saveFilters();
  drawFilters();
  if (f.src === 'all') loadAll(); else if (f.src === 'mine') { mineShown = 90; drawGrid(); }
}
function saveFilters() {
  const all = (state.settings.bldF ||= {});
  all[id] = { src: f.src, sort: f.sort, fits: f.fits, hideIn: f.hideIn, ownedOnly: f.ownedOnly };
  saveState();
}

/* ---------- coach ---------- */

async function drawCoach() {
  const d = deck();
  const out = root.querySelector('#bd-grid');
  if (!canCoach(d)) {
    out.innerHTML = emptyMsg(d.game === 'mtg'
      ? 'The coach suggests cards from what other players run with your commander. Set a commander first (tap a card in the deck list and choose Make commander).'
      : 'Suggestions are for Commander decks for now. Your collection and every card are a tap away above.');
    return;
  }
  if (!coachData && !coachErr) {
    out.innerHTML = `<div class="co-load"><div class="spin"></div>Studying ${esc(commanders(d)[0].name)} decks…</div>`;
    try { coachData = await loadCoach(d); } catch (e) { coachErr = e.message || 'Couldn’t load suggestions'; }
    if (f.src !== 'coach') return;
  }
  if (coachErr) { out.innerHTML = emptyMsg(`${esc(coachErr)}. <button class="btn sm" id="co-retry">Try again</button>`); return; }
  const idx = ownedIndex(d.game);
  const c = coach(d, coachData, idx);
  const n = total(d), want = size(d);
  const pct = c.match != null ? Math.round(c.match * 100) : null;
  const af = state.settings.coachAdds || 'all';
  const adds = c.adds.filter(a => af === 'all' || (af === 'own' ? a.own : a.price != null && a.price < 2));
  const addEntries = adds.slice(0, 60).map(a => ({ name: a.name, img: a.image, imgL: a.card?.imageLarge || a.image, card: a.card, item: null, own: a.own, info: a.info, type: a.card?.type || '', ci: a.card?.colors, cmc: a.cmc, price: a.price, roles: a.info?.roles || [], mc: a.card?.manaCost || '', oracle: a.card?.oracle || '', pct: a.pct, syn: a.syn }));
  shown = addEntries;
  out.innerHTML = `
    <div class="co-head">
      ${pct != null ? `<div class="co-ring" style="--p:${pct}%"><b>${pct}%</b></div>` : ''}
      <div><div class="co-t">${pct != null ? `Matches ${pct}% of the average ${esc(coachData.commander)} deck` : esc(coachData.commander)}</div>
        <div class="co-s">From thousands of ${esc(coachData.commander)} decks on EDHREC: what players run most, and what works best with your commander.</div></div>
    </div>
    <button class="btn block co-bracket" id="co-bracket"><span>Bracket planner</span><small>${d.targetBracket ? `Target ${d.targetBracket}` : 'Pick a bracket and get the changes to reach it'}</small></button>
    ${n < want ? `<button class="btn primary block co-auto" id="co-finish">Finish this deck: ${want - n} to go</button><p class="small muted co-note">Fills lands, ramp, card draw, removal and wipes first, with your cards before anything you'd buy. You pick, then review.</p>` : ''}
    ${c.swaps.length ? `<h4 class="co-h">Swaps <small>${c.swaps.length}</small></h4>
      <div class="co-swaps">${c.swaps.slice(0, 10).map((s, i) => `<div class="co-swap" data-i="${i}">
        <button type="button" class="co-card out" data-peek="${esc(s.out.name)}">${s.out.image ? `<img src="${esc(s.out.image)}" alt="" loading="lazy">` : `<span class="bd-ph">${esc(s.out.name)}</span>`}</button>
        <span class="co-arrow" aria-hidden="true">→</span>
        <button type="button" class="co-card" data-peek="${esc(s.in.name)}">${s.in.image ? `<img src="${esc(s.in.image)}" alt="" loading="lazy">` : `<span class="bd-ph">${esc(s.in.name)}</span>`}${s.in.own ? '<span class="bd-own">Owned</span>' : ''}</button>
        <div class="co-why"><div><b>${esc(s.out.name)}</b> → <b>${esc(s.in.name)}</b></div>
          <span>Out: ${esc(s.out.why.charAt(0).toLowerCase() + s.out.why.slice(1))}. In: played in ${Math.round(s.in.pct * 100)}%${s.in.syn > 0.1 ? ` · +${Math.round(s.in.syn * 100)}% synergy` : ''}${s.in.own ? ' · you own it' : s.in.price != null ? ` · ${money(s.in.price)}` : ''}</span>
          <button class="btn sm primary" data-swap="${i}">Swap</button></div></div>`).join('')}</div>` : ''}
    <h4 class="co-h">Add <small>${adds.length}</small></h4>
    <div class="pills pr-chips co-af">${[['all', 'All'], ['own', 'Cards I own'], ['cheap', 'Under $2']].map(([k, l]) => `<button type="button" data-af="${k}" class="${af === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${addEntries.length ? `<div class="bd-cards s${S().size}">${addEntries.map(e => tileHtml(e, d, `<span class="co-pct">${Math.round(e.pct * 100)}%</span>`)).join('')}</div>` : emptyMsg(af === 'own' ? 'None of the suggestions are in your collection.' : 'No suggestions left. Nice deck.')}
    ${c.cuts.length ? `<h4 class="co-h">Consider cutting <small>${c.cuts.length}</small></h4>
      <div class="list co-cuts">${c.cuts.slice(0, 15).map(x => `<div class="li"><button type="button" class="co-mini" data-peek="${esc(x.name)}">${x.image ? `<img class="thumb" src="${esc(x.image)}" alt="" loading="lazy">` : '<span class="thumb ph-thumb"></span>'}</button>
        <div class="grow"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.why)}</div></div>
        <button class="btn sm" data-cutmaybe="${esc(x.name)}">To maybe</button><button class="btn sm danger" data-cut="${esc(x.name)}">Cut</button></div>`).join('')}</div>` : ''}
    <p class="small muted co-note">Popularity isn’t everything: keep your pet cards. Every change can be undone.</p>`;
  out._coach = c;
}

function autoComplete() {
  const d = deck();
  const c = coach(d, coachData, ownedIndex(d.game));
  const want = size(d), n = total(d);
  const lands = mainCards(d).filter(x => isBasic(x.name) || typeGroup(d.priced?.[norm(x.name)]?.t) === 'Land').reduce((t, x) => t + x.qty, 0);
  const landsNeeded = Math.max(0, Math.min(want - n, landTarget(d) - lands));
  let spells = want - n - landsNeeded;
  const picks = [...c.adds.filter(a => a.own && a.group !== 'Land'), ...c.adds.filter(a => !a.own && a.group !== 'Land')];
  // Nonbasic lands players run count toward the land slots.
  let next = { ...d, cards: d.cards.map(x => ({ ...x })), priced: { ...(d.priced || {}) } };
  const put = a => {
    next.cards.push({ qty: 1, name: a.name, board: 'main' });
    if (a.info) next.priced[norm(a.name)] = a.info;
  };
  for (const a of picks) { if (spells <= 0) break; put(a); spells--; }
  let landSlots = landsNeeded;
  const open = Math.max(0, spells);
  const goodLands = c.adds.filter(a => a.group === 'Land' && a.pct >= 0.25).slice(0, Math.floor(landSlots / 3));
  for (const a of goodLands) { put(a); landSlots--; }
  const colors = deckColors(next).filter(x => x !== 'C');
  const split = splitLands(landSlots, colorWeights(next, colors.length ? colors : ['C']));
  for (const [k, q] of Object.entries(split)) {
    const name = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' }[k];
    next = setBasic(next, name, inDeckN(next, name) + q);
  }
  const diff = diffDecks(d.cards, next.cards);
  showDeckDiff(diff, { title: 'Auto-complete', note: `Fills ${want - n - open} slot${want - n - open === 1 ? '' : 's'}: your cards first, then the most played picks for ${esc(coachData.commander)}, then lands.${open ? ` ${open} slot${open === 1 ? ' stays' : 's stay'} open: not enough suggestions left.` : ''}`, applyLabel: 'Add these cards', onApply: () => serial(() => { if (commitSafe(next)) toast('Deck filled. Undo is at the top if you change your mind.'); }) });
}

/* ---------- card showcase (long press, or tap with Preview mode) ---------- */

// Where card `name` sits on screen right now (a grid tile or a row in the deck list).
function tileImg(name) {
  const q = CSS.escape(name);
  return root?.querySelector(`.bd-tile[data-n="${q}"] img, .bd-tile[data-n="${q}"]`) || tray?.querySelector(`.bt-row[data-n="${q}"] img`) || null;
}

function openPreview(name, list = shown, from = null) {
  const d0 = deck();
  if (!list?.length) list = [{ name, img: d0.priced?.[norm(name)]?.image, info: d0.priced?.[norm(name)] || null, own: ownedIndex(d0.game).get(norm(name)) || 0, type: d0.priced?.[norm(name)]?.t || '' }];
  const start = Math.max(0, list.findIndex(e => e.name === name));
  const render = e => {
    const d = deck();
    const n = inDeckN(d, e.name);
    const isCmdr = commanders(d).some(c => norm(c.name) === norm(e.name));
    const type = e.type || e.info?.t || '';
    const legendary = d.game === 'mtg' && /Legendary.*Creature|can be your commander/i.test(type + ' ' + (e.oracle || ''));
    const use = (deckUsage(d.game).get(norm(e.name)) || []).filter(x => x.id !== id);
    const r = coachData?.recs.find(x => norm(x.name) === norm(e.name));
    const maybe = d.cards.some(c => c.board === 'maybe' && norm(c.name) === norm(e.name));
    const multi = !isCmdDeck(d) || isBasic(e.name) || e.info?.any;
    const price = e.price ?? e.info?.price;
    const canAdd = !n || multi;
    return {
      name: e.name, img: e.img, imgL: e.imgL || e.img,
      html: `<div class="sc-head"><div class="grow"><h2 class="sc-name">${esc(e.name)}</h2><div class="sc-sub">${esc(type)}</div></div>
          ${d.game === 'mtg' ? `<span class="sc-mana">${manaHtml(e.mc || e.info?.mc, e.cmc ?? e.info?.cmc, typeGroup(type) === 'Land')}</span>` : ''}</div>
        <div class="sc-badges">${isCmdr ? '<span class="sc-badge gold">★ Commander</span>' : ''}${n ? `<span class="sc-badge tag">${n > 1 ? `${n} in this deck` : 'In this deck'}</span>` : ''}${maybe ? '<span class="sc-badge">On the maybeboard</span>' : ''}
          ${r ? `<span class="sc-badge gold">In ${Math.round(r.pct * 100)}% of ${esc(coachData.commander.split(',')[0])} decks</span>` : ''}</div>
        <div class="sc-stats">
          ${scStat('You own', e.own ? String(e.own) : '0', e.own ? 'in your collection' : 'not yet')}
          ${scStat('Price', price != null ? money(price) : '—', 'cheapest')}
          ${scStat('Other decks', String(use.length), use.length ? esc(use.map(x => x.name).join(', ')) : 'none')}
        </div>
        <div class="sc-cta">
          ${canAdd ? `<button type="button" class="btn primary" data-act="add">${n ? `Add another · ${n + 1}` : 'Add to deck'}</button>` : '<button type="button" class="btn" disabled>In the deck ✓</button>'}
          ${n && !isCmdr ? `<button type="button" class="btn" data-act="remove" aria-label="Remove one">${ICONS.minus}</button>` : ''}
        </div>
        <div class="sc-acts">
          ${maybe ? scBtn('frommaybe', 'Off maybe', ICONS.maybe, 'on') : scBtn('maybe', 'Maybeboard', ICONS.maybe)}
          ${legendary && !isCmdr ? scBtn('cmd', 'Commander', ICONS.crown) : ''}
          ${n ? scBtn('cut', 'Take out', ICONS.trash, 'danger') : ''}
        </div>
        ${e.oracle ? `<div class="sc-sec"><h4>Rules text</h4><div class="sc-rules">${esc(e.oracle).replace(/\n/g, '<br>')}</div></div>` : ''}
        ${use.length ? `<div class="sc-sec"><h4>Also in</h4><div class="sc-rules">${esc(use.map(x => x.name).join(' · '))}</div></div>` : ''}`,
    };
  };
  const api = showcase({
    items: list, index: start, from: from || tileImg(name), fromFor: i => tileImg(list[i].name), render,
    onClick: async (ev, sc) => {
      const b = ev.target.closest('[data-act]'); if (!b || b.disabled) return;
      const e = sc.item();
      const act = b.dataset.act;
      if (act === 'add') { b.disabled = true; await addCard(e); bump(b); }
      else if (act === 'remove') removeOne(e.name, 'any');
      else if (act === 'cut') { await serial(() => { const d = deck(); const cards = d.cards.filter(c => !(c.board !== 'maybe' && c.board !== 'side' && c.board !== 'commander' && norm(c.name) === norm(e.name))); commitSafe({ ...d, cards }); }); toast(`Took ${e.name} out`); }
      else if (act === 'maybe') await addCard(e, { board: 'maybe' });
      else if (act === 'frommaybe') await serial(() => { const d = deck(); commitSafe({ ...d, cards: d.cards.filter(c => !(c.board === 'maybe' && norm(c.name) === norm(e.name))) }); });
      else if (act === 'cmd') {
        await serial(async () => {
          const d = deck();
          let base = d;
          if (!inDeckN(d, e.name)) { const r = await addToDeck(d, e.name, { info: e.info || infoFor(d.game, e.card), print: e.item ? printFromItem(e.item) : null }); if (r.error) return toast(r.error); base = { ...deck(), cards: r.deck.cards, priced: r.deck.priced }; }
          commitSafe(setCommander(base, base.cards.find(c => norm(c.name) === norm(e.name) && c.board === 'main')?.name || e.name, { from: 'main' }));
        });
        coachData = null; coachErr = null;
        toast(`${e.name} is your commander`);
        drawFilters();
      }
      sc.redraw();
    },
  });
  return api;
}

/* ---------- the deck tray and its panel ---------- */

let panelOpen = false, panelTab = 'deck';
function drawTray() {
  const d = deck();
  const n = total(d), want = size(d);
  const a = d.game === 'mtg' ? analyzeMtg(d, null) : null;
  const curve = a?.curve || [];
  const max = Math.max(1, ...curve);
  const cmd = commanders(d)[0];
  const cmdImg = cmd && (cmd.print?.image || d.priced?.[norm(cmd.name)]?.image);
  const lands = a ? a.types.Land : 0;
  const plan = buildPlan(d, { useOthers: state.settings.buildUseOthers !== false });
  const issues = healthRows(d).filter(r => r.state === 'bad').length;
  tray.innerHTML = `<button type="button" class="bt-bar" id="bt-toggle" aria-expanded="${panelOpen}" aria-controls="bt-panel">
      ${cmdImg ? `<img class="bt-cmd" src="${esc(cmdImg)}" alt="">` : '<span class="bt-cmd ph"></span>'}
      <span class="bt-count${n === want ? ' full' : n > want ? ' over' : ''}"><b>${n}</b><small>/${want}</small></span>
      ${a ? `<span class="bt-curve" aria-hidden="true">${curve.map((v, i) => `<span class="${f.mv === i ? 'on' : ''}"><i style="height:${v ? Math.max(3, (v / max) * 26) : 0}px"></i><em>${i === 7 ? '7+' : i}</em></span>`).join('')}</span>` : '<span class="grow"></span>'}
      <span class="bt-side">${a ? `<span>${lands} lands</span>` : ''}<span>${plan.buyN ? `${money(plan.buyCost)} to finish` : n ? 'All owned' : ''}</span>${issues ? `<span class="warn-text">${issues} to check</span>` : ''}</span>
      <span class="bt-caret" aria-hidden="true">⌃</span>
    </button>
    <div class="bt-panel" id="bt-panel" ${panelOpen ? '' : 'hidden'}></div>`;
  tray.classList.toggle('open', panelOpen);
  document.body.classList.toggle('bd-panel-open', panelOpen);
  if (panelOpen) drawPanel();
}

function healthRows(d) {
  const rows = [];
  if (d.game === 'mtg') {
    const a = analyzeMtg(d, null);
    const cmd = isCmdDeck(d);
    const lt = landTarget(d);
    const n = a.total;
    const row = (key, label, have, lo, hi, tip, find) => rows.push({ key, label, have, goal: hi ? `${lo}–${hi}` : `${lo}+`, state: have >= lo && (!hi || have <= hi) ? 'ok' : (have < lo * 0.7 || (hi && have > hi + 3)) ? 'bad' : 'meh', tip, find });
    row('lands', 'Lands', a.types.Land, cmd ? lt - 2 : lt - 2, cmd ? lt + 1 : lt + 2, 'Hitting land drops every turn', 'lands');
    if (cmd) {
      row('ramp', 'Ramp', a.roles.ramp, 10, 0, 'Mana rocks, dorks and land search', 'ramp');
      row('draw', 'Card draw', a.roles.draw, 10, 0, 'So you don’t run out of gas', 'draw');
      row('removal', 'Removal', a.roles.removal, 8, 0, 'Answers to threats', 'removal');
      row('wipe', 'Board wipes', a.roles.wipe, 2, 4, 'A reset button when you fall behind', 'wipe');
    }
    rows.push({ key: 'avg', label: 'Average mana value', have: a.avgCmc.toFixed(2), goal: cmd ? '≤ 3.3' : '≤ 3', state: a.avgCmc <= (cmd ? 3.3 : 3) ? 'ok' : a.avgCmc <= 3.8 ? 'meh' : 'bad', tip: 'Lower is faster and smoother' });
    for (const c of a.checks.filter(c => !c.ok)) rows.push({ key: 'legal', label: c.label, have: '', goal: '', state: /cards$/.test(c.label) && n < size(d) ? 'meh' : 'bad', tip: c.detail });
  } else {
    const a = analyzePokemon(d, null);
    for (const c of a.checks || []) rows.push({ key: 'legal', label: c.label, have: '', goal: '', state: c.ok ? 'ok' : 'bad', tip: c.detail });
  }
  return rows;
}

function drawPanel() {
  const d = deck();
  const p = tray.querySelector('#bt-panel'); if (!p) return;
  const maybe = d.cards.filter(c => c.board === 'maybe');
  const health = healthRows(d);
  const bad = health.filter(r => r.state !== 'ok').length;
  const tabs = `<div class="seg bt-tabs">${[['deck', `Deck ${total(d)}`], ['maybe', `Maybe ${maybe.length}`], ['check', `Check${bad ? ` <b class="warn-dot">${bad}</b>` : ' ✓'}`]].map(([k, l]) => `<button data-pt="${k}" class="${panelTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  let body = '';
  if (panelTab === 'deck') {
    const own = ownedIndex(d.game);
    const groups = new Map();
    const lines = mainCards(d).map(c => ({ ...c, info: d.priced?.[norm(c.name)] || (isBasic(c.name) ? { t: 'Basic Land', image: basicImage(c.name) } : null) }));
    for (const l of lines) {
      const g = l.board === 'commander' ? 'Commander' : d.game === 'mtg' ? PLURAL[typeGroup(l.info?.t || (isBasic(l.name) ? 'Land' : ''))] : (l.info?.cat === 'Pokemon' ? 'Pokémon' : l.info?.cat === 'Trainer' ? 'Trainers' : l.info?.cat === 'Energy' || /energy$/i.test(l.name) ? 'Energy' : 'Other');
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(l);
    }
    const order = ['Commander', 'Creatures', 'Planeswalkers', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Battles', 'Lands', 'Pokémon', 'Trainers', 'Energy', 'Other'];
    body = lines.length ? order.filter(g => groups.has(g)).map(g => {
      const ls = groups.get(g).sort((a, b) => (a.info?.cmc ?? 0) - (b.info?.cmc ?? 0) || a.name.localeCompare(b.name));
      return `<h4 class="bt-h">${g} <small>${ls.reduce((t, l) => t + l.qty, 0)}</small></h4>${ls.map(l => {
        const have = isBasic(l.name) ? l.qty : Math.min(l.qty, own.get(norm(l.name)) || 0);
        const multi = isBasic(l.name) || l.info?.any || !isCmdDeck(d);
        return `<div class="bt-row${have < l.qty ? ' need' : ''}" data-n="${esc(l.name)}" data-b="${l.board || 'main'}">
          ${(l.print?.image || l.info?.image) ? `<img src="${esc(l.print?.image || l.info.image)}" alt="" loading="lazy">` : '<span class="ph"></span>'}
          <button type="button" class="bt-name" data-peekdeck="${esc(l.name)}"><span class="q">${l.qty}</span>${esc(l.name)}${have < l.qty ? '<em>need</em>' : ''}</button>
          ${d.game === 'mtg' ? `<span class="mc">${manaHtml(l.info?.mc, l.info?.cmc, typeGroup(l.info?.t) === 'Land')}</span>` : ''}
          <button type="button" class="bt-step" data-minus aria-label="Remove one ${esc(l.name)}">−</button>
          ${multi && l.board !== 'commander' ? `<button type="button" class="bt-step" data-plus aria-label="Add one ${esc(l.name)}">+</button>` : ''}
        </div>`;
      }).join('')}`;
    }).join('') : emptyMsg('Your deck is empty. Tap cards above to add them.');
    if (d.game === 'mtg') body = `<div class="bt-quick"><button class="btn sm" id="bt-lands">Basic lands</button>${isCmdDeck(d) && total(d) < 100 ? '<button class="btn sm primary" id="bt-finish">Finish deck</button>' : ''}${canCoach(d) ? '<button class="btn sm" id="bt-coach">Get suggestions</button>' : ''}</div>` + body;
  } else if (panelTab === 'maybe') {
    body = maybe.length ? maybe.map(l => `<div class="bt-row" data-n="${esc(l.name)}" data-b="maybe">
      ${(l.print?.image || d.priced?.[norm(l.name)]?.image) ? `<img src="${esc(l.print?.image || d.priced[norm(l.name)].image)}" alt="" loading="lazy">` : '<span class="ph"></span>'}
      <button type="button" class="bt-name" data-peekdeck="${esc(l.name)}">${esc(l.name)}</button>
      <button type="button" class="btn sm" data-todeck>To deck</button><button type="button" class="bt-step" data-minus aria-label="Remove ${esc(l.name)} from the maybeboard">×</button></div>`).join('')
      : emptyMsg('Cards you’re considering. Long-press a card and choose Maybeboard.');
  } else {
    body = `<div class="hc-list">${health.map(r => `<div class="hc ${r.state}">
      <span class="hc-dot" aria-hidden="true"></span>
      <div class="grow"><div class="t">${esc(r.label)}${r.have !== '' ? ` <b class="mono">${r.have}</b>` : ''}${r.goal ? ` <small>goal ${r.goal}</small>` : ''}</div>${r.tip ? `<div class="s">${esc(r.tip)}</div>` : ''}</div>
      ${r.find && r.state !== 'ok' ? `<button class="btn sm" data-find="${r.find}">${r.find === 'lands' ? 'Add lands' : 'Find cards'}</button>` : ''}</div>`).join('')}</div>
      <p class="small muted" style="margin:8px 2px">Goals are common Commander guidelines, not rules. Card roles are read from the rules text, so a few may be missed.</p>`;
  }
  p.innerHTML = tabs + `<div class="bt-body">${body}</div>`;
}

/* ---------- settings ---------- */

function openSettings() {
  const m = modal('<div id="bs"></div>');
  const el = m.el.querySelector('#bs');
  const sw = (k, label, sub) => `<label class="switch-row"><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" data-k="${k}" ${S()[k] ? 'checked' : ''}><i aria-hidden="true"></i></label>`;
  const draw = () => {
    el.innerHTML = `<h3>Builder settings <button class="btn sm" data-close>Done</button></h3>
      <h4 class="dc-h">Card size</h4>
      <div class="seg" id="bs-size">${[[2, 'Large'], [3, 'Medium'], [4, 'Small']].map(([v, l]) => `<button data-v="${v}" class="${S().size === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <h4 class="dc-h">Tapping a card</h4>
      <div class="seg" id="bs-tap"><button data-v="add" class="${S().tap === 'add' ? 'on' : ''}">Adds it</button><button data-v="peek" class="${S().tap === 'peek' ? 'on' : ''}">Shows it</button></div>
      <p class="small muted" style="margin:6px 2px 0">${S().tap === 'add' ? 'Long-press a card to see it big.' : 'Tap to see a card big, then add it from there.'}</p>
      <div class="list" style="margin-top:12px">
        ${sw('prices', 'Show prices on cards', '')}
        ${sw('haptics', 'Haptics', 'A little tap when you add or remove a card')}
        ${sw('sound', 'Sounds', 'A soft click that rises as the deck fills up')}
      </div>
      <h4 class="dc-h">Lands</h4>
      <div class="ld-target"><span>Land target</span><div class="stepper"><button type="button" data-lt="-1" aria-label="Fewer lands">−</button><span class="mono">${landTarget(deck())}</span><button type="button" data-lt="1" aria-label="More lands">+</button></div></div>`;
  };
  el.addEventListener('click', e => {
    const sz = e.target.closest('#bs-size [data-v]'); if (sz) { setS('size', Number(sz.dataset.v)); draw(); rerender(); return; }
    const tp = e.target.closest('#bs-tap [data-v]'); if (tp) { setS('tap', tp.dataset.v); draw(); return; }
    const lt = e.target.closest('[data-lt]');
    if (lt) { const k = isCmdDeck(deck()) ? 'landTarget' : 'landTarget60'; state.settings[k] = Math.max(10, Math.min(50, landTarget(deck()) + Number(lt.dataset.lt))); saveState(); draw(); drawTray(); }
  });
  el.addEventListener('change', e => { const k = e.target.dataset.k; if (k) { setS(k, e.target.checked); if (k === 'prices') rerender(); if (k === 'sound' && e.target.checked) blip(); if (k === 'haptics' && e.target.checked) haptic(); } });
  draw();
}

/* ---------- screen ---------- */

function rerender() { if (f.src === 'coach') drawCoach(); else drawGrid(); }

function showSrc(src) {
  f.src = src;
  root.querySelectorAll('#bd-src [data-src]').forEach(b => b.classList.toggle('on', b.dataset.src === src));
  root.querySelector('#bd-q').placeholder = src === 'all' ? (deck().game === 'mtg' ? 'Search every card (Scryfall syntax works)' : 'Search Pokémon cards') : 'Search your cards: name, type or text';
  if (src !== 'all' && f.sort === 'pop') f.sort = 'cost';
  if (src === 'all' && !f.sort) f.sort = 'pop';
  saveFilters();
  drawFilters();
  window.scrollTo({ top: 0 });
  if (src === 'coach') drawCoach(); else if (src === 'all') loadAll(); else { mineShown = 90; drawGrid(); }
}

export function render(el, param) {
  root = el; id = param;
  const d = deck();
  if (!d) { root.innerHTML = '<div class="empty"><b>This deck isn’t here</b>It may have been deleted on another device. <a href="#/decks">Your decks</a></div>'; return; }
  coachData = null; coachErr = null; celebrated = total(d) >= size(d); panelOpen = false; panelTab = 'deck'; filled = false;
  owned = ownedCards(d.game);
  const saved = state.settings.bldF?.[id] || {};
  const canC = canCoach(d);
  f = { src: saved.src && (saved.src !== 'coach' || canC) ? saved.src : owned.length ? 'mine' : 'all', q: '', colors: new Set(), mv: null, type: '', role: '', rarity: '',
    fits: saved.fits !== false, hideIn: !!saved.hideIn, ownedOnly: !!saved.ownedOnly, sort: saved.sort || 'cost' };
  document.body.classList.add('bd-mode');
  markBuilding();
  root.innerHTML = `<div class="bd">
    <header class="bd-top">
      <a class="bd-back" href="#/deck/${encodeURIComponent(id)}" data-back aria-label="Back to the deck">‹</a>
      <div class="bd-title"><h1>${esc(d.name || 'Deck')}</h1><small id="bd-saved" aria-live="polite">${d.game === 'mtg' ? (isCmdDeck(d) ? 'Commander' : 'Magic') : 'Pokémon'} · deck builder</small></div>
      <button class="bd-ic" id="bd-undo" aria-label="Undo" disabled><svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></button>
      <button class="bd-ic" id="bd-redo" aria-label="Redo" disabled><svg viewBox="0 0 24 24"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg></button>
      <button class="bd-ic" id="bd-set" aria-label="Builder settings"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button>
    </header>
    <div class="seg bd-src" id="bd-src"><button data-src="mine">Collection</button><button data-src="all">All cards</button>${canC ? '<button data-src="coach">Coach ✦</button>' : ''}</div>
    <div id="bd-filters">
      <div class="bd-searchrow"><div class="search">${searchIcon}<input class="input" type="search" id="bd-q" enterkeyhint="search" autocomplete="off"></div>
        <select id="bd-sort" class="input bd-sort" aria-label="Sort cards"></select></div>
      <div class="pills pr-chips bd-chips" id="bd-chips"></div>
      <div class="pills pr-chips bd-toggles" id="bd-toggles"></div>
      <div class="small muted bd-count" id="bd-count"></div>
    </div>
    <div id="bd-grid" class="bd-grid"></div>
  </div>`;
  tray = document.createElement('div');
  tray.className = 'bd-tray';
  root.appendChild(tray);

  root.querySelector('#bd-src').addEventListener('click', e => { const b = e.target.closest('[data-src]'); if (b) { haptic(); showSrc(b.dataset.src); } });
  root.querySelector('#bd-undo').onclick = undo;
  root.querySelector('#bd-redo').onclick = redo;
  root.querySelector('#bd-set').onclick = openSettings;
  root.querySelector('#bd-q').addEventListener('input', debounce(e => { f.q = e.target.value; if (f.src === 'all') loadAll(); else { mineShown = 90; drawGrid(); } drawFilters(); }, 250));
  root.querySelector('#bd-sort').addEventListener('change', e => { f.sort = e.target.value; saveFilters(); if (f.src === 'all') { if (f.sort === 'pop') loadAll(); else drawGrid(); } else drawGrid(); });
  root.querySelector('#bd-filters').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'bd-clear') { f.colors.clear(); f.mv = null; f.type = ''; f.role = ''; f.rarity = ''; f.q = ''; root.querySelector('#bd-q').value = ''; haptic(); drawTray(); return refilter(); }
    if (b.dataset.c) { const c = b.dataset.c; f.colors.has(c) ? f.colors.delete(c) : f.colors.add(c); }
    else if (b.dataset.mv != null) { const v = Number(b.dataset.mv); f.mv = f.mv === v ? null : v; drawTray(); }
    else if (b.dataset.t) f.type = f.type === b.dataset.t ? '' : b.dataset.t;
    else if (b.dataset.r) f.role = f.role === b.dataset.r ? '' : b.dataset.r;
    else if (b.dataset.ra) f.rarity = f.rarity === b.dataset.ra ? '' : b.dataset.ra;
    else if (b.dataset.tg) f[b.dataset.tg] = !f[b.dataset.tg];
    else return;
    haptic();
    refilter();
  });

  // Grid: tap adds (or shows), long-press shows the card big.
  const g = root.querySelector('#bd-grid');
  let press = null;
  g.addEventListener('pointerdown', e => {
    const t = e.target.closest('.bd-tile'); if (!t || t.classList.contains('skel')) return;
    press = { t, x: e.clientX, y: e.clientY, long: false };
    t.classList.add('pressing');
    press.timer = setTimeout(() => { if (!press) return; press.long = true; t.classList.remove('pressing'); haptic('medium'); openPreview(t.dataset.n, shown, t.querySelector('img') || t); }, 480);
  });
  const cancel = () => { if (!press) return; clearTimeout(press.timer); press.t.classList.remove('pressing'); };
  g.addEventListener('pointermove', e => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { cancel(); press = null; } });
  g.addEventListener('pointercancel', () => { cancel(); press = null; });
  g.addEventListener('contextmenu', e => { if (e.target.closest('.bd-tile')) e.preventDefault(); });
  // Act when the finger lifts, not on the browser's click: phones swallow clicks from quick
  // successive taps (they look like a double tap), and every tap has to count while building.
  const tapTile = t => {
    const entry = shown.find(x => x.name === t.dataset.n);
    if (!entry) return;
    if (S().tap === 'peek') return openPreview(entry.name, shown, t.querySelector('img') || t);
    addCard(entry, { img: t.querySelector('img') });
  };
  let lastUp = 0;
  g.addEventListener('pointerup', e => {
    const p = press; cancel(); press = null;
    if (!p || p.long || e.button > 0) return;
    const t = e.target.closest('.bd-tile');
    if (t !== p.t) return;
    lastUp = Date.now();
    tapTile(t);
  });
  g.addEventListener('click', async e => {
    const t = e.target.closest('.bd-tile');
    if (t && !t.classList.contains('skel')) {
      // Already handled on pointerup; a click with no pointer before it is the keyboard (Enter/Space).
      if (Date.now() - lastUp < 800 || e.detail > 0) return;
      return tapTile(t);
    }
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.src) return showSrc(b.dataset.src);
    if (b.id === 'bd-clear') { f.colors.clear(); f.mv = null; f.type = ''; f.role = ''; f.rarity = ''; f.q = ''; root.querySelector('#bd-q').value = ''; drawTray(); return refilter(); }
    if (b.id === 'bd-more') { mineShown += 120; return drawGrid(); }
    if (b.id === 'bd-more-all') { if (shown.length > mineShown) { mineShown += 120; return drawGrid(); } allPage++; b.disabled = true; b.textContent = 'Loading…'; return loadAll(true); }
    if (b.id === 'co-retry') { coachErr = null; return drawCoach(); }
    if (b.id === 'co-auto') return autoComplete();
    if (b.id === 'co-finish') return import('../finisher.js').then(m => m.openFinisher({ deck, save: next => serial(() => commitSafe(next)) }));
    if (b.id === 'co-bracket') return import('../bracketplan.js').then(m => m.openBracketPlan({ deck, save: next => serial(() => commitSafe(next)), saveMeta: next => saveDeckRecord(id, next) }));
    if (b.dataset.af) { state.settings.coachAdds = b.dataset.af; saveState(); return drawCoach(); }
    if (b.dataset.peek) {
      const list = shown.some(x => x.name === b.dataset.peek) ? shown : null;
      if (list) return openPreview(b.dataset.peek, list);
      const dd = deck(), info = dd.priced?.[norm(b.dataset.peek)];
      const card = coachData?.cards.get(norm(b.dataset.peek));
      return openPreview(b.dataset.peek, [card ? { ...fromCard(card, ownedIndex(dd.game)) } : { name: b.dataset.peek, img: info?.image, info, own: ownedIndex(dd.game).get(norm(b.dataset.peek)) || 0, type: info?.t || '' }]);
    }
    const out = root.querySelector('#bd-grid');
    if (b.dataset.swap != null) {
      const s = out._coach.swaps[Number(b.dataset.swap)];
      const tile = b.closest('.co-swap');
      b.disabled = true;
      tile?.animate?.([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(40px)' }], { duration: 220, easing: 'ease-in', fill: 'forwards' });
      haptic(); blip();
      serial(async () => {
        if (!reduced()) await new Promise(r => setTimeout(r, 200));
        const cur = deck();
        const cards = cur.cards.map(c => ({ ...c }));
        const i = cards.findIndex(c => (c.board || 'main') === 'main' && norm(c.name) === norm(s.out.name));
        if (i >= 0) { if (cards[i].qty > 1) cards[i].qty--; else cards.splice(i, 1); }
        if (!cards.some(c => (c.board || 'main') === 'main' && norm(c.name) === norm(s.in.name))) cards.push({ qty: 1, name: s.in.name, board: 'main' });
        const priced = { ...(cur.priced || {}) };
        if (s.in.info) priced[norm(s.in.name)] = s.in.info;
        if (commitSafe({ ...cur, cards, priced })) toast(`Swapped ${s.out.name} for ${s.in.name}`);
      });
      return;
    }
    if (b.dataset.cut) { removeOne(b.dataset.cut, 'main'); return toast(`Cut ${b.dataset.cut}`); }
    if (b.dataset.cutmaybe) return toMaybe(b.dataset.cutmaybe);
  });

  // Tray: tap the bar to open the deck list.
  tray.addEventListener('click', e => {
    if (e.target.closest('#bt-toggle')) { panelOpen = !panelOpen; haptic(); drawTray(); if (panelOpen) { const p = tray.querySelector('#bt-panel'); p.classList.add('shield'); setTimeout(() => p.classList.remove('shield'), 380); } return; }
    const pt = e.target.closest('[data-pt]'); if (pt) { panelTab = pt.dataset.pt; return drawPanel(); }
    const row = e.target.closest('.bt-row');
    if (e.target.closest('[data-peekdeck]')) {
      const name = e.target.closest('[data-peekdeck]').dataset.peekdeck;
      const dd = deck();
      const lines = (panelTab === 'maybe' ? dd.cards.filter(c => c.board === 'maybe') : mainCards(dd));
      const own = ownedIndex(dd.game);
      const list = lines.map(c => { const i = dd.priced?.[norm(c.name)] || {}; return { name: c.name, img: c.print?.image || i.image || (isBasic(c.name) ? basicImage(c.name) : null), info: i, own: own.get(norm(c.name)) || 0, type: i.t || '', mc: i.mc, cmc: i.cmc, price: c.print?.price ?? i.price ?? null }; });
      return openPreview(name, list);
    }
    if (row && e.target.closest('[data-minus], [data-plus]') && e.detail > 0) return; // handled on pointerup
    if (row && e.target.closest('[data-minus]')) {
      const b = row.dataset.b;
      if (b === 'commander') return confirmBox(`Take ${row.dataset.n} out of the deck? It’s your commander.`, 'Remove').then(ok => ok && removeOne(row.dataset.n, 'commander'));
      return removeOne(row.dataset.n, b);
    }
    if (row && e.target.closest('[data-plus]')) { const dd = deck(); return addCard({ name: row.dataset.n, info: dd.priced?.[norm(row.dataset.n)] || null }); }
    if (row && e.target.closest('[data-todeck]')) return maybeToDeck(row.dataset.n);
    if (e.target.closest('#bt-lands')) return import('./lands.js').then(m => m.openLands({ deck, save: next => serial(() => commitSafe(next)) }));
    if (e.target.closest('#bt-finish')) { panelOpen = false; drawTray(); return import('../finisher.js').then(m => m.openFinisher({ deck, save: next => serial(() => commitSafe(next)) })); }
    if (e.target.closest('#bt-coach')) { panelOpen = false; drawTray(); return showSrc('coach'); }
    const find = e.target.closest('[data-find]');
    if (find) {
      const k = find.dataset.find;
      panelOpen = false; drawTray();
      if (k === 'lands') return import('./lands.js').then(m => m.openLands({ deck, save: next => serial(() => commitSafe(next)) }));
      f.role = k; f.type = ''; f.mv = null;
      const mineHits = ownedEntries().filter(x => x.roles.includes(k) && passes(x, deck())).length;
      showSrc(mineHits ? 'mine' : 'all');
      toast(mineHits ? `${mineHits} ${ROLES.find(r => r[0] === k)[1].toLowerCase()} card${mineHits === 1 ? '' : 's'} in your collection` : `Showing ${ROLES.find(r => r[0] === k)[1].toLowerCase()} from every card`);
    }
  });

  // The − and + steppers act on finger-up too, so quick repeated taps all count.
  tray.addEventListener('pointerup', e => {
    const step = e.target.closest('[data-minus], [data-plus]');
    const row = step?.closest('.bt-row');
    if (!row || e.button > 0) return;
    if (step.hasAttribute('data-plus')) { const dd = deck(); return addCard({ name: row.dataset.n, info: dd.priced?.[norm(row.dataset.n)] || null }); }
    const b = row.dataset.b;
    if (b === 'commander') return confirmBox(`Take ${row.dataset.n} out of the deck? It’s your commander.`, 'Remove').then(ok => ok && removeOne(row.dataset.n, 'commander'));
    removeOne(row.dataset.n, b);
  });

  // Keyboard: ⌘Z / ⌘⇧Z.
  onKey = e => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
    e.preventDefault(); e.shiftKey ? redo() : undo();
  };
  document.addEventListener('keydown', onKey);
  unsub = on(() => { if (root?.isConnected && deck() && !panelOpen) drawTray(); });

  showSrc(f.src);
  drawTray();
  savedPing();
  root.querySelector('#bd-saved').classList.remove('on');
  root.querySelector('#bd-saved').textContent = 'Every change saves';
  // Older collections may be missing card types and colors: look them up once.
  if (d.game === 'mtg' && !filled) {
    filled = true;
    fillOwnedDetails(owned, cacheCard).then(changed => { if (changed && root?.isConnected) { owned = ownedCards(d.game); if (f.src === 'mine') drawGrid(); } });
  }
}
let onKey = null;

export function leave() {
  document.body.classList.remove('bd-mode', 'bd-panel-open');
  if (onKey) document.removeEventListener('keydown', onKey);
  unsub?.(); unsub = null;
}
