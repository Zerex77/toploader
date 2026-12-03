// Game-agnostic card access + price refresh for the whole collection.
import { searchPokemon, pokemonByIds, POKE_FINISH_LABEL } from './pokemon.js';
import { searchMtg, mtgCollection, MTG_FINISH_LABEL } from './mtg.js';
import { state, items, cacheCard, save, emit, snapshotPortfolio, shareTodayPrices } from '../store.js';
import { CONFIG } from '../config.js';

export async function searchCards(text, game = 'all') {
  const tasks = [];
  if (game !== 'mtg') tasks.push(searchPokemon(text).catch(e => { console.warn(e); return []; }));
  if (game !== 'pokemon') tasks.push(searchMtg(text).catch(e => { console.warn(e); return []; }));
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
  const its = items();
  const pokeIds = [...new Set(its.filter(i => i.game === 'pokemon').map(i => i.cardId))];
  const mtgIds = [...new Set(its.filter(i => i.game === 'mtg').map(i => i.cardId))];
  const total = pokeIds.length + mtgIds.length;
  let done = 0;
  const fresh = [];
  for (let i = 0; i < pokeIds.length; i += 25) {
    const cards = await pokemonByIds(pokeIds.slice(i, i + 25)).catch(e => { console.warn(e); return []; });
    cards.forEach(c => { cacheCard(c); fresh.push(c); });
    done += Math.min(25, pokeIds.length - i); onProgress?.(done, total);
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
  return fresh.length;
}
