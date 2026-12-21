// Recognise a card from its picture: fingerprint the camera crop (js/cardhash.js) and find the
// closest card among every Magic and Pokémon card. The fingerprint index is built weekly on GitHub
// (tools/build-index.mjs), downloaded once (a few MB) and kept on the device, so matching works in
// a couple of milliseconds with no text reading.
import { cardHash, nearest } from './cardhash.js';
import { findCards, extractCard } from './detect.js';
import { mtgCollection } from './api/mtg.js';
import { pokemonByIds } from './api/pokemon.js';

const RAW = 'https://raw.githubusercontent.com/Zerex77/toploader';
const DB = 'toploader-index', STORE = 'files';
const loaded = {};            // game -> { hash: Uint32Array, ids: string[] }
const loading = {};
let manifest = null;

/* ---------- tiny IndexedDB key/value store ---------- */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise(res => { const t = db.transaction(STORE).objectStore(STORE).get(key); t.onsuccess = () => res(t.result); t.onerror = () => res(undefined); });
}
async function idbPut(key, val) {
  const db = await idb();
  return new Promise(res => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(val, key); t.oncomplete = () => res(); t.onerror = () => res(); });
}

async function getManifest() {
  if (manifest) return manifest;
  try {
    const r = await fetch(`${RAW}/card-index/manifest.json?t=${Math.floor(Date.now() / 36e5)}`, { cache: 'no-store' });
    if (r.ok) manifest = await r.json();
  } catch { /* offline: use what's stored */ }
  return manifest;
}

const hexId = (b, k) => {
  let s = '';
  for (let i = 0; i < 16; i++) s += b[k * 16 + i].toString(16).padStart(2, '0');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

// Load a game's index: stored copy first, refreshed in the background when a newer one is out.
export function loadIndex(game) {
  if (loaded[game]) return Promise.resolve(loaded[game]);
  if (loading[game]) return loading[game];
  loading[game] = (async () => {
    const stored = await idbGet(game).catch(() => null);
    const m = await getManifest();
    let rec = stored;
    if (m && (!stored || stored.data !== m.data)) {
      try {
        const get = async (f, type) => { const r = await fetch(`${RAW}/${m.data}/${f}`); if (!r.ok) throw new Error(f + ' ' + r.status); return type === 'json' ? r.json() : r.arrayBuffer(); };
        const hash = await get(`${game}.hash`);
        const ids = game === 'mtg' ? await get('mtg.ids') : await get('pokemon.ids.json', 'json');
        rec = { data: m.data, built: m.built, hash, ids };
        idbPut(game, rec);
      } catch (e) { console.warn('Card index download failed', e); }
    }
    if (!rec) throw new Error('Card index not available');
    const hash = new Uint32Array(rec.hash);
    const ids = game === 'mtg' ? (() => { const b = new Uint8Array(rec.ids); return Array.from({ length: b.length / 16 }, (_, k) => hexId(b, k)); })() : rec.ids;
    loaded[game] = { hash, ids, built: rec.built };
    return loaded[game];
  })().finally(() => { loading[game] = null; });
  return loading[game];
}

export const indexReady = game => !!loaded[game];

// Fingerprint a straightened card picture (canvas, upright, corner to corner).
export function fingerprintCanvas(canvas, game) {
  const w = 252, h = 352;            // plenty for 32×32 areas; keeps getImageData cheap
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, w, h);
  return cardHash(g.getImageData(0, 0, w, h).data, w, h, game);
}

// Closest cards to a scan: [{ id, d }] best first (d: 0 = identical … 128).
export async function pictureCandidates(canvas, game, top = 8) {
  const idx = loaded[game] || await loadIndex(game);
  const probe = fingerprintCanvas(canvas, game);
  return nearest(idx.hash, probe, top).map(n => ({ id: idx.ids[n.i], d: n.d, full: n.full, art: n.art }));
}

// Accept a picture match automatically at or under this distance (bits out of 128). Tuned on
// 1,400 simulated phone photos (tilt, blur, glare, dim light, busy backgrounds): at 22, 93–98% of
// scans are accepted and 93–99% of those are the right card; the rest get a short pick list.
export const MATCH = 22, SAME_ART = 6, MAYBE = 34;

// Recognise a card from a camera frame (or photo) by its picture.
// source: canvas/video/image; region: where to look (source pixels); guess: optional detection.
// Returns { candidates: [card…], confident, card (straightened canvas), dist } or null.
export async function recognizeByPicture(source, region, game, { guess = null } = {}) {
  const m = await locateAndMatch(source, region, game, { guess });
  if (!m || !m.near.length || m.near[0].d > MAYBE) return null;
  const near = m.near;
  // Same-art printings can be many (reprints, promos): fetch enough of them to choose between.
  const ids = near.filter((n, k) => k < 6 || n.d <= near[0].d + SAME_ART).slice(0, 12).map(n => n.id);
  const cards = game === 'mtg'
    ? (await mtgCollection(ids.map(id => ({ id })))).found
    : await pokemonByIds(ids);
  const byId = new Map(cards.map(c => [c.id || String(c.key || '').split(':')[1], c]));
  const candidates = ids.map(id => byId.get(id)).filter(Boolean);
  if (!candidates.length) return null;
  return { candidates, confident: near[0].d <= MATCH, sameArt: near.filter(n => n.d <= near[0].d + SAME_ART).length, dist: near[0].d, card: m.card, det: m.det };
}

// Find the card in a camera frame by trying likely crops and keeping the one that best matches a
// real card. A wrong crop (the art box, a sleeve edge) never looks like any card; the right one does.
// region: where to look (video pixels). guess: an optional detection to include (from the live preview).
// Returns { near, det, card } (card: straightened canvas of the winning crop) or null.
export async function locateAndMatch(source, region, game, { guess = null } = {}) {
  const idx = loaded[game] || await loadIndex(game);
  const W = 126, H = 176;               // small is plenty for 32×32 areas, and fast
  const c = document.createElement('canvas');
  const g = c.getContext('2d', { willReadFrequently: true });
  const test = det => {
    extractCard(source, det, c, W, H);
    const near = nearest(idx.hash, cardHash(g.getImageData(0, 0, W, H).data, W, H, game), 12);
    return near[0] ? { det, near, d: near[0].d } : null;
  };
  let best = null;
  const keep = r => { if (r && (!best || r.d < best.d)) best = r; };
  // 1. What the edge detector thinks is the card.
  const found = findCards(source, region, { keep: 4 });
  if (guess) found.unshift(guess);
  for (const det of found.slice(0, 8)) keep(test(det));
  // 2. A grid of sizes and positions around the guide frame (cards whose edges don't stand out,
  //    or where the detector locked onto the art box or text box).
  if (!best || best.d > 14) {
    const fw = region.w / 1.14, fh = region.h / 1.14, cx = region.w / 2, cy = region.h / 2;
    const ang = found[0]?.angle || 0, fill = found[0]?.fill || [0, 0, 0];
    for (const sc of [0.74, 0.82, 0.9, 0.98, 1.05]) for (const oy of [-0.06, 0, 0.06]) for (const ox of [-0.06, 0, 0.06]) {
      const w = fw * sc, h = fh * sc;
      keep(test({ score: 0, angle: ang, fill, region, rect: { x: cx - w / 2 + ox * fw, y: cy - h / 2 + oy * fh, w, h } }));
    }
  }
  if (!best) return null;
  // 3. Refine the winner: small moves and size changes, twice, getting finer.
  for (const step of [0.03, 0.012]) {
    const r0 = best.det.rect;
    for (const [dx, dy, ds] of [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1.5], [0, 0, 1.5]]) {
      const w = r0.w * (1 + ds * step), h = r0.h * (1 + ds * step);
      keep(test({ ...best.det, rect: { x: r0.x + r0.w * dx * step - (w - r0.w) / 2, y: r0.y + r0.h * dy * step - (h - r0.h) / 2, w, h } }));
    }
  }
  const card = extractCard(source, best.det);
  return { near: best.near.map(n => ({ id: idx.ids[n.i], d: n.d, full: n.full, art: n.art })), det: best.det, card };
}

// Tests: use an index that's already in memory.
export function setIndex(game, hash, ids) { loaded[game] = { hash, ids, built: 'test' }; }
