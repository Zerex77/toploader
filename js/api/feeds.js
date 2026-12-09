// Calls to the Toploader Cloudflare Worker (news, popular decks, deck imports).
import { CONFIG } from '../config.js';

export const workerEnabled = () => Boolean(CONFIG.WORKER_URL);

const memo = new Map();
async function call(path, { ttl = 10 * 60e3 } = {}) {
  if (!workerEnabled()) throw new Error('Feeds server not set up yet (see README → Cloudflare Worker).');
  const hit = memo.get(path);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  // The Supabase Edge Function expects the public anon key; harmless for other hosts.
  const headers = CONFIG.SUPABASE_ANON_KEY ? { Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`, apikey: CONFIG.SUPABASE_ANON_KEY } : {};
  const res = await fetch(CONFIG.WORKER_URL.replace(/\/$/, '') + path, { headers });
  if (!res.ok) throw new Error(`Feeds server ${res.status}: ${(await res.text()).slice(0, 120)}`);
  const v = await res.json();
  memo.set(path, { t: Date.now(), v });
  return v;
}

export const getNews = () => call('/news');
export const getHotCommanders = (period = 'week') => call(`/edhrec/commanders?period=${period}`);
export const getCommanderRecs = slug => call(`/edhrec/recs/${encodeURIComponent(slug)}`, { ttl: 60 * 60e3 });
export const getCardDecks = slug => call(`/edhrec/card/${encodeURIComponent(slug)}`, { ttl: 60 * 60e3 });
export const getAverageDeck = slug => call(`/edhrec/average/${encodeURIComponent(slug)}`, { ttl: 60 * 60e3 });
export const importDeckUrl = url => call(`/import?url=${encodeURIComponent(url)}`, { ttl: 0 });
export const getPokemonMeta = () => call('/pokemon/meta', { ttl: 60 * 60e3 });
