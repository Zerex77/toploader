// Set completion data: which sets you collect, every card in a set, what you own of it.
import { items, records, putRecord, deleteRecord, state, save, addWant, batch } from './store.js';
import { pokemonSetList, pokemonSetCards, pokemonSetBriefs } from './api/pokemon.js';
import { mtgSets, mtgSetCards } from './api/mtg.js';
import { gameOn } from './config.js';

export const setKey = (game, id) => `${game}:${String(id).toLowerCase()}`;

// Which set an owned item belongs to.
export function itemSetId(i) {
  if (i.game === 'mtg') return (i.setCode || '').toLowerCase();
  return (state.cards[i.key]?.setId || String(i.cardId || '').replace(/-[^-]+$/, '')).toLowerCase();
}

let mtgList = null;
export async function setDirectory(game) {
  if (game === 'pokemon') return pokemonSetList();
  if (!mtgList) mtgList = mtgSets().then(list => list.filter(x => !x.digital && x.card_count > 0).map(x => ({
    id: x.code, name: x.name, official: x.printed_size || x.card_count, total: x.card_count, symbol: x.icon_svg_uri, released: x.released_at, type: x.set_type,
  }))).catch(e => { mtgList = null; throw e; });
  return mtgList;
}

export const tracked = () => records('set').map(r => r.data).filter(t => gameOn(t.game));
export const isTracked = (game, id) => tracked().some(t => t.key === setKey(game, id));
export function toggleTrack(game, info) {
  const k = setKey(game, info.id);
  const cur = records('set').find(r => r.data.key === k);
  if (cur) deleteRecord(cur.id);
  else putRecord('set', { key: k, game, setId: String(info.id).toLowerCase(), name: info.name, addedAt: new Date().toISOString() });
}

// Owned items grouped by set key.
export function ownedBySet() {
  const m = new Map();
  for (const i of items()) {
    const k = setKey(i.game, itemSetId(i));
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(i);
  }
  return m;
}

const compact = c => ({ key: c.key, id: c.id, game: c.game, name: c.name, number: c.number, rarity: c.rarity, image: c.image, set: c.set, setCode: c.setCode, setId: c.setId,
  variants: (c.variants || []).map(v => ({ finish: v.finish, label: v.label, market: v.market })) });

// A set's card list for laying out the binder: the full cached set if we have it, else a quick
// list without prices (kept a week).
export async function loadSetLite(game, id) {
  const k = setKey(game, id);
  const full = state.setCache?.[k];
  if (full) return full;
  const lite = (state.setLite ||= {});
  const hit = lite[k];
  if (hit && Date.now() - new Date(hit.at).getTime() < 7 * 864e5) return hit;
  if (game !== 'pokemon') return null;
  const data = await pokemonSetBriefs(id);
  if (!data) return null;
  lite[k] = { at: new Date().toISOString(), set: data.set, cards: data.cards };
  save();
  return lite[k];
}
export const cachedSetLite = (game, id) => state.setCache?.[setKey(game, id)] || state.setLite?.[setKey(game, id)] || null;

// Full card list for a set, cached for 3 days.
export async function loadSet(game, id, onProgress, { force = false } = {}) {
  const k = setKey(game, id);
  const cache = (state.setCache ||= {});
  const hit = cache[k];
  if (hit && !force && Date.now() - new Date(hit.at).getTime() < 3 * 864e5) return hit;
  let data;
  if (game === 'pokemon') data = await pokemonSetCards(id, onProgress);
  else {
    const dir = await setDirectory('mtg');
    const info = dir.find(x => x.id === String(id).toLowerCase());
    const cards = await mtgSetCards(id, onProgress);
    data = { set: { id: String(id).toLowerCase(), game, name: info?.name || cards[0]?.set || id, official: info?.official, total: info?.total || cards.length, symbol: info?.symbol, released: info?.released }, cards };
  }
  if (!data) return null;
  const entry = { at: new Date().toISOString(), set: data.set, cards: data.cards.map(compact) };
  cache[k] = entry;
  save();
  return entry;
}

const numOf = n => parseInt(String(n).replace(/^\D+/, ''), 10);
// In "set" mode only the numbered cards count (no secret rares above the printed total).
export function inMode(c, set, mode) {
  if (mode !== 'set' || !set.official) return true;
  const n = numOf(c.number);
  return /^\d+$/.test(String(c.number)) && n >= 1 && n <= set.official;
}

// Progress for a set in a mode: 'set' | 'full' | 'master'.
export function progress(entry, mode) {
  const own = new Map();
  for (const i of items()) {
    if (!own.has(i.key)) own.set(i.key, new Map());
    const f = own.get(i.key);
    f.set(i.finish, (f.get(i.finish) || 0) + (i.qty || 1));
  }
  const slots = [];
  for (const c of entry.cards) {
    if (!inMode(c, entry.set, mode)) continue;
    const fins = own.get(c.key);
    if (mode === 'master') {
      const vs = c.variants.length ? c.variants : [{ finish: 'normal', market: null }];
      for (const v of vs) slots.push({ c, finish: v.finish, owned: !!fins?.get(v.finish), price: v.market });
    } else {
      const ps = c.variants.map(v => v.market).filter(v => v != null);
      slots.push({ c, finish: null, owned: !!fins, price: ps.length ? Math.min(...ps) : null });
    }
  }
  const have = slots.filter(s => s.owned).length;
  const missing = slots.filter(s => !s.owned);
  return {
    slots, have, total: slots.length, pct: slots.length ? have / slots.length : 0,
    cost: missing.reduce((t, s) => t + (s.price ?? 0), 0), unpriced: missing.filter(s => s.price == null).length, missing,
  };
}

export function wantMissing(missing, set) {
  batch(() => { for (const s of missing) addWant({ ...s.c, cardId: s.c.id }, { finish: s.finish, source: `set:${set.name}` }); });
}
