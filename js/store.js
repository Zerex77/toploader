// Local-first data store with Supabase sync.
// Everything the user owns is a "record": {id, kind, data, updatedAt, deleted}.
//   kind 'item' → a card in the collection
//   kind 'deck' → a saved deck
//   kind 'snap' → a daily portfolio value snapshot (id = snap-YYYY-MM-DD)
//   kind 'sealed' → sealed product (booster box, ETB…) with a value you enter
// Records sync to the `toploader_records` table. Card data/prices are a local cache.
import { gameOn } from './config.js';
import { getClient, getUser } from './supa.js';
import { uid, today } from './ui.js';

const KEY = 'toploader:v1';
const listeners = new Set();

const blank = () => ({ records: {}, cards: {}, hist: {}, meta: { lastPull: null, lastRefresh: null, alertsSeen: {} }, settings: { game: 'all', sort: 'recent', view: 'grid' } });

// Saved in IndexedDB (hundreds of MB available) instead of localStorage (about 5 MB),
// so big imported collections fit. init() must finish before the app renders.
export const state = blank();

const DB_NAME = 'toploader', DB_STORE = 'kv';
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(DB_STORE, mode);
    const r = fn(tx.objectStore(DB_STORE));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
let useIdb = typeof indexedDB !== 'undefined';

export async function init() {
  let data = null, fromLocal = false;
  if (useIdb) {
    try { data = await idb('readonly', st => st.get(KEY)); } catch (e) { console.warn('IndexedDB unavailable', e); useIdb = false; }
  }
  if (!data) {
    try { const raw = localStorage.getItem(KEY); if (raw) { data = JSON.parse(raw); fromLocal = true; } } catch {}
  }
  if (data) Object.assign(state, blank(), data, { settings: { ...blank().settings, ...(data.settings || {}) } });
  if (fromLocal && useIdb) {
    // One-time move out of localStorage.
    try { await idb('readwrite', st => st.put(JSON.parse(JSON.stringify(state)), KEY)); localStorage.removeItem(KEY); } catch (e) { console.warn(e); }
  }
  navigator.storage?.persist?.().catch(() => {});
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

let saveTimer;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}

function flush() {
  clearTimeout(saveTimer);
  if (useIdb) {
    idb('readwrite', st => st.put(state, KEY)).catch(e => { console.error('Save failed', e); });
    return;
  }
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {
    // Storage full: drop cached data for cards you don't own and retry once.
    for (const k of Object.keys(state.cards)) if (!isOwned(k) && !isWanted(k)) delete state.cards[k];
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { console.error('Storage full', e); }
  }
}

export function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }
let quiet = 0;
export function emit(what = 'change') { if (!quiet) listeners.forEach(fn => fn(what)); }

// Run many writes (e.g. a 2,000-card import) with one re-render and one sync at the end.
// After deleting the account: keep this phone's cards but treat them as never uploaded.
export function markAllDirty() {
  for (const r of Object.values(state.records)) r.dirty = true;
  save();
}
// Remove everything stored on this device.
export function clearLocal() {
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, blank());
  flush();
  emit();
}

export function batch(fn) {
  quiet++;
  try { return fn(); } finally { quiet--; if (!quiet) { save(); emit(); schedulePush(); } }
}

/* ---------- records ---------- */

export function records(kind) {
  return Object.values(state.records).filter(r => r.kind === kind && !r.deleted);
}

export function getRecord(id) {
  const r = state.records[id];
  return r && !r.deleted ? r : null;
}

export function putRecord(kind, data, id = data.id || uid()) {
  const rec = { id, kind, data: { ...data, id }, updatedAt: new Date().toISOString(), deleted: false, dirty: true };
  state.records[id] = rec;
  save(); emit(); schedulePush();
  return rec;
}

// Put a deleted record back (Undo).
export function restoreRecord(id) {
  const r = state.records[id];
  if (!r) return;
  r.deleted = false; r.dirty = true; r.updatedAt = new Date().toISOString();
  save(); emit(); schedulePush();
}

export function deleteRecord(id) {
  const r = state.records[id];
  if (!r) return;
  r.deleted = true; r.dirty = true; r.updatedAt = new Date().toISOString();
  save(); emit(); schedulePush();
}

/* ---------- collection helpers ---------- */

// Only games the app currently shows (hidden games' records stay saved and synced).
const shown = d => gameOn(d.game || 'mtg');
export const items = () => records('item').map(r => r.data).filter(shown);
export const decks = () => records('deck').map(r => r.data).filter(shown);
export const isOwned = key => items().some(i => i.key === key);
export const wants = () => records('want').map(r => r.data).filter(shown);
// Every game's cards (price refresh keeps both sides current).
export const allItems = () => records('item').map(r => r.data);
export const allWants = () => records('want').map(r => r.data);
export const wantFor = key => wants().find(w => w.key === key) || null;
export const isWanted = key => !!wantFor(key);

export function addItem(card, opts = {}) {
  // Merge with an identical existing entry (same printing, finish, condition, grade, binder).
  const finish = opts.finish || defaultFinish(card);
  const match = items().find(i => i.key === card.key && i.finish === finish && (i.condition || 'NM') === (opts.condition || 'NM') && (i.grade || '') === (opts.grade || '') && (i.binder || '') === (opts.binder || '')
    && (i.lang || '') === (opts.lang || '') && !!i.signed === !!opts.signed && !!i.altered === !!opts.altered);
  cacheCard(card);
  if (match) return putRecord('item', { ...match, qty: (match.qty || 1) + (opts.qty || 1), ...(opts.trade ? { trade: true } : {}) }, match.id);
  return putRecord('item', {
    key: card.key, game: card.game, cardId: card.id, name: card.name, set: card.set, setCode: card.setCode,
    number: card.number, rarity: card.rarity, image: card.image, finish,
    condition: opts.condition || 'NM', grade: opts.grade || '', qty: opts.qty || 1,
    paid: opts.paid ?? null, value: opts.value ?? null, binder: opts.binder || '', notes: opts.notes || '',
    ...(opts.trade ? { trade: true } : {}), ...(opts.lang ? { lang: opts.lang } : {}), ...(opts.signed ? { signed: true } : {}), ...(opts.altered ? { altered: true } : {}),
    addedAt: new Date().toISOString(),
  });
}

/* ---------- wishlist ---------- */

// Want a card, optionally with a target price that triggers an alert.
export function addWant(c, { finish = null, target = null, note = '', source = '' } = {}) {
  if (c.variants) cacheCard(c);
  const cur = wantFor(c.key);
  const data = {
    ...(cur || {}), key: c.key, game: c.game, cardId: c.cardId || c.id || c.key.split(':').slice(1).join(':'), name: c.name,
    set: c.set || cur?.set || '', number: c.number || cur?.number || '', image: c.image || cur?.image || '',
    finish: finish ?? cur?.finish ?? null, target: target ?? cur?.target ?? null, note: note || cur?.note || '',
    source: source || cur?.source || '', addedAt: cur?.addedAt || new Date().toISOString(),
  };
  return putRecord('want', data, cur?.id);
}
export function removeWant(key) { const w = wantFor(key); if (w) deleteRecord(w.id); }

// Current price of a wanted card (its chosen finish, else the cheapest priced finish).
export function wantPrice(w) {
  const c = card(w.key);
  if (!c?.variants?.length) return null;
  if (w.finish) return priceFor(c, w.finish);
  const ps = c.variants.map(v => v.market).filter(v => v != null);
  return ps.length ? Math.min(...ps) : null;
}

// Wanted cards at or under their target price that haven't been dismissed at this price.
export function priceAlerts() {
  const seen = state.meta.alertsSeen || {};
  return wants().filter(w => w.target != null).map(w => ({ w, price: wantPrice(w) }))
    .filter(({ w, price }) => price != null && price <= w.target && !(seen[w.key] != null && price >= seen[w.key]));
}
export function dismissAlert(key, price) {
  (state.meta.alertsSeen ||= {})[key] = price;
  save(); emit();
}

export function defaultFinish(card) {
  return card.variants?.find(v => v.market != null)?.finish || card.variants?.[0]?.finish || 'normal';
}

/* ---------- card cache & pricing ---------- */

export function cacheCard(card) {
  state.cards[card.key] = { ...card, fetchedAt: new Date().toISOString() };
  recordPrice(card);
  save();
}

export function card(key) { return state.cards[key] || null; }

export function priceFor(cardObj, finish) {
  if (!cardObj?.variants?.length) return null;
  const v = cardObj.variants.find(x => x.finish === finish) || cardObj.variants.find(x => x.market != null);
  return v?.market ?? null;
}

// Market prices are for near-mint copies. Played copies sell for less; these are the usual
// TCGplayer-style discounts, used as an estimate when no manual value is set.
export const COND_MULT = { NM: 1, LP: 0.85, MP: 0.7, HP: 0.5, DMG: 0.35 };
export function condPrice(nm, condition) {
  if (nm == null) return null;
  return +(nm * (COND_MULT[condition || 'NM'] ?? 1)).toFixed(2);
}

// Unit value of an owned item: manual value wins (useful for graded slabs), else market price
// adjusted for condition. Graded cards without a manual value use the raw near-mint price.
export function unitValue(item) {
  if (item.value != null && item.value !== '') return Number(item.value);
  const nm = priceFor(card(item.key), item.finish);
  return item.grade ? nm : condPrice(nm, item.condition);
}
export const itemTotal = item => (unitValue(item) ?? 0) * (item.qty || 1);

function recordPrice(c) {
  const p = c.variants?.find(v => v.market != null);
  if (!p) return;
  const h = state.hist[c.key] || (state.hist[c.key] = {});
  for (const v of c.variants) if (v.market != null) h[`${today()}|${v.finish}`] = v.market;
  // keep ~400 points per card
  const ks = Object.keys(h);
  if (ks.length > 400) ks.sort().slice(0, ks.length - 400).forEach(k => delete h[k]);
}

// Local price history for one card+finish → [{d, v}]
export function localHistory(key, finish) {
  const h = state.hist[key] || {};
  return Object.entries(h)
    .filter(([k]) => k.endsWith('|' + finish))
    .map(([k, v]) => ({ d: k.split('|')[0], v }))
    .sort((a, b) => a.d.localeCompare(b.d));
}

export function portfolio() {
  const its = items();
  let total = 0, poke = 0, mtg = 0, cost = 0, count = 0, priced = 0;
  for (const i of its) {
    const t = itemTotal(i);
    total += t; count += i.qty || 1;
    if (unitValue(i) != null) priced += i.qty || 1;
    if (i.game === 'pokemon') poke += t; else mtg += t;
    if (i.paid != null && i.paid !== '') cost += Number(i.paid) * (i.qty || 1);
  }
  // Sealed product you're tracking counts toward the total at the value you entered.
  let sealed = 0;
  for (const x of records('sealed').map(r => r.data).filter(x => gameOn(x.game))) {
    sealed += (x.value ?? x.paid ?? 0) * (x.qty || 1);
    if (x.paid != null) cost += Number(x.paid) * (x.qty || 1);
  }
  total += sealed;
  return { total, poke, mtg, cost, count, priced, unique: its.length, sealed };
}

// One snapshot per day of total value → powers the portfolio chart.
export function snapshotPortfolio() {
  const p = portfolio();
  if (!p.count) return;
  const id = 'snap-' + today();
  const prev = getRecord(id);
  if (prev && Math.abs((prev.data.total || 0) - p.total) < 0.01) return;
  putRecord('snap', { day: today(), total: +p.total.toFixed(2), poke: +p.poke.toFixed(2), mtg: +p.mtg.toFixed(2), count: p.count }, id);
}

export const snaps = () => records('snap').map(r => r.data).sort((a, b) => a.day.localeCompare(b.day));

/* ---------- export / import ---------- */

export function exportJSON() {
  return JSON.stringify({ app: 'toploader', version: 1, exportedAt: new Date().toISOString(), records: Object.values(state.records).filter(r => !r.deleted).map(({ dirty, ...r }) => r), cards: state.cards }, null, 1);
}

export function importJSON(text) {
  const data = JSON.parse(text);
  if (data.app !== 'toploader') throw new Error('Not a Toploader backup');
  let n = 0;
  for (const r of data.records || []) {
    const cur = state.records[r.id];
    if (!cur || cur.updatedAt < r.updatedAt) { state.records[r.id] = { ...r, dirty: true }; n++; }
  }
  Object.assign(state.cards, data.cards || {});
  save(); emit(); schedulePush();
  return n;
}

/* ---------- cloud sync ---------- */

export const sync = { status: 'off', user: null, error: null };
let pushTimer;

function setStatus(s, err = null) { sync.status = s; sync.error = err; emit('sync'); }

function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => push().catch(() => {}), 1200);
}

export async function push() {
  const user = sync.user;
  const sb = user && await getClient();
  if (!sb) return;
  const dirty = Object.values(state.records).filter(r => r.dirty);
  if (!dirty.length) return;
  setStatus('busy');
  for (let i = 0; i < dirty.length; i += 400) {
    const rows = dirty.slice(i, i + 400).map(r => ({ id: r.id, user_id: user.id, kind: r.kind, data: r.data, updated_at: r.updatedAt, deleted: r.deleted }));
    const { error } = await sb.from('toploader_records').upsert(rows, { onConflict: 'user_id,id' });
    if (error) { setStatus('err', error.message); throw error; }
  }
  dirty.forEach(r => { r.dirty = false; });
  save();
  setStatus('ok');
}

export async function pull() {
  const user = sync.user;
  const sb = user && await getClient();
  if (!sb) return 0;
  setStatus('busy');
  // synced_at is set by the server on every write, so edits made offline on another
  // device (with an older client timestamp) are still picked up.
  let changed = 0, from = 0, newest = state.meta.lastPull;
  const since = state.meta.lastPull;
  for (;;) {
    let q = sb.from('toploader_records').select('id,kind,data,updated_at,deleted,synced_at').eq('user_id', user.id).order('synced_at').range(from, from + 999);
    if (since) q = q.gt('synced_at', since);
    const { data, error } = await q;
    if (error) { setStatus('err', error.message); throw error; }
    for (const row of data) {
      if (!newest || row.synced_at > newest) newest = row.synced_at;
      const cur = state.records[row.id];
      if (!cur || (!cur.dirty && cur.updatedAt !== row.updated_at) || (cur.dirty && cur.updatedAt < row.updated_at)) {
        state.records[row.id] = { id: row.id, kind: row.kind, data: row.data, updatedAt: row.updated_at, deleted: row.deleted, dirty: false };
        changed++;
      }
    }
    if (data.length < 1000) break;
    from += 1000;
  }
  state.meta.lastPull = newest;
  save();
  if (changed) emit();
  setStatus('ok');
  return changed;
}

export async function startSync(user) {
  sync.user = user;
  if (!user) { setStatus('off'); return; }
  // A different account on this device: start that account from its own cloud data.
  if (state.meta.userId && state.meta.userId !== user.id) {
    state.records = {}; state.meta.lastPull = null;
  }
  // First sign-in on a device that already has local cards: keep them and upload them.
  if (!state.meta.userId) Object.values(state.records).forEach(r => { r.dirty = true; });
  state.meta.userId = user.id;
  save();
  try { await pull(); await push(); } catch (e) { console.error(e); }
}

export async function initSync() {
  const user = await getUser().catch(() => null);
  await startSync(user);
  window.addEventListener('focus', () => { if (sync.user) pull().catch(() => {}); });
  window.addEventListener('online', () => { if (sync.user) push().then(pull).catch(() => {}); });
}

/* ---------- shared price history (server) ---------- */

export async function serverHistory(key) {
  const sb = await getClient();
  if (!sb) return [];
  const { data, error } = await sb.from('toploader_prices').select('day,finish,price').eq('card_key', key).order('day').limit(1000);
  if (error) return [];
  return data;
}

// Shared price history is written by the server's daily job only (signed-in users can't write prices).
export async function shareTodayPrices() {}

// Prices stay in the background unless you turn them up in Settings: Toploader is about the
// collection and the game, not the portfolio.
export const showPrices = () => state.settings.prices === true;
