// Scryfall API (https://scryfall.com/docs/api) — MTG card data and TCGplayer-based USD prices.
const BASE = 'https://api.scryfall.com';

// Scryfall asks for ≤10 requests/second.
let last = 0;
async function throttle() {
  const wait = Math.max(0, last + 110 - Date.now());
  last = Date.now() + wait;
  if (wait) await new Promise(r => setTimeout(r, wait));
}

async function get(path) {
  await throttle();
  const res = await fetch(BASE + path, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Scryfall ${res.status}`);
  return res.json();
}

async function post(path, body) {
  await throttle();
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Scryfall ${res.status}`);
  return res.json();
}

// Cards for a deck: one printing each, most played first, optionally inside a commander's colors.
export async function searchForDeck(text, { identity = null } = {}) {
  const q = text.trim().replace(/"/g, '');
  if (q.length < 2) return [];
  const looksLikeSyntax = /[:<>=]/.test(q);
  const ci = identity ? ` id<=${identity.length ? identity.join('').toLowerCase() : 'c'}` : '';
  const data = await get(`/cards/search?q=${encodeURIComponent((looksLikeSyntax ? q : q) + ci + ' game:paper')}&order=edhrec&unique=cards`);
  return (data?.data || []).slice(0, 40).map(normMtg);
}

// Browse cards for the deck builder, a page at a time (175 per page), most played first.
export async function browseMtg(q, page = 1) {
  const data = await get(`/cards/search?q=${encodeURIComponent(q.trim() + ' game:paper')}&order=edhrec&unique=cards&page=${page}`);
  return { cards: (data?.data || []).map(normMtg), more: !!data?.has_more, total: data?.total_cards || 0 };
}

// Commanders matching a name, most popular first (Scryfall's EDHREC ranking).
export async function searchCommanders(text) {
  const q = text.trim().replace(/"/g, '');
  if (q.length < 2) return [];
  const data = await get(`/cards/search?q=${encodeURIComponent(q + ' is:commander game:paper')}&order=edhrec&unique=cards`);
  return (data?.data || []).slice(0, 12).map(c => {
    const face = c.image_uris ? c : c.card_faces?.[0] || c;
    return { name: c.name.split(' // ')[0], fullName: c.name, colors: c.color_identity || [], type: c.type_line || '', art: face.image_uris?.art_crop || '', image: face.image_uris?.normal || '' };
  });
}

// EDHREC's page name for a commander, e.g. "Y'shtola, Night's Blessed" -> "yshtola-nights-blessed".
export function edhrecSlug(name) {
  return name.split(' // ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export const MTG_FINISH_LABEL = { nonfoil: 'Non-foil', foil: 'Foil', etched: 'Etched foil' };

// Search all printings of a card. Accepts plain names or Scryfall syntax (e.g. "e:mkm t:legend").
export async function searchMtg(text, { set, number } = {}) {
  let q = text.trim();
  if (!q && !set) return [];
  const looksLikeSyntax = /[:<>=]/.test(q);
  if (!looksLikeSyntax && q) q = `"${q.replace(/"/g, '')}"`;
  if (set) q += ` e:${set}`;
  if (number) q += ` cn:${number}`;
  const data = await get(`/cards/search?q=${encodeURIComponent(q + ' game:paper')}&unique=prints&order=released&dir=desc`);
  if (data?.data?.length) return data.data.slice(0, 60).map(normMtg);
  // Fall back to a fuzzy name match (handles typos / OCR noise), then list its printings.
  if (!looksLikeSyntax && text.trim()) {
    const named = await get(`/cards/named?fuzzy=${encodeURIComponent(text.trim())}`);
    if (named?.prints_search_uri) {
      const prints = await fetch(named.prints_search_uri).then(r => r.json()).catch(() => null);
      if (prints?.data) return prints.data.filter(c => c.games?.includes('paper')).slice(0, 60).map(normMtg);
      return [normMtg(named)];
    }
  }
  return [];
}

export async function mtgFuzzy(name) {
  const c = await get(`/cards/named?fuzzy=${encodeURIComponent(name)}`);
  return c ? normMtg(c) : null;
}

export async function mtgBySetNumber(set, number) {
  const c = await get(`/cards/${encodeURIComponent(set.toLowerCase())}/${encodeURIComponent(number)}`);
  return c ? normMtg(c) : null;
}

// identifiers: [{id}] or [{name}] or [{set, collector_number}] — max 75 per call.
export async function mtgCollection(identifiers) {
  const found = [], missing = [];
  for (let i = 0; i < identifiers.length; i += 75) {
    const res = await post('/cards/collection', { identifiers: identifiers.slice(i, i + 75) });
    found.push(...(res.data || []).map(normMtg));
    missing.push(...(res.not_found || []));
  }
  return { found, missing };
}

export async function mtgAutocomplete(q) {
  if (q.length < 2) return [];
  const r = await get(`/cards/autocomplete?q=${encodeURIComponent(q)}`);
  return r?.data || [];
}

export async function mtgSets() {
  const r = await get('/sets');
  return r?.data || [];
}

// Every paper printing in a set (collector numbers in order).
export async function mtgSetCards(code, onProgress) {
  const q = encodeURIComponent(`e:${code} game:paper`);
  let url = `/cards/search?q=${q}&unique=prints&order=set&dir=asc`;
  const out = [];
  let total = null;
  while (url) {
    const page = await get(url);
    if (!page) break;
    total ??= page.total_cards;
    out.push(...page.data.map(normMtg));
    onProgress?.(out.length, total || out.length);
    url = page.has_more ? page.next_page.replace(BASE, '') : null;
  }
  return out;
}

export function normMtg(c) {
  const p = c.prices || {};
  const variants = [];
  if (c.finishes?.includes('nonfoil') || p.usd) variants.push({ finish: 'nonfoil', label: 'Non-foil', market: num(p.usd) });
  if (c.finishes?.includes('foil') || p.usd_foil) variants.push({ finish: 'foil', label: 'Foil', market: num(p.usd_foil) });
  if (c.finishes?.includes('etched') || p.usd_etched) variants.push({ finish: 'etched', label: 'Etched foil', market: num(p.usd_etched) });
  const img = c.image_uris || c.card_faces?.[0]?.image_uris || {};
  const pu = c.purchase_uris || {};
  return {
    key: 'mtg:' + c.id, game: 'mtg', id: c.id, oracleId: c.oracle_id, name: c.name,
    set: c.set_name, setCode: (c.set || '').toUpperCase(), number: c.collector_number, rarity: c.rarity,
    released: c.released_at, type: c.type_line, colors: c.color_identity, cmc: c.cmc,
    image: img.normal || img.small, imageLarge: img.large || img.normal,
    legalCommander: c.legalities?.commander === 'legal', cmdLegality: c.legalities?.commander || null,
    gameChanger: !!c.game_changer, manaCost: c.mana_cost || c.card_faces?.[0]?.mana_cost || '',
    oracle: (c.oracle_text ?? (c.card_faces || []).map(f => f.oracle_text).join('\n')) || '',
    produced: c.produced_mana || null, cmcValue: c.cmc, isCommander: /Legendary.*Creature|can be your commander/i.test((c.type_line || '') + ' ' + (c.oracle_text || '')),
    variants, trend: null, treat: treatments(c), artist: c.artist || '',
    promo: !!c.promo, setType: c.set_type || '',
    tokens: (c.all_parts || []).filter(x => x.component === 'token' || /^Token/.test(x.type_line || '')).map(x => ({ id: x.id, name: x.name })),
    buy: [
      pu.tcgplayer && { name: 'TCGplayer', url: pu.tcgplayer },
      { name: 'Card Kingdom', url: `https://www.cardkingdom.com/catalog/search?search=header&filter%5Bname%5D=${encodeURIComponent(c.name)}` },
      pu.cardmarket && { name: 'Cardmarket', url: pu.cardmarket },
      { name: 'Scryfall', url: c.scryfall_uri },
    ].filter(Boolean),
    priceUpdated: null,
  };
}

const num = v => (v == null ? null : Number(v));

// What makes a printing look different: borderless, showcase, extended art, retro frame, special foils…
const PROMO_LABEL = { serialized: 'Serialized', textured: 'Textured foil', surgefoil: 'Surge foil', galaxyfoil: 'Galaxy foil', halofoil: 'Halo foil', confettifoil: 'Confetti foil', gilded: 'Gilded foil', stepandcompleat: 'Step-and-compleat foil', oilslick: 'Oil slick foil', neonink: 'Neon ink', rainbowfoil: 'Rainbow foil', doublerainbow: 'Double rainbow', fracturefoil: 'Fracture foil', ripplefoil: 'Ripple foil', manafoil: 'Mana foil', firstplacefoil: 'First place foil', raisedfoil: 'Raised foil', prerelease: 'Prerelease', promopack: 'Promo pack', buyabox: 'Buy-a-box', bundle: 'Bundle', judgegift: 'Judge promo', fnm: 'FNM', datestamped: 'Prerelease' };
export function treatments(c) {
  const t = [];
  const fx = c.frame_effects || [];
  if (c.border_color === 'borderless') t.push('Borderless');
  if (fx.includes('showcase')) t.push('Showcase');
  if (fx.includes('extendedart')) t.push('Extended art');
  if (c.full_art && c.border_color !== 'borderless') t.push('Full art');
  if (c.frame === '1993' || c.frame === '1997') t.push('Retro frame');
  if (fx.includes('inverted')) t.push('Inverted');
  if (c.textless) t.push('Textless');
  const pt = (c.promo_types || []).map(p => PROMO_LABEL[p]).filter(Boolean);
  for (const p of pt) if (!t.includes(p)) t.push(p);
  if (c.promo && !pt.length) t.push('Promo');
  return t;
}

// Every paper printing of a card (newest first), by its Oracle ID. Cached for the session.
const printCache = new Map();
export async function mtgPrintings(oracleId) {
  if (!oracleId) return [];
  if (printCache.has(oracleId)) return printCache.get(oracleId);
  const out = [];
  let data = await get(`/cards/search?q=${encodeURIComponent(`oracleid:${oracleId} game:paper`)}&unique=prints&order=released&dir=desc`);
  for (let page = 0; data && page < 4; page++) {
    out.push(...(data.data || []).map(normMtg));
    if (!data.has_more || !data.next_page) break;
    await throttle();
    data = await fetch(data.next_page).then(r => r.ok ? r.json() : null).catch(() => null);
  }
  printCache.set(oracleId, out);
  return out;
}
