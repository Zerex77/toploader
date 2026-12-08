// Builds the card picture index the scanner matches against (see js/cardhash.js).
// Runs in GitHub Actions (.github/workflows/card-index.yml): downloads every Magic card image
// (Scryfall) and every Pokémon card image (TCGdex), fingerprints each one, and writes:
//   out/mtg.hash      Uint32 little-endian, 4 words per card
//   out/mtg.ids       16 bytes per card (Scryfall id, binary)
//   out/pokemon.hash  same layout
//   out/pokemon.ids.json  ["sv3-123", …]
//   out/cache.json    id → fingerprint, so next week only new cards are downloaded
//   sample/           a few hundred card images for the accuracy test
// Usage: node build-index.mjs <previous cache.json or ''> <out dir> <sample dir>
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { cardHash } from './cardhash.mjs';

const [, , cachePath, outDir = 'out', sampleDir = 'sample'] = process.argv;
const UA = 'ToploaderIndex/1.0 (card collection app; github.com/Zerex77/toploader)';
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(sampleDir, { recursive: true });
const cache = cachePath && fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
const newCache = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url) {
  for (let a = 0; a < 4; a++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (r.ok) return r.json();
    await sleep(2000 * (a + 1));
  }
  throw new Error('Failed ' + url);
}

async function fingerprint(url, game, keepAs) {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.status === 404) return null;
      if (!r.ok) { await sleep(1500 * (a + 1)); continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      if (keepAs) fs.writeFileSync(keepAs, buf);
      const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return cardHash(data, info.width, info.height, game);
    } catch { await sleep(1000 * (a + 1)); }
  }
  return null;
}

// Run jobs with limited concurrency, logging progress.
async function pool(items, n, fn, label) {
  let i = 0, done = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const k = i++;
      await fn(items[k], k);
      if (++done % 2000 === 0) console.log(`${label}: ${done}/${items.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
  }));
}

// Pick a spread-out sample for the accuracy test.
const sampleSet = (list, n) => new Set(list.filter((_, k) => k % Math.max(1, Math.floor(list.length / n)) === 0).slice(0, n).map(x => x.id));

/* ---------- Magic ---------- */
async function buildMtg() {
  const list = await getJson('https://api.scryfall.com/bulk-data');
  const items = list.data || list.bulk_data || (Array.isArray(list) ? list : []);
  const meta = items.find(b => b.type === 'default_cards') || items.find(b => /default/.test(b.type || b.name || ''));
  const keys = meta ? Object.keys(meta).filter(k => /download/.test(k) && typeof meta[k] === 'string') : [];
  console.log('Scryfall bulk', meta?.updated_at, 'download fields:', keys.join(', '));
  const jsonl = meta && (meta.jsonl_download_uri || keys.map(k => meta[k]).find(u => /\.jsonl/.test(u)));
  const uri = jsonl || (meta && (meta.download_uri || keys.map(k => meta[k])[0]));
  if (!uri) throw new Error('No default_cards download in Scryfall bulk data');
  const res = await fetch(uri, { headers: { 'User-Agent': UA } });
  // Stream it: the unzipped file is larger than one string can hold. Keep only what we need per card.
  const SKIP = new Set(['art_series', 'token', 'double_faced_token', 'emblem', 'vanguard', 'planar', 'scheme']);
  const raw = Readable.fromWeb(res.body);
  const head = await new Promise(r => raw.once('readable', () => { const c = raw.read(2); raw.unshift(c); r(c); }));
  const src = head && head[0] === 0x1f && head[1] === 0x8b ? raw.pipe(zlib.createGunzip()) : raw;
  const cards = [];
  let total = 0;
  for await (const line of readline.createInterface({ input: src, crlfDelay: Infinity })) {
    const t = line.trim().replace(/,$/, '');
    if (!t.startsWith('{')) continue;
    const c = JSON.parse(t);
    total++;
    if (c.digital || SKIP.has(c.layout) || c.image_status === 'missing' || c.image_status === 'placeholder') continue;
    const img = c.image_uris?.small || c.card_faces?.[0]?.image_uris?.small;
    if (img) cards.push({ id: c.id, img });
  }
  console.log('Scryfall cards read:', total);
  console.log('Magic printings:', cards.length);
  const sample = sampleSet(cards, 400);
  const out = new Array(cards.length);
  let fetched = 0;
  await pool(cards, 24, async (c, k) => {
    const keep = sample.has(c.id) ? path.join(sampleDir, `mtg_${c.id}.jpg`) : null;
    let h = !keep && cache['mtg:' + c.id];
    if (!h) { h = await fingerprint(c.img, 'mtg', keep); fetched++; }
    if (h) { out[k] = h; newCache['mtg:' + c.id] = h; }
  }, 'mtg');
  console.log('Magic downloaded this run:', fetched);
  const kept = cards.map((c, k) => [c, out[k]]).filter(([, h]) => h);
  const hash = new Uint32Array(kept.length * 4);
  const ids = Buffer.alloc(kept.length * 16);
  kept.forEach(([c, h], k) => { hash.set(h, k * 4); Buffer.from(c.id.replace(/-/g, ''), 'hex').copy(ids, k * 16); });
  fs.writeFileSync(path.join(outDir, 'mtg.hash'), Buffer.from(hash.buffer));
  fs.writeFileSync(path.join(outDir, 'mtg.ids'), ids);
  return kept.length;
}

/* ---------- Pokémon ---------- */
async function buildPokemon() {
  const list = await getJson('https://api.tcgdex.net/v2/en/cards');
  const cards = list.filter(c => c.id && c.image && !/^(A\d|P-A|B\d)/.test(c.id)).map(c => ({ id: c.id, img: c.image + '/low.jpg' }));
  console.log('Pokémon cards:', cards.length);
  const sample = sampleSet(cards, 300);
  const out = new Array(cards.length);
  let fetched = 0;
  await pool(cards, 16, async (c, k) => {
    const keep = sample.has(c.id) ? path.join(sampleDir, `pokemon_${c.id}.jpg`) : null;
    let h = !keep && cache['pokemon:' + c.id];
    if (!h) { h = await fingerprint(c.img, 'pokemon', keep); fetched++; }
    if (h) { out[k] = h; newCache['pokemon:' + c.id] = h; }
  }, 'pokemon');
  console.log('Pokémon downloaded this run:', fetched);
  const kept = cards.map((c, k) => [c, out[k]]).filter(([, h]) => h);
  const hash = new Uint32Array(kept.length * 4);
  kept.forEach(([, h], k) => hash.set(h, k * 4));
  fs.writeFileSync(path.join(outDir, 'pokemon.hash'), Buffer.from(hash.buffer));
  fs.writeFileSync(path.join(outDir, 'pokemon.ids.json'), JSON.stringify(kept.map(([c]) => c.id)));
  return kept.length;
}

const t0 = Date.now();
const mtg = await buildMtg();
const pokemon = await buildPokemon();
fs.writeFileSync(path.join(outDir, 'cache.json'), JSON.stringify(newCache));
fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify({ built: new Date().toISOString(), mtg, pokemon, seconds: Math.round((Date.now() - t0) / 1000) }));
console.log('Done', { mtg, pokemon, seconds: Math.round((Date.now() - t0) / 1000) });
