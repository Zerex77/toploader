// Pokémon TCG API (https://pokemontcg.io) — card data plus TCGplayer & Cardmarket prices.
import { CONFIG } from '../config.js';

const BASE = 'https://api.pokemontcg.io/v2';
const SELECT = 'id,name,number,rarity,set,images,tcgplayer,cardmarket,supertype,subtypes';

export const POKE_FINISH_LABEL = {
  normal: 'Normal', holofoil: 'Holo', reverseHolofoil: 'Reverse Holo',
  '1stEditionHolofoil': '1st Ed Holo', '1stEditionNormal': '1st Ed', unlimitedHolofoil: 'Unlimited Holo', unlimited: 'Unlimited',
};

async function get(path) {
  const headers = CONFIG.POKEMON_TCG_API_KEY ? { 'X-Api-Key': CONFIG.POKEMON_TCG_API_KEY } : {};
  const res = await fetch(BASE + path, { headers });
  if (!res.ok) throw new Error(`Pokémon API ${res.status}`);
  return res.json();
}

const quote = s => s.replace(/["\\]/g, '').trim();

// Free-text search. Accepts "charizard", "charizard ex 199", "pikachu 25/102", "sv3pt5-199".
export async function searchPokemon(text, { number, setTotal, pageSize = 36 } = {}) {
  let t = text.trim();
  if (/^[a-z0-9]+-[a-z0-9]+$/i.test(t) && /\d/.test(t)) {
    const { data } = await get(`/cards/${encodeURIComponent(t)}`).catch(() => ({ data: null }));
    return data ? [normPokemon(data)] : [];
  }
  const m = t.match(/(\d{1,3}[a-z]?)\s*\/\s*(\d{1,3})\s*$/i) || t.match(/\s(\d{1,3}[a-z]?)$/i);
  if (m && !number) { number = m[1]; setTotal = m[2] ? Number(m[2]) : setTotal; t = t.slice(0, m.index).trim(); }
  const parts = [];
  if (t) parts.push(t.includes(' ') ? `name:"${quote(t)}"` : `name:${quote(t)}*`);
  if (number) parts.push(`number:${String(number).replace(/^0+(?=\d)/, '')}`);
  if (setTotal) parts.push(`set.printedTotal:${setTotal}`);
  if (!parts.length) return [];
  const q = encodeURIComponent(parts.join(' '));
  let { data } = await get(`/cards?q=${q}&pageSize=${pageSize}&orderBy=-set.releaseDate&select=${SELECT}`);
  // A misread set total shouldn't hide the card: retry without it.
  if (!data.length && setTotal) return searchPokemon(t, { number, pageSize });
  return data.map(normPokemon);
}

export async function pokemonByIds(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 25) {
    const chunk = ids.slice(i, i + 25);
    const q = encodeURIComponent('(' + chunk.map(id => `id:${id}`).join(' OR ') + ')');
    const { data } = await get(`/cards?q=${q}&pageSize=25&select=${SELECT}`);
    out.push(...data.map(normPokemon));
  }
  return out;
}

export function normPokemon(c) {
  const tp = c.tcgplayer?.prices || {};
  const variants = Object.entries(tp).map(([finish, p]) => ({
    finish, label: POKE_FINISH_LABEL[finish] || finish,
    market: p.market ?? p.mid ?? p.low ?? null, low: p.low ?? null, mid: p.mid ?? null, high: p.high ?? null,
  }));
  const cm = c.cardmarket?.prices;
  // Cardmarket (EUR) averages give a trend signal even before we have our own history.
  const trend = cm && cm.avg30 ? { avg1: cm.avg1, avg7: cm.avg7, avg30: cm.avg30, trend: cm.trendPrice, currency: 'EUR' } : null;
  if (!variants.length && cm?.trendPrice) {
    variants.push({ finish: 'normal', label: 'Normal (Cardmarket est.)', market: cm.trendPrice * 1.08, low: cm.lowPrice ?? null, estimated: true });
  }
  return {
    key: 'pokemon:' + c.id, game: 'pokemon', id: c.id, name: c.name,
    set: c.set?.name, setCode: c.set?.ptcgoCode || c.set?.id, setId: c.set?.id, series: c.set?.series,
    number: c.number, setTotal: c.set?.printedTotal, rarity: c.rarity, released: c.set?.releaseDate?.replace(/\//g, '-'),
    type: [c.supertype, ...(c.subtypes || [])].filter(Boolean).join(' · '),
    image: c.images?.small, imageLarge: c.images?.large,
    variants, trend,
    buy: [
      c.tcgplayer?.url && { name: 'TCGplayer', url: c.tcgplayer.url },
      c.cardmarket?.url && { name: 'Cardmarket', url: c.cardmarket.url },
      { name: 'eBay sold', url: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(`${c.name} ${c.number}/${c.set?.printedTotal ?? ''} ${c.set?.name ?? ''}`)}&LH_Sold=1&LH_Complete=1` },
      { name: 'PriceCharting', url: `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(`${c.name} ${c.number} ${c.set?.name ?? ''}`)}` },
    ].filter(Boolean),
    priceUpdated: c.tcgplayer?.updatedAt || null,
  };
}

export async function pokemonSets() {
  const { data } = await get('/sets?orderBy=-releaseDate&pageSize=30');
  return data;
}
