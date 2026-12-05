// Pokémon card data + prices from TCGdex (https://tcgdex.dev) — free, fast, includes
// TCGplayer (USD) and Cardmarket (EUR) pricing. Replaced pokemontcg.io, which was
// returning frequent 500/502 errors for name+number searches.
import { CONFIG } from '../config.js';

const BASE = 'https://api.tcgdex.net/v2/en';

export const POKE_FINISH_LABEL = {
  normal: 'Normal', holofoil: 'Holo', reverseHolofoil: 'Reverse Holo',
  '1stEditionHolofoil': '1st Ed Holo', '1stEditionNormal': '1st Ed', unlimitedHolofoil: 'Unlimited Holo', unlimited: 'Unlimited',
};

async function get(path, { retries = 1, timeout = 12000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(BASE + path, { signal: ctrl.signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Pokémon data ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= retries) throw e;
      await new Promise(r => setTimeout(r, 400));
    } finally { clearTimeout(t); }
  }
}

// Run async jobs with limited parallelism.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]).catch(() => null); }
  }));
  return out;
}

const details = new Map();
const setInfo = new Map();
const isPocket = c => /\/tcgp\//.test(c.image || '') || /^A\d|^P-A/.test(c.id || '');

async function detail(id) {
  if (!details.has(id)) details.set(id, get(`/cards/${encodeURIComponent(id)}`).catch(e => { details.delete(id); throw e; }));
  return details.get(id);
}

async function setDetail(id) {
  if (!setInfo.has(id)) setInfo.set(id, get(`/sets/${encodeURIComponent(id)}`).catch(() => null));
  return setInfo.get(id);
}

/* ---------- fuzzy name matching (OCR is never perfect) ---------- */
const letters = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
export function nameScore(read, actual) {
  const a = letters(read), b = letters(actual);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.9 * Math.min(a.length, b.length) / Math.max(a.length, b.length) + 0.1;
  return 1 - lev(a, b) / Math.max(a.length, b.length);
}

const numberVariants = n => {
  const raw = String(n).trim().replace(/^0+(?=\d)/, '');
  return [...new Set([raw, raw.padStart(3, '0'), String(n).trim()])];
};

async function listBy(params) {
  const qs = new URLSearchParams({ ...params, 'pagination:itemsPerPage': '60' });
  const r = await get(`/cards?${qs}`);
  return (r || []).filter(c => !isPocket(c));
}

// Free-text search. Accepts "charizard", "charizard ex 199", "pikachu 25/102".
// Options from the scanner: {number, setTotal, fuzzy: true} — then the number drives the search
// and the name only has to be roughly right.
export async function searchPokemon(text, { number, setTotal, fuzzy = false, limit = 24 } = {}) {
  let t = (text || '').trim();
  const m = t.match(/(\d{1,3}[a-z]?)\s*\/\s*(\d{1,3})\s*$/i) || t.match(/\s(\d{1,3}[a-z]?)$/i);
  if (m && !number) { number = m[1]; setTotal = m[2] ? Number(m[2]) : setTotal; t = t.slice(0, m.index).trim(); }
  if (/^[a-z0-9.]+-[a-z0-9]+$/i.test(t) && /\d/.test(t) && !number) {
    const d = await detail(t).catch(() => null);
    if (d) return [await normPokemon(d)];
  }

  let briefs = [];
  if (number) {
    for (const n of numberVariants(number)) {
      if (t && !fuzzy) briefs.push(...await listBy({ name: t, localId: n }));
      else briefs.push(...await listBy({ localId: n }));
    }
    const all = briefs;
    if (t) {
      // Rank every card with that number by how close its name is to what we read.
      briefs = briefs.map(b => ({ b, s: nameScore(t, b.name) })).filter(x => x.s >= (fuzzy ? 0.45 : 0.6)).sort((a, z) => z.s - a.s).map(x => x.b);
    }
    // Name unreadable but number + set size read: keep the cards from a set that size.
    if (!briefs.length && fuzzy && setTotal && all.length) {
      const full = (await pool(all.slice(0, 40), 8, b => detail(b.id))).filter(Boolean);
      briefs = full.filter(d => d.set?.cardCount?.official === setTotal).map(d => ({ id: d.id, name: d.name }));
    }
  }
  if (!briefs.length && t) {
    briefs = await listBy({ name: t });
    if (!briefs.length && fuzzy && t.includes(' ')) briefs = await listBy({ name: t.split(' ')[0] });
    const exact = letters(t);
    briefs.sort((a, b) => (letters(b.name) === exact) - (letters(a.name) === exact));
  }
  const seen = new Set();
  briefs = briefs.filter(b => !seen.has(b.id) && seen.add(b.id)).slice(0, limit);
  const full = (await pool(briefs, 8, b => detail(b.id))).filter(Boolean);
  const cards = await Promise.all(full.map(normPokemon));
  if (setTotal) cards.sort((a, b) => (b.setTotal === setTotal) - (a.setTotal === setTotal));
  else cards.sort((a, b) => (b.released || '').localeCompare(a.released || ''));
  return cards;
}

export async function pokemonByIds(ids) {
  const full = await pool(ids, 6, id => detail(id));
  return Promise.all(full.filter(Boolean).map(normPokemon));
}

const camel = k => ({ 'reverse-holofoil': 'reverseHolofoil', '1st-edition-holofoil': '1stEditionHolofoil', '1st-edition': '1stEditionNormal', '1st-edition-normal': '1stEditionNormal', 'unlimited-holofoil': 'unlimitedHolofoil' }[k] || k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));

export async function normPokemon(c) {
  const tp = c.pricing?.tcgplayer || {};
  const variants = Object.entries(tp)
    .filter(([k, v]) => v && typeof v === 'object')
    .map(([k, p]) => {
      const finish = camel(k);
      return { finish, label: POKE_FINISH_LABEL[finish] || k, market: p.marketPrice ?? p.midPrice ?? p.lowPrice ?? null, low: p.lowPrice ?? null, mid: p.midPrice ?? null, high: p.highPrice ?? null, productId: p.productId };
    });
  const cm = c.pricing?.cardmarket;
  const trend = cm && cm.avg30 ? { avg1: cm.avg1, avg7: cm.avg7, avg30: cm.avg30, trend: cm.trend, currency: 'EUR' } : null;
  if (!variants.length) {
    const v = c.variants || {};
    const f = v.holo && !v.normal ? 'holofoil' : 'normal';
    variants.push({ finish: f, label: POKE_FINISH_LABEL[f], market: cm?.trend ? +(cm.trend * 1.08).toFixed(2) : null, low: cm?.low ?? null, estimated: !!cm?.trend });
  }
  // Reverse holos exist for most modern commons/uncommons even when TCGdex lacks a separate price.
  if (c.variants?.reverse && !variants.some(v => v.finish === 'reverseHolofoil')) {
    variants.push({ finish: 'reverseHolofoil', label: 'Reverse Holo', market: null, low: null });
  }
  const s = c.set?.id ? await setDetail(c.set.id) : null;
  const productId = variants.find(v => v.productId)?.productId;
  const total = c.set?.cardCount?.official;
  return {
    key: 'pokemon:' + c.id, game: 'pokemon', id: c.id, name: c.name,
    set: c.set?.name, setCode: s?.abbreviation?.official || c.set?.id?.toUpperCase(), setId: c.set?.id, series: s?.serie?.name,
    number: c.localId, setTotal: total, rarity: c.rarity, released: s?.releaseDate || null,
    type: [c.category, c.stage, c.suffix].filter(Boolean).join(' · '),
    category: c.category, types: c.types || [], stage: c.stage || null, trainerType: c.trainerType || null, energyType: c.energyType || null,
    legal: c.legal || null, regulationMark: c.regulationMark || null,
    image: c.image ? c.image + '/low.webp' : null, imageLarge: c.image ? c.image + '/high.webp' : null,
    variants, trend,
    buy: [
      productId ? { name: 'TCGplayer', url: `https://www.tcgplayer.com/product/${productId}` } : { name: 'TCGplayer', url: `https://www.tcgplayer.com/search/pokemon/product?q=${encodeURIComponent(c.name + ' ' + (c.set?.name || ''))}` },
      { name: 'eBay sold', url: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(`${c.name} ${c.localId}/${total ?? ''} ${c.set?.name ?? ''}`)}&LH_Sold=1&LH_Complete=1` },
      { name: 'PriceCharting', url: `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(`${c.name} ${c.localId} ${c.set?.name ?? ''}`)}` },
    ],
    priceUpdated: c.pricing?.tcgplayer?.updated?.slice(0, 10) || null,
  };
}

// Recent sets for the release calendar.
export async function pokemonSets() {
  const list = (await get('/sets')) || [];
  const recent = list.filter(s => !/^(A\d|P-A|tcgp)/i.test(s.id)).slice(-24);
  const full = (await pool(recent, 8, s => setDetail(s.id))).filter(Boolean);
  return full.map(s => ({ name: s.name, releaseDate: s.releaseDate, series: s.serie?.name, images: { symbol: s.symbol ? s.symbol + '.png' : '' } }));
}

let setListP = null;
// Every Pokémon TCG set (not TCG Pocket): [{id, name, official, total, logo, symbol}]
export function pokemonSetList() {
  if (!setListP) setListP = get('/sets').then(list => (list || []).filter(x => !/^(A\d|P-A|tcgp)/i.test(x.id)).map(x => ({
    id: x.id, name: x.name, official: x.cardCount?.official ?? null, total: x.cardCount?.total ?? null,
    logo: x.logo ? x.logo + '.png' : '', symbol: x.symbol ? x.symbol + '.png' : '',
  }))).catch(e => { setListP = null; throw e; });
  return setListP;
}

// Every card in one set with prices. onProgress(done, total).
// A set's card list without prices: one request, enough to lay out a binder (what you have and what's missing).
export async function pokemonSetBriefs(id) {
  const s = await setDetail(id);
  if (!s) return null;
  return {
    set: { id: s.id, game: 'pokemon', name: s.name, official: s.cardCount?.official, total: s.cardCount?.total, logo: s.logo ? s.logo + '.png' : '', symbol: s.symbol ? s.symbol + '.png' : '', released: s.releaseDate },
    cards: (s.cards || []).map(b => ({ key: 'pokemon:' + b.id, id: b.id, game: 'pokemon', number: b.localId, name: b.name, image: b.image ? b.image + '/low.webp' : '' }))
      .sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true })),
  };
}

export async function pokemonSetCards(id, onProgress) {
  const s = await setDetail(id);
  if (!s) return null;
  const briefs = (s.cards || []);
  let n = 0;
  const full = await pool(briefs, 8, async b => { const d = await detail(b.id); onProgress?.(++n, briefs.length); return d; });
  const cards = await Promise.all(full.filter(Boolean).map(normPokemon));
  return {
    set: { id: s.id, game: 'pokemon', name: s.name, official: s.cardCount?.official, total: s.cardCount?.total, logo: s.logo ? s.logo + '.png' : '', symbol: s.symbol ? s.symbol + '.png' : '', released: s.releaseDate },
    cards: cards.sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true })),
  };
}

export { CONFIG };

/* ---------- scanner identification ---------- */

let namesPromise = null;
const NAMES_KEY = 'toploader:pokemon-names';

// Every Pokémon card name (~4,500), cached on the device for a week.
export function loadPokemonNames() {
  if (namesPromise) return namesPromise;
  namesPromise = (async () => {
    try {
      const cached = JSON.parse(localStorage.getItem(NAMES_KEY) || 'null');
      if (cached && Date.now() - cached.t < 7 * 864e5 && cached.names?.length > 1000) return cached.names;
    } catch {}
    if (!CONFIG.SUPABASE_URL) return [];
    const res = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/toploader_meta?key=eq.pokemon_names&select=value`, {
      headers: { apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` },
    });
    const rows = res.ok ? await res.json() : [];
    const names = rows[0]?.value || [];
    try { localStorage.setItem(NAMES_KEY, JSON.stringify({ t: Date.now(), names })); } catch {}
    return names;
  })().catch(() => { namesPromise = null; return []; });
  return namesPromise;
}

// Closest real card names to the text lines the camera read.
export async function bestNames(lines, k = 3) {
  const names = await loadPokemonNames();
  const scored = new Map();
  for (const line of lines) {
    const L = letters(line);
    if (L.length < 3) continue;
    for (const n of names) {
      const N = letters(n);
      if (Math.abs(N.length - L.length) > Math.max(4, L.length * 0.6)) continue;
      const s = nameScore(line, n);
      if (s > (scored.get(n) || 0)) scored.set(n, s);
    }
  }
  const ranked = [...scored.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, k).map(([name, score]) => ({ name, score }));
  if (!ranked.length) return lines.filter(l => letters(l).length >= 3).slice(0, k).map(name => ({ name, score: 0.4 }));
  return ranked;
}

// Pick the exact printing: name → all printings → card number + picture comparison.
// Returns {candidates, confident, matchedName}.
export async function identifyPokemon({ lines, number, setTotal, scanCanvas, rankByImage }) {
  const names = (await bestNames(lines)).filter(n => n.score >= 0.5);
  if (!names.length && !number) return { candidates: [], confident: false };
  let pool_ = [];
  for (const n of names.slice(0, 2)) {
    const list = await listBy({ name: n.name }).catch(() => []);
    const exact = list.filter(b => letters(b.name) === letters(n.name));
    pool_.push(...(exact.length ? exact : list).map(b => ({ ...b, nameScore: n.score })));
    if (n.score >= 0.85 && exact.length) break;
  }
  if (!pool_.length && number) {
    // Name unreadable: fall back to every card with that number.
    for (const v of numberVariants(number)) pool_.push(...(await listBy({ localId: v }).catch(() => [])).map(b => ({ ...b, nameScore: 0.3 })));
  }
  const seen = new Set();
  pool_ = pool_.filter(b => !seen.has(b.id) && seen.add(b.id)).slice(0, 48);
  if (!pool_.length) return { candidates: [], confident: false };

  const numMatch = b => number && String(b.localId).replace(/^0+(?=\d)/, '') === String(number).replace(/^0+(?=\d)/, '');
  let ranked = pool_.map(b => ({ item: b, score: 0 }));
  if (pool_.length > 1 && scanCanvas && rankByImage) {
    ranked = await rankByImage(scanCanvas, pool_, b => b.image + '/low.webp');
  }
  for (const r of ranked) r.total = r.score + (numMatch(r.item) ? 0.35 : 0) + (r.item.nameScore || 0) * 0.15;
  ranked.sort((a, b) => b.total - a.total);
  const top = ranked.slice(0, 8);
  const full = (await pool(top.map(r => r.item), 8, b => detail(b.id))).filter(Boolean);
  let cards = await Promise.all(full.map(normPokemon));
  if (setTotal) {
    // A matching set size is strong evidence; float those up without losing picture order otherwise.
    cards = [...cards.filter(c => c.setTotal === setTotal), ...cards.filter(c => c.setTotal !== setTotal)];
  }
  const best = ranked[0], second = ranked[1];
  const confident = ranked.length === 1
    || (numMatch(best.item) && (best.item.nameScore || 0) >= 0.6)
    || (best.score >= 0.45 && (!second || best.score - second.score >= 0.08));
  // Keep card order aligned with ranking (details may resolve out of order).
  const order = new Map(top.map((r, i) => [r.item.id, i]));
  if (!setTotal) cards.sort((a, b) => order.get(a.id) - order.get(b.id));
  return { candidates: cards, confident, matchedName: names[0]?.name, scores: ranked.slice(0, 5).map(r => ({ id: r.item.id, img: +r.score.toFixed(2), total: +r.total.toFixed(2) })) };
}
