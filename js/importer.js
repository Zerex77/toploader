// Collection import from other apps' export files.
// None of the big collection apps (Collectr, TCGplayer, ManaBox, Moxfield…) let other apps
// sign in and read your collection, but they all export a CSV. This reads those files,
// works out which columns mean what, finds each card, and adds it to the binder.
import { mtgCollection } from './api/mtg.js';
import { searchPokemon, nameScore } from './api/pokemon.js';
import { addItem, batch, defaultFinish } from './store.js';

/* ---------- CSV parsing ---------- */

export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  // Skip "sep=," lines Excel sometimes adds.
  text = text.replace(/^sep=.\r?\n/i, '');
  const first = text.split(/\r?\n/, 1)[0];
  const delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim())) rows.push(row);
  return rows;
}

/* ---------- which app made this file ---------- */

const key = h => h.toLowerCase().replace(/[^a-z0-9]/g, '');

const SOURCES = [
  { id: 'manabox', label: 'ManaBox', game: 'mtg', test: h => h.has('manaboxid') || h.has('purchasepricecurrency') },
  { id: 'dragonshield', label: 'Dragon Shield', game: 'mtg', test: h => h.has('foldername') && h.has('cardname') && h.has('printing') },
  { id: 'moxfield', label: 'Moxfield', game: 'mtg', test: h => h.has('tradelistcount') && h.has('edition') && h.has('collectornumber') },
  { id: 'deckbox', label: 'Deckbox', game: 'mtg', test: h => h.has('tradelistcount') && h.has('cardnumber') },
  { id: 'archidekt', label: 'Archidekt', game: 'mtg', test: h => h.has('editioncode') || (h.has('scryfallid') && h.has('finish')) },
  { id: 'delver', label: 'Delver Lens', game: 'mtg', test: h => h.has('scryfallid') },
  { id: 'collectr', label: 'Collectr', game: null, test: h => h.has('portfolioname') || h.has('averagecostpaid') || (h.has('productname') && h.has('category')) },
  { id: 'tcgplayer', label: 'TCGplayer', game: null, test: h => h.has('productline') || h.has('tcgplayerid') || h.has('tcgmarketprice') || h.has('simplename') },
  { id: 'toploader', label: 'Toploader', game: null, test: h => h.has('game') && h.has('finish') && h.has('binder') },
];

// Column names each field might go by, most specific first.
const COLS = {
  name: ['name', 'cardname', 'simplename', 'productname', 'card', 'title'],
  qty: ['quantity', 'qty', 'count', 'totalquantity', 'addtoquantity', 'amount', 'copies', 'have'],
  setCode: ['setcode', 'editioncode', 'setid', 'expansioncode'],
  setName: ['setname', 'editionname', 'set', 'edition', 'expansion', 'series'],
  number: ['collectornumber', 'cardnumber', 'number', 'no', 'collectorno', 'num'],
  finish: ['finish', 'printing', 'variance', 'variant', 'foil', 'foiling', 'version'],
  condition: ['condition', 'cardcondition'],
  grade: ['grade', 'grading'],
  grader: ['gradingcompany', 'grader'],
  paid: ['purchaseprice', 'averagecostpaid', 'pricebought', 'pricepaid', 'costpaid', 'cost', 'paid', 'paideach', 'acquisitionprice'],
  scryfallId: ['scryfallid'],
  game: ['game', 'category', 'productline', 'tcg'],
  binder: ['binder', 'foldername', 'portfolioname', 'binderName', 'folder', 'list', 'collection'],
  language: ['language', 'lang'],
  notes: ['notes', 'note'],
};

function mapColumns(header) {
  const keys = header.map(key);
  const out = {};
  for (const [field, names] of Object.entries(COLS)) {
    for (const n of names) {
      const i = keys.indexOf(key(n));
      if (i >= 0 && !Object.values(out).includes(i)) { out[field] = i; break; }
    }
  }
  return out;
}

/* ---------- value clean-up ---------- */

const CONDITION_MAP = [
  [/^(m|mint|nm|near ?mint|nm-?m|near_mint)/i, 'NM'], [/^(lp|ex|excellent|lightly|light|slightly|sp|good ?\(?lightly|lightly_played)/i, 'LP'],
  [/^(mp|moderately|played|vg|good|moderately_played)$|^moderately/i, 'MP'], [/^(hp|heavily|poor|heavily_played)/i, 'HP'], [/^(dmg|damaged|d)$/i, 'DMG'],
];
const condition = v => { v = (v || '').trim(); for (const [re, c] of CONDITION_MAP) if (re.test(v)) return c; return 'NM'; };

const truthy = v => /^(1|true|yes|y|foil|x)$/i.test((v || '').trim());

function gameOf(v) {
  v = (v || '').toLowerCase();
  if (/pok[eé]mon/.test(v)) return 'pokemon';
  if (/magic|mtg/.test(v)) return 'mtg';
  return null;
}

function money(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function grade(g, company) {
  g = (g || '').trim();
  if (!g || /^(raw|ungraded|none|n\/?a|0)$/i.test(g)) return '';
  if (company && !/[a-z]/i.test(g)) g = `${company.trim().toUpperCase()} ${g}`;
  return g.toUpperCase().replace(/\s+/g, ' ');
}

// "Charizard ex - 199/165" → {name: "Charizard ex", number: "199", total: 165}
function splitName(name) {
  let n = (name || '').trim(), number = null, total = null, finishHint = '';
  const paren = n.match(/\s*\(([^)]*)\)\s*$/);
  if (paren && /holo|foil|reverse|1st|first|edition|etched/i.test(paren[1])) { finishHint = paren[1]; n = n.slice(0, paren.index).trim(); }
  const pnum = n.match(/\s*\(#?([A-Z]{0,4}\d{1,4}[a-z]?)\s*\/\s*([A-Z]{0,4}\d{1,4})\)\s*$/i);
  if (pnum) { number = pnum[1]; total = parseInt(pnum[2].replace(/\D/g, ''), 10); n = n.slice(0, pnum.index).trim(); }
  const m = !number && n.match(/\s+[-–#]\s*([A-Z]{0,4}\d{1,4}[a-z]?)(?:\s*\/\s*([A-Z]{0,4}\d{1,4}))?\s*$/i);
  if (m) { number = m[1]; total = m[2] ? parseInt(m[2].replace(/\D/g, ''), 10) : null; n = n.slice(0, m.index).trim(); }
  return { name: n, number, total, finishHint };
}

function splitNumber(v) {
  const s = (v || '').trim().replace(/^#/, '');
  const m = s.match(/^([A-Z]{0,4}\d{1,4}[a-z]?|[A-Z]{1,4}\d*[a-z]?)(?:\s*\/\s*([A-Z]{0,4}\d{1,4}))?$/i);
  if (!m) return { number: s || null, total: null };
  return { number: m[1], total: m[2] ? parseInt(m[2].replace(/\D/g, ''), 10) : null };
}

function mtgFinish(v) {
  v = (v || '').toLowerCase();
  if (/etch/.test(v)) return 'etched';
  if (/foil/.test(v) && !/non-?foil/.test(v)) return 'foil';
  if (truthy(v)) return 'foil';
  return 'nonfoil';
}

function pokeFinish(v) {
  v = (v || '').toLowerCase();
  if (!v) return null;
  if (/reverse/.test(v)) return 'reverseHolofoil';
  if (/1st|first/.test(v)) return /holo/.test(v) ? '1stEditionHolofoil' : '1stEditionNormal';
  if (/unlimited/.test(v)) return /holo/.test(v) ? 'unlimitedHolofoil' : 'unlimited';
  if (/holo|foil/.test(v)) return 'holofoil';
  if (/normal|non|regular|standard/.test(v)) return 'normal';
  return null;
}

/* ---------- read a file into rows we understand ---------- */

// Returns {source, rows: [{game, name, setCode, setName, number, total, qty, finishRaw, condition, grade, paid, scryfallId, binder}], needsGame}
export function readFile(text) {
  const t = text.trim();
  if (!t) throw new Error('That file is empty.');
  // Plain lists ("4 Lightning Bolt (2XM) 117", "1 Charizard 4/102", "Pikachu ex SVI 63").
  const table = parseCSV(t);
  const header = table[0] || [];
  const hk = new Set(header.map(key));
  const looksTabular = table.length > 1 && header.length >= 2 && ['name', 'cardname', 'productname', 'simplename', 'card'].some(n => hk.has(n));
  if (!looksTabular) return readList(t);

  const src = SOURCES.find(s => s.test(hk)) || { id: 'csv', label: 'CSV file', game: null };
  const col = mapColumns(header);
  const get = (r, f) => (col[f] != null ? (r[col[f]] ?? '').trim() : '');
  const rows = [];
  for (const r of table.slice(1)) {
    let name = get(r, 'name');
    if (!name) continue;
    const sp = splitName(name);
    const num = splitNumber(get(r, 'number'));
    let setCode = get(r, 'setCode'), setName = get(r, 'setName');
    // Moxfield's "Edition" column holds a code ("2xm"), Deckbox's holds a name.
    if (!setCode && setName && /^[a-z0-9]{2,6}$/i.test(setName) && src.game === 'mtg' && src.id !== 'deckbox') { setCode = setName; setName = ''; }
    const qty = parseInt(get(r, 'qty').replace(/[^\d]/g, ''), 10);
    const scryfallId = get(r, 'scryfallId');
    const gameText = get(r, 'game');
    const game = gameOf(gameText) || src.game || (scryfallId ? 'mtg' : null);
    // Other games (Yu-Gi-Oh!, Lorcana, sealed product lines…) aren't tracked yet.
    const unsupported = !!gameText && !gameOf(gameText);
    const rawQty = get(r, 'qty');
    rows.push({
      game, name: sp.name, setCode, setName,
      number: num.number || sp.number, total: num.total || sp.total,
      qty: Number.isFinite(qty) && qty > 0 ? qty : (rawQty === '' ? 1 : 0), unsupported,
      finishRaw: get(r, 'finish') || sp.finishHint,
      condition: condition(get(r, 'condition')),
      grade: grade(get(r, 'grade'), get(r, 'grader')),
      paid: money(get(r, 'paid')),
      scryfallId: /^[0-9a-f-]{36}$/i.test(scryfallId) ? scryfallId : '',
      binder: get(r, 'binder'),
      notes: get(r, 'notes'),
    });
  }
  const kept = rows.filter(r => r.qty > 0 && !r.unsupported);
  const other = rows.filter(r => r.unsupported).reduce((n, r) => n + r.qty, 0);
  return { source: src.label, sourceId: src.id, rows: kept, other, needsGame: kept.some(r => !r.game) };
}

function readList(text) {
  const rows = [];
  for (let raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^(\/\/|#)/.test(line) || /^(deck|sideboard|commander|pok[eé]mon|trainer|energy|creatures?|lands?)\b.*:?\s*\d*$/i.test(line)) continue;
    let foil = '';
    line = line.replace(/\s+\*(F|E|FOIL|ETCHED)\*$/i, (_, f) => { foil = /^e/i.test(f) ? 'etched' : 'foil'; return ''; });
    let m, qty = 1;
    if ((m = line.match(/^(\d+)\s*x?\s+(.*)$/i))) { qty = +m[1]; line = m[2]; }
    let name = line, setCode = '', number = null, total = null;
    if ((m = line.match(/^(.+?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([\w-]+))?$/))) { name = m[1]; setCode = m[2]; number = m[3] || null; }
    else if ((m = line.match(/^(.+?)\s+([A-Z][A-Z0-9]{1,4}(?:-[A-Z]{2})?)\s+([A-Z]{0,3}\d{1,3}[a-z]?)$/))) { name = m[1]; setCode = m[2]; number = m[3]; }
    else if ((m = line.match(/^(.+?)\s+#?([A-Z]{0,4}\d{1,4}[a-z]?)\s*\/\s*([A-Z]{0,4}\d{1,4})$/i))) { name = m[1]; number = m[2]; total = parseInt(m[3].replace(/\D/g, ''), 10); }
    if (!/[a-z]/i.test(name)) continue;
    rows.push({ game: null, name: name.trim(), setCode, setName: '', number, total, qty, finishRaw: foil, condition: 'NM', grade: '', paid: null, scryfallId: '', binder: '', notes: '' });
  }
  if (!rows.length) throw new Error("Couldn't find any cards in that. Try the app's CSV export.");
  // "(2XM) 117" style lines are MTG; "4/102" style are Pokémon.
  const mtgish = rows.filter(r => r.setCode && /\(/.test(text)).length, pokeish = rows.filter(r => r.total).length;
  const guess = mtgish > pokeish ? 'mtg' : pokeish > mtgish ? 'pokemon' : null;
  if (guess) rows.forEach(r => { r.game = guess; });
  return { source: 'Card list', sourceId: 'list', rows, needsGame: !guess };
}

/* ---------- find each card ---------- */

const norm = s => (s || '').toLowerCase().split(' // ')[0].replace(/[’']/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

async function resolveMtg(rows, progress) {
  const ident = r => r.scryfallId ? { id: r.scryfallId }
    : r.setCode && r.number ? { set: r.setCode.toLowerCase(), collector_number: String(r.number).replace(/^0+(?=\d)/, '') }
    : r.setCode ? { name: r.name.split(' // ')[0], set: r.setCode.toLowerCase() }
    : { name: r.name.split(' // ')[0] };
  const fits = (r, c) => {
    if (r.scryfallId) return c.id === r.scryfallId;
    const nameOk = norm(c.name) === norm(r.name) || norm(r.name) === norm(c.name.split(' // ')[1] || '');
    if (r.setCode && r.number) return c.setCode.toLowerCase() === r.setCode.toLowerCase() && String(c.number) === String(r.number).replace(/^0+(?=\d)/, '');
    if (r.setCode) return nameOk && c.setCode.toLowerCase() === r.setCode.toLowerCase();
    return nameOk;
  };
  // Pass 1: exact printing. Pass 2 (misses only): name + set. Pass 3: name only.
  const passes = [ident, r => (r.setCode ? { name: r.name.split(' // ')[0], set: r.setCode.toLowerCase() } : null), r => ({ name: r.name.split(' // ')[0] })];
  let todo = rows;
  for (const [p, make] of passes.entries()) {
    const ids = [], who = [];
    for (const r of todo) { const id = make(r); if (id) { ids.push(id); who.push(r); } }
    if (!ids.length) break;
    // Same identifier only needs asking once.
    const uniq = [...new Map(ids.map(i => [JSON.stringify(i), i])).values()];
    const { found } = await mtgCollection(uniq).catch(() => ({ found: [] }));
    for (const r of who) {
      const relaxed = p === 0 ? r : { ...r, scryfallId: '', number: null, setCode: p === 1 ? r.setCode : '' };
      const c = found.find(c => fits(relaxed, c));
      if (c) { r.card = c; r.loose = p > 0 && !!(r.setCode || r.number || r.scryfallId); }
    }
    todo = todo.filter(r => !r.card);
    progress?.(rows.length - todo.length);
  }
}

const tokens = s => (s || '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(t => t && !['the', 'and', 'of'].includes(t));
function setSim(theirs, ours) {
  const a = theirs.replace(/^(sv|swsh|sm|xy|bw|me)\d*[a-z]*\s*[:\-]\s*/i, '');
  const ot = tokens(ours), tt = new Set(tokens(a));
  const overlap = ot.length ? ot.filter(t => tt.has(t)).length / ot.length : 0;
  return Math.max(nameScore(a, ours), overlap * (ot.length && tt.size ? Math.min(1, 0.6 + 0.4 * ot.length / tt.size) : 1));
}

const pokeCache = new Map();
async function resolvePokemonRow(r) {
  const k = [r.name, r.number, r.total, r.setCode, r.setName].join('|').toLowerCase();
  if (!pokeCache.has(k)) pokeCache.set(k, findPokemon(r));
  const res = await pokeCache.get(k);
  if (res) Object.assign(r, res);
}

async function findPokemon(r) {
  const opts = r.number ? { number: r.number, setTotal: r.total || undefined, limit: 30 } : { limit: 40 };
  let cards = await searchPokemon(r.name, opts).catch(() => []);
  if (!cards.length && r.number) cards = await searchPokemon(r.name, { limit: 40 }).catch(() => []);
  if (!cards.length) return null;
  const setScore = c => {
    let s = 0;
    if (r.setCode && (c.setCode || '').toLowerCase() === r.setCode.toLowerCase()) s += 3;
    if (r.setCode && (c.setId || '').toLowerCase() === r.setCode.toLowerCase()) s += 3;
    if (r.setName) s += 3 * setSim(r.setName, c.set || '');
    if (r.total && c.setTotal === r.total) s += 1;
    if (r.number && String(c.number).replace(/^0+(?=\d)/, '') === String(r.number).replace(/^0+(?=\d)/, '')) s += 2;
    s += nameScore(r.name, c.name);
    return s;
  };
  const ranked = cards.map(c => ({ c, s: setScore(c) })).sort((a, b) => b.s - a.s);
  const best = ranked[0];
  // Sure when the set agreed, or there was only one card with this name and number.
  const sure = (r.setName || r.setCode) ? best.s >= 3.5 : (ranked.length === 1 || (r.number && best.s - (ranked[1]?.s ?? 0) >= 0.5));
  return { card: best.c, loose: !sure, options: ranked.slice(0, 6).map(x => x.c) };
}

async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}

// Finds every card. onProgress(done, total).
export async function resolveRows(rows, onProgress) {
  const total = rows.length;
  let done = 0;
  const tick = () => onProgress?.(done, total);
  const mtg = rows.filter(r => r.game === 'mtg');
  const poke = rows.filter(r => r.game === 'pokemon');
  if (mtg.length) await resolveMtg(mtg, n => { done = n; tick(); });
  done = mtg.length; tick();
  await pool(poke, 4, async r => { await resolvePokemonRow(r); done++; tick(); });
  return rows;
}

/* ---------- add to the binder ---------- */

export function finishFor(r) {
  const c = r.card;
  const have = new Set((c.variants || []).map(v => v.finish));
  let f = r.game === 'mtg' ? mtgFinish(r.finishRaw) : pokeFinish(r.finishRaw);
  if (f && (have.has(f) || !have.size)) return f;
  if (f === 'reverseHolofoil' || f === '1stEditionHolofoil') return f; // real printing, just no separate price yet
  return defaultFinish(c);
}

export function commit(rows, { binder = '' } = {}) {
  let n = 0;
  batch(() => {
    for (const r of rows) {
      if (!r.card || r.skip) continue;
      addItem(r.card, { qty: r.qty, finish: finishFor(r), condition: r.condition, grade: r.grade, paid: r.paid, binder: binder || r.binder || '', notes: r.notes || '' });
      n += r.qty;
    }
  });
  return n;
}
