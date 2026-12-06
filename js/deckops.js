// Shared deck edits: add a card to a deck (builder, collection picker, card page) and save a deck record.
import { getRecord, putRecord, items, card as cached, unitValue } from './store.js';
import { mtgInfo, norm, isBasic } from './decklist.js';
import { withHistory } from './deckhistory.js';
import { autoRepublish } from './community.js';
import { mtgCollection } from './api/mtg.js';

export function saveDeckRecord(id, d) {
  const next = { ...withHistory(getRecord(id)?.data, d), updatedAt: new Date().toISOString() };
  putRecord('deck', next, id);
  autoRepublish(id, next);
  return next;
}

// Copies in the deck (not counting the maybeboard or sideboard).
export const countInDeck = (d, name) => d.cards.filter(c => norm(c.name) === norm(name) && c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);

// Price/type details for the deck's stats, from a full card object (search result or cache).
export function infoFor(game, c) {
  if (!c) return null;
  if (game === 'mtg') return c.variants ? mtgInfo(c) : null;
  const p = Math.min(...(c.variants || []).map(v => v.market).filter(v => v != null));
  return { name: c.name, price: isFinite(p) ? p : null, image: c.image, key: c.key, cat: c.category || null, pt: c.types?.[0] || null };
}

// The printing you own, so the deck shows your copy's art and price (MTG).
export function printFromItem(i) {
  const c = cached(i.key);
  const v = c?.variants?.find(x => x.finish === i.finish);
  return { key: i.key, id: i.cardId, setCode: i.setCode, number: i.number, image: i.image || c?.image, treat: c?.treat || [], finish: i.finish, finishLabel: v?.label || (i.finish === 'nonfoil' || i.finish === 'normal' ? 'Non-foil' : i.finish), price: v?.market ?? unitValue(i) ?? null };
}

// Returns { deck } with the card added, or { error } when it can't go in.
// opts: { board: 'main' | 'maybe', info, print }
export async function addToDeck(cur, name, { board = 'main', info = null, print = null } = {}) {
  const cards = cur.cards.map(c => ({ ...c }));
  if (board === 'maybe') {
    if (cards.some(c => c.board === 'maybe' && norm(c.name) === norm(name))) return { error: `${name} is already on the maybeboard` };
    cards.push({ qty: 1, name, board: 'maybe', ...(print ? { print } : {}) });
  } else {
    const ex = cards.find(c => c.board !== 'maybe' && c.board !== 'side' && norm(c.name) === norm(name));
    const single = cur.game === 'mtg' && cur.format === 'commander';
    const anyNumber = cur.priced?.[norm(name)]?.any || info?.any;
    if (ex && single && !isBasic(name) && !anyNumber) return { error: `${name} is already in the deck (Commander decks use one copy).` };
    if (ex) ex.qty += 1;
    else cards.push({ qty: 1, name, board: 'main', ...(print ? { print } : {}) });
    const mi = cards.findIndex(c => c.board === 'maybe' && norm(c.name) === norm(name));
    if (mi >= 0) cards.splice(mi, 1);
  }
  const priced = { ...(cur.priced || {}) };
  if (!priced[norm(name)]) {
    if (info) priced[norm(name)] = info;
    else if (cur.game === 'mtg') {
      const { found } = await mtgCollection([{ name: name.split(' // ')[0] }]).catch(() => ({ found: [] }));
      if (found[0]) priced[norm(name)] = mtgInfo(found[0]);
    }
  }
  return { deck: { ...cur, cards, priced } };
}

// Your collection for one game, one entry per card name. Picks the copy you own most of
// (then the most valuable) as the one to show and to use as the deck's printing.
export function ownedCards(game) {
  const by = new Map();
  for (const i of items()) {
    if (i.game !== game) continue;
    const k = norm(i.name);
    const e = by.get(k) || { name: i.name, qty: 0, items: [] };
    e.qty += i.qty || 1; e.items.push(i);
    by.set(k, e);
  }
  for (const e of by.values()) {
    e.best = [...e.items].sort((a, b) => (b.qty || 1) - (a.qty || 1) || (unitValue(b) ?? 0) - (unitValue(a) ?? 0))[0];
    e.card = cached(e.best.key) || e.items.map(i => cached(i.key)).find(Boolean) || null;
    e.value = Math.max(0, ...e.items.map(i => unitValue(i) ?? 0));
  }
  return [...by.values()];
}

// Fill in missing card details (types, colors) for owned MTG cards, so filters work. Cached afterwards.
export async function fillOwnedDetails(list, cacheCard) {
  const need = list.filter(e => !e.card?.type && e.best.cardId).slice(0, 300);
  if (!need.length) return false;
  const { found } = await mtgCollection(need.map(e => ({ id: e.best.cardId }))).catch(() => ({ found: [] }));
  for (const c of found) cacheCard(c);
  return found.length > 0;
}

// Open the Add cards sheet ("Your cards") right after a new deck opens.
let builderFor = null;
export const queueBuilder = id => { builderFor = id; };
export const takeBuilder = id => { if (builderFor !== id) return false; builderFor = null; return true; };

/* ---------- commander ---------- */

export const commanders = d => d.cards.filter(c => c.board === 'commander');

// Make a card the commander. mode 'replace' moves the old commander(s) into the deck; 'partner' adds a second one.
export function setCommander(d, name, { from = 'main', mode = 'replace' } = {}) {
  let cards = d.cards.map(c => ({ ...c }));
  if (mode === 'replace') cards = cards.map(c => (c.board === 'commander' ? { ...c, board: 'main' } : c));
  const i = cards.findIndex(c => c.name === name && (c.board || 'main') === from);
  const src = i >= 0 ? cards[i] : { name, qty: 1 };
  if (i >= 0) { if (src.qty > 1) src.qty -= 1; else cards.splice(i, 1); }
  const { qty: _q, tags: _t, ...rest } = src;
  cards.unshift({ ...rest, qty: 1, board: 'commander' });
  // Merge duplicate main-deck lines created by moving the old commander back.
  const merged = [];
  for (const c of cards) {
    const ex = merged.find(m => m.board === c.board && m.name === c.name && c.board !== 'commander');
    if (ex) ex.qty += c.qty; else merged.push(c);
  }
  const cmds = merged.filter(c => c.board === 'commander');
  // The deck box and deck list show the commander's art.
  const lead = cmds[cmds.length - 1] && mode === 'partner' ? cmds.find(c => c.name !== name) || cmds[0] : cmds[0];
  const art = lead && (lead.print?.image || d.priced?.[norm(lead.name)]?.image);
  return { ...d, cards: merged, commander: lead?.name || cmds[0]?.name || '', format: d.game === 'mtg' ? 'commander' : d.format, ...(art ? { image: art } : {}) };
}

export function unsetCommander(d, name) {
  const cards = d.cards.map(c => (c.board === 'commander' && c.name === name ? { ...c, board: 'main' } : { ...c }));
  const cmds = cards.filter(c => c.board === 'commander');
  return { ...d, cards, commander: cmds[0]?.name || '' };
}

/* ---------- basic lands ---------- */

export const BASIC_LANDS = [['W', 'Plains'], ['U', 'Island'], ['B', 'Swamp'], ['R', 'Mountain'], ['G', 'Forest'], ['C', 'Wastes']];
export const basicImage = name => `https://api.scryfall.com/cards/named?format=image&version=small&exact=${encodeURIComponent(name)}`;

// Colors the deck plays: the commander's color identity, else every color its cards use.
export function deckColors(d) {
  const ci = s => d.priced?.[norm(s.name)]?.ci || [];
  const cmd = commanders(d);
  const src = cmd.length ? cmd : d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side');
  const set = new Set(src.flatMap(ci));
  const list = ['W', 'U', 'B', 'R', 'G'].filter(c => set.has(c));
  return cmd.length && !list.length ? ['C'] : list;
}

// How much each color is used by the deck's nonland cards (for splitting lands).
export function colorWeights(d, colors) {
  const w = Object.fromEntries(colors.map(c => [c, 0]));
  for (const c of d.cards) {
    if (c.board === 'maybe' || c.board === 'side' || isBasic(c.name)) continue;
    const info = d.priced?.[norm(c.name)];
    if (!info || /Land/.test(info.t || '')) continue;
    for (const k of info.ci || []) if (k in w) w[k] += c.qty;
  }
  if (!Object.values(w).some(Boolean)) for (const k of colors) w[k] = 1;
  return w;
}

// Split n lands across colors by weight (largest remainder), each played color getting at least one.
export function splitLands(n, weights) {
  const keys = Object.keys(weights).filter(k => weights[k] > 0);
  if (!keys.length || n <= 0) return {};
  const total = keys.reduce((t, k) => t + weights[k], 0);
  const out = {}, rem = [];
  let used = 0;
  for (const k of keys) { const x = n * weights[k] / total; out[k] = Math.floor(x); used += out[k]; rem.push([k, x - out[k]]); }
  rem.sort((a, b) => b[1] - a[1]);
  for (let i = 0; used < n; i++, used++) out[rem[i % rem.length][0]]++;
  for (const k of keys) if (!out[k] && n >= keys.length) { const big = Object.keys(out).sort((a, b) => out[b] - out[a])[0]; out[big]--; out[k] = 1; }
  return out;
}

// Set how many of a basic land the main deck has.
export function setBasic(d, name, qty) {
  const cards = d.cards.map(c => ({ ...c }));
  const i = cards.findIndex(c => c.board !== 'maybe' && c.board !== 'side' && c.board !== 'commander' && c.name.toLowerCase() === name.toLowerCase());
  if (qty <= 0) { if (i >= 0) cards.splice(i, 1); }
  else if (i >= 0) cards[i].qty = qty;
  else cards.push({ qty, name, board: 'main' });
  return { ...d, cards };
}
