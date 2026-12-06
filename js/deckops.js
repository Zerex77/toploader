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
