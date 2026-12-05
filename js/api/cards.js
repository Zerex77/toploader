// Game-agnostic card access + price refresh for the whole collection.
import { gameOn } from '../config.js';
import { searchPokemon, pokemonByIds, POKE_FINISH_LABEL } from './pokemon.js';
import { searchMtg, mtgCollection, MTG_FINISH_LABEL } from './mtg.js';
import { state, items, wants, allItems, allWants, priceAlerts, card as cachedCard, cacheCard, save, emit, snapshotPortfolio, shareTodayPrices, putRecord } from '../store.js';
import { CONFIG } from '../config.js';

export async function searchCards(text, game = 'all') {
  const tasks = [];
  if (game !== 'mtg' && gameOn('pokemon')) tasks.push(searchPokemon(text).catch(e => { console.warn(e); return []; }));
  if (game !== 'pokemon' && gameOn('mtg')) tasks.push(searchMtg(text).catch(e => { console.warn(e); return []; }));
  const results = (await Promise.all(tasks)).flat();
  // Exact-name matches first, then newest printings.
  const t = text.trim().toLowerCase();
  return results.sort((a, b) => (b.name.toLowerCase() === t) - (a.name.toLowerCase() === t) || (b.released || '').localeCompare(a.released || ''));
}

export const finishLabel = (game, f) => (game === 'pokemon' ? POKE_FINISH_LABEL : MTG_FINISH_LABEL)[f] || f;

export function needsRefresh() {
  const last = state.meta.lastRefresh;
  return !last || Date.now() - new Date(last).getTime() > CONFIG.PRICE_REFRESH_HOURS * 3600e3;
}

// Re-price every card in the collection (batched), then snapshot the portfolio.
export async function refreshPrices({ onProgress } = {}) {
  // Owned cards plus wishlist cards (so price alerts stay current).
  const its = [...allItems(), ...allWants()];
  const pokeIds = [...new Set(its.filter(i => i.game === 'pokemon').map(i => i.cardId).filter(Boolean))];
  const mtgIds = [...new Set(its.filter(i => i.game === 'mtg').map(i => i.cardId).filter(Boolean))];
  const total = pokeIds.length + mtgIds.length;
  let done = 0;
  const fresh = [];
  for (let i = 0; i < pokeIds.length; i += 25) {
    const chunk = pokeIds.slice(i, i + 25);
    const cards = await pokemonByIds(chunk).catch(e => { console.warn(e); return []; });
    cards.forEach(c => { cacheCard(c); fresh.push(c); });
    // Cards saved with an older ID format: find the same card again and update the saved entries.
    for (const id of chunk.filter(id => !cards.some(c => c.id === id))) await remapPokemon(id, fresh);
    done += chunk.length; onProgress?.(done, total);
  }
  for (let i = 0; i < mtgIds.length; i += 75) {
    const { found } = await mtgCollection(mtgIds.slice(i, i + 75).map(id => ({ id }))).catch(e => { console.warn(e); return { found: [] }; });
    found.forEach(c => { cacheCard(c); fresh.push(c); });
    done += Math.min(75, mtgIds.length - i); onProgress?.(done, total);
  }
  state.meta.lastRefresh = new Date().toISOString();
  save();
  snapshotPortfolio();
  emit();
  shareTodayPrices(fresh).catch(() => {});
  notifyAlerts();
  return fresh.length;
}

async function remapPokemon(oldId, fresh) {
  const its = items().filter(i => i.game === 'pokemon' && i.cardId === oldId);
  if (!its.length) return;
  const it = its[0];
  const found = await searchPokemon(it.name, { number: it.number }).catch(() => []);
  const c = found.find(x => x.name.toLowerCase() === it.name.toLowerCase() && String(x.number).replace(/^0+/, '') === String(it.number).replace(/^0+/, '') && (!it.set || x.set === it.set)) || null;
  if (!c) return;
  cacheCard(c); fresh.push(c);
  for (const i of its) putRecord('item', { ...i, key: c.key, cardId: c.id, image: c.image, set: c.set, setCode: c.setCode }, i.id);
}

// Phone/desktop notification for new price alerts (only if the user turned notifications on).
function notifyAlerts() {
  const alerts = priceAlerts();
  if (!alerts.length || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const sent = state.meta.alertsNotified || (state.meta.alertsNotified = {});
  const fresh = alerts.filter(a => sent[a.w.key] == null || a.price < sent[a.w.key]);
  if (!fresh.length) return;
  fresh.forEach(a => { sent[a.w.key] = a.price; });
  save();
  const body = fresh.slice(0, 3).map(a => `${a.w.name} $${a.price.toFixed(2)} (target $${Number(a.w.target).toFixed(2)})`).join('\n') + (fresh.length > 3 ? `\n+${fresh.length - 3} more` : '');
  const title = fresh.length === 1 ? 'Price drop on your wishlist' : `${fresh.length} wishlist price drops`;
  navigator.serviceWorker?.getRegistration().then(reg => reg ? reg.showNotification(title, { body, icon: 'icons/icon-192.png', tag: 'toploader-alerts' }) : new Notification(title, { body }))
    .catch(() => { try { new Notification(title, { body }); } catch {} });
}

// Price wishlist cards that have never been fetched (e.g. added from a deck's missing list).
export async function fetchMissingWants() {
  const need = wants().filter(w => !cachedCard(w.key)?.variants?.length);
  if (!need.length) return 0;
  const poke = need.filter(w => w.game === 'pokemon').map(w => w.cardId);
  const mtg = need.filter(w => w.game === 'mtg').map(w => ({ id: w.cardId }));
  const got = [];
  if (poke.length) got.push(...await pokemonByIds(poke).catch(() => []));
  if (mtg.length) got.push(...(await mtgCollection(mtg).catch(() => ({ found: [] }))).found);
  got.forEach(c => cacheCard(c));
  if (got.length) emit();
  return got.length;
}
