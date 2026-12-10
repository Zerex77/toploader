// @ts-nocheck
// Toploader feeds server — Supabase Edge Function (Deno).
// Public, read-only routes (no sign-in needed):
//   GET /news                         merged Pokémon + MTG news from RSS feeds
//   GET /edhrec/commanders?period=    top commanders (week|month|year) from EDHREC
//   GET /edhrec/average/:slug         EDHREC average deck for a commander
//   GET /edhrec/card/:slug            commanders whose decks play a card most (EDHREC), and how often it's played
//   GET /edhrec/recs/:slug            EDHREC card suggestions for a commander (by category, with play rate and synergy)
//   GET /import?url=                  import a Moxfield or Archidekt deck link
//   GET /pokemon/meta                 current Pokémon TCG meta decks (Limitless)
//   POST /bracket                    Commander bracket data via Commander Spellbook (Game Changers, combos…)
//   POST /combos                     Combos the deck is one card away from (Commander Spellbook)
//   GET /snapshot                     daily price snapshot in batches (pg_cron starts it; it chains itself until every tracked card is priced)
// Deployed with verify_jwt = true: callers send the project anon key (the app and pg_cron do).

const env = {
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_SERVICE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY'),
  POKEMON_TCG_API_KEY: Deno.env.get('POKEMON_TCG_API_KEY'),
};

// Where the app may call from (browsers enforce this; server-side abuse is handled by rate limits).
const ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') || 'https://zerex77.github.io').split(',');
// capacitor://localhost is the iOS app.
const originOk = (o: string | null) => !o || ORIGINS.includes(o) || o === 'capacitor://localhost' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);

// Requests per caller per 10 minutes (cached responses don't count).
const LIMITS = { bracket: 40, combos: 30, import: 20, snapshot: 300, default: 90 };

// Small in-memory cache (per running instance).
const cache = new Map<string, { t: number; body: string }>();
const TTL = 30 * 60 * 1000;

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return cors(new Response(null, { status: 204 }), origin);
  if (!originOk(origin)) return cors(json({ error: 'Origin not allowed' }, 403), origin);
  const url = new URL(req.url);
  const key = url.pathname.replace(/^.*\/toploader-feeds/, '') + url.search;
  const cacheable = req.method === 'GET' && !/^\/(import|snapshot)/.test(key);
  const hit = cacheable && cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return cors(new Response(hit.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Cache': 'hit' } }), origin);
  let res: Response;
  try {
    const group = (key.match(/^\/(bracket|combos|import|snapshot)/) || [])[1] || 'default';
    const ip = (req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown').split(',')[0].trim();
    if (!(await allowed(`${group}:${ip}`, LIMITS[group]))) return cors(json({ error: 'Too many requests. Try again in a few minutes.' }, 429), origin);
    res = await route(url, env, req);
  } catch (e) {
    res = json({ error: String((e as Error).message || e) }, 502);
  }
  if (cacheable && res.status === 200) {
    const body = await res.text();
    cache.set(key, { t: Date.now(), body });
    res = new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=1800' } });
  }
  return cors(res, origin);
});

// Database-backed rate limit (works across server instances); falls back to per-instance memory.
const memHits = new Map<string, { t: number; n: number }>();
async function allowed(key: string, max: number) {
  try {
    const r = await sbFetch('rpc/toploader_rate_hit', { method: 'POST', body: JSON.stringify({ p_key: key, p_window_s: 600, p_max: max }) });
    if (r.ok) return (await r.json()) === true;
  } catch { /* fall through */ }
  const now = Date.now(), m = memHits.get(key);
  if (!m || now - m.t > 600_000) { memHits.set(key, { t: now, n: 1 }); return true; }
  return ++m.n <= max;
}

function sbFetch(path: string, init: RequestInit = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

const GN = q => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
const FEEDS = [
  { game: 'pokemon', source: 'Google News', url: GN('"Pokemon TCG" OR "Pokémon TCG" when:14d'), google: true },
  { game: 'pokemon', source: 'Google News', url: GN('"Pokemon cards" new set when:14d'), google: true },
  { game: 'mtg', source: 'MTGGoldfish', url: 'https://www.mtggoldfish.com/feed' },
  { game: 'mtg', source: 'EDHREC', url: 'https://edhrec.com/articles/feed' },
  { game: 'mtg', source: 'Google News', url: GN('"Magic: The Gathering" when:14d'), google: true },
];

const UA = 'Toploader/1.0 (personal card collection app)';

async function route(url, env, req) {
  const p = url.pathname.replace(/^.*\/toploader-feeds/, '').replace(/\/+$/, '');
  if (p === '' || p === '/') return json({ ok: true, routes: ['/news', '/edhrec/commanders', '/edhrec/average/:slug', '/edhrec/recs/:slug', '/import?url=', '/pokemon/meta'] });
  if (p === '/news') return json(await news());
  if (p === '/edhrec/commanders') return json(await topCommanders(url.searchParams.get('period') || 'week'));
  if (p.startsWith('/edhrec/average/')) return json(await averageDeck(decodeURIComponent(p.split('/').pop())));
  if (p.startsWith('/edhrec/recs/')) return json(await commanderRecs(decodeURIComponent(p.split('/').pop())));
  if (p.startsWith('/edhrec/card/')) return json(await cardDecks(decodeURIComponent(p.split('/').pop())));
  if (p === '/import') return json(await importDeck(url.searchParams.get('url') || ''));
  if (p === '/pokemon/meta') return json(await pokemonMeta());
  if (p === '/snapshot') return json(await snapshotPrices(env));
  if (p === '/bracket' && req.method === 'POST') return json(await bracket(await req.json()));
  if (p === '/combos' && req.method === 'POST') return json(await nearCombos(await req.json()));
  return json({ error: 'Not found' }, 404);
}

/* ---------------- news ---------------- */

async function news() {
  const results = await Promise.allSettled(FEEDS.map(async f => {
    const res = await fetch(f.url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, text/xml' } });
    if (!res.ok) throw new Error(f.source + ' ' + res.status);
    return parseFeed(await res.text()).slice(0, f.google ? 20 : 15).map(i => f.google
      // Google News: credit the original publisher and drop the " - Publisher" title suffix.
      ? { ...i, game: f.game, source: i.publisher || f.source, title: i.publisher ? i.title.replace(new RegExp('\\s+-\\s+' + i.publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), '') : i.title, summary: '' }
      : { ...i, game: f.game, source: f.source });
  }));
  const items = results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  const seen = new Set();
  return items
    .filter(i => i.title && i.url && !seen.has(i.title.toLowerCase()) && seen.add(i.title.toLowerCase()))
    .map(({ publisher, ...i }) => i)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/g) || [];
  return blocks.map(b => {
    const tag = t => (b.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i')) || [])[1];
    const link = tag('link')?.trim() || (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1];
    const date = tag('pubDate') || tag('published') || tag('updated') || tag('dc:date');
    const d = date ? new Date(clean(date)) : null;
    return {
      title: clean(tag('title') || ''),
      url: clean(link || ''),
      date: d && !isNaN(d) ? d.toISOString() : null,
      summary: clean(tag('description') || tag('summary') || tag('content') || '').slice(0, 220),
      publisher: clean(tag('source') || ''),
    };
  });
}

function clean(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&[a-z]+;/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/* ---------------- EDHREC ---------------- */

async function edhrecJson(path) {
  const res = await fetch(`https://json.edhrec.com/pages/${path}.json`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`EDHREC ${res.status}`);
  return res.json();
}

const scryImg = name => `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(name)}`;

async function topCommanders(period) {
  if (!/^(week|month|year)$/.test(period)) period = 'week';
  const data = await edhrecJson(`commanders/${period}`);
  const lists = data?.container?.json_dict?.cardlists || [];
  const views = lists.flatMap(l => l.cardviews || []);
  return views.slice(0, 60).map(v => ({
    name: v.name, slug: v.sanitized || v.url?.split('/').pop(), decks: v.num_decks || v.inclusion || null,
    image: scryImg(v.name),
  })).filter(c => c.slug);
}

async function averageDeck(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Bad commander');
  const data = await edhrecJson(`average-decks/${slug}`);
  // Find a decklist: the page carries an array of "1 Card Name" strings.
  let lines = null;
  // Current format: deck.cards = { Land: [["Mountain", 30], ...], Creature: [...] }
  if (data?.deck?.cards && typeof data.deck.cards === 'object') {
    lines = Object.values(data.deck.cards).flat().filter(x => Array.isArray(x) && typeof x[0] === 'string').map(([n, q]) => `${q || 1} ${n}`);
  }
  if (!lines) (function walk(o) {
    if (lines || !o || typeof o !== 'object') return;
    if (Array.isArray(o) && o.length > 40 && o.every(x => typeof x === 'string' && /^\d+\s+\S/.test(x))) { lines = o; return; }
    for (const k of Object.keys(o)) walk(o[k]);
  })(data);
  const commander = data?.container?.json_dict?.card?.name || data?.header?.replace(/^Average Deck for\s+/i, '').replace(/\s*\(.*$/, '') || null;
  let cards;
  if (lines) {
    cards = lines.map(l => { const m = l.match(/^(\d+)\s+(.+)$/); return { qty: +m[1], name: m[2].trim(), board: 'main' }; });
  } else {
    const views = (data?.container?.json_dict?.cardlists || []).flatMap(l => l.cardviews || []);
    cards = views.map(v => ({ qty: 1, name: v.name, board: 'main' }));
  }
  if (commander) {
    const c = cards.find(x => x.name.toLowerCase() === commander.toLowerCase());
    if (c) c.board = 'commander'; else cards.unshift({ qty: 1, name: commander, board: 'commander' });
  }
  if (!cards.length) throw new Error('No average deck found');
  return { commander, cards };
}

// Suggestions for a commander: EDHREC's lists (High Synergy, Top Cards, Creatures, …) with how often
// each card is played (share of decks) and its synergy with this commander.
async function commanderRecs(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Bad commander');
  const data = await edhrecJson(`commanders/${slug}`);
  const lists = data?.container?.json_dict?.cardlists || [];
  const out = [];
  const seen = new Set();
  for (const l of lists) {
    const cat = String(l.header || l.tag || 'Cards').replace(/\s*\(\d+\)\s*$/, '');
    if (/^new cards$/i.test(cat)) continue;
    for (const v of (l.cardviews || []).slice(0, 20)) {
      if (!v?.name || seen.has(v.name)) continue;
      seen.add(v.name);
      const pct = v.potential_decks ? (v.num_decks || v.inclusion || 0) / v.potential_decks : 0;
      out.push({ name: v.name, cat, pct: Math.round(pct * 1000) / 1000, syn: Math.round((v.synergy || 0) * 1000) / 1000 });
    }
  }
  if (!out.length) throw new Error('No suggestions for this commander');
  return out.slice(0, 220);
}

// Decks that play a card: EDHREC's top (and newest) commanders for it, with how many of each
// commander's decks run it, plus how often it's played overall.
async function cardDecks(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Bad card');
  const data = await edhrecJson(`cards/${slug}`);
  const dict = data?.container?.json_dict || {};
  const lists = dict.cardlists || [];
  const pick = tag => (lists.find(l => l.tag === tag)?.cardviews || []).map(v => ({
    name: v.name, slug: v.sanitized || v.slug, decks: v.num_decks || 0, of: v.potential_decks || 0,
    pct: v.potential_decks ? Math.round((v.num_decks / v.potential_decks) * 1000) / 10 : null,
    image: scryImg(v.name),
  })).filter(c => c.slug);
  const card = dict.card || {};
  return {
    name: card.name || null,
    decks: card.num_decks ?? card.inclusion ?? null, of: card.potential_decks ?? null,
    top: pick('topcommanders').slice(0, 24), newest: pick('newcommanders').slice(0, 8),
  };
}

/* ---------------- deck imports ---------------- */

// Printing details so imported decks keep the exact version (and foil) you chose.
const printImg = (id) => id ? `https://cards.scryfall.io/normal/front/${id[0]}/${id[1]}/${id}.jpg` : null;
const FINISH = { nonFoil: 'nonfoil', foil: 'foil', etched: 'etched', normal: 'nonfoil', Normal: 'nonfoil', Foil: 'foil', Etched: 'etched' };
const FINISH_LABEL = { nonfoil: 'Non-foil', foil: 'Foil', etched: 'Etched' };
function printOf(id, set, cn, finish) {
  if (!id) return undefined;
  const f = FINISH[finish] || 'nonfoil';
  return { key: 'mtg:' + id, id, setCode: String(set || '').toUpperCase(), number: String(cn || ''), image: printImg(id), finish: f, finishLabel: FINISH_LABEL[f] };
}
const tidyTags = (list) => [...new Set((list || []).map((t) => String(t).trim()).filter((t) => t && t.length <= 24 && !/^(commander|maybeboard|sideboard|mainboard|deck|lands?)$/i.test(t)))].slice(0, 6);

async function importDeck(link) {
  let m;
  if ((m = link.match(/archidekt\.com\/(?:api\/)?decks\/(\d+)/))) {
    const res = await fetch(`https://archidekt.com/api/decks/${m[1]}/`, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`Archidekt ${res.status} (is the deck public?)`);
    const d = await res.json();
    // Categories that aren't in the deck (Maybeboard, Sideboard…) are flagged by Archidekt.
    const outCats = new Set((d.categories || []).filter((c) => c.includedInDeck === false).map((c) => c.name));
    const cards = (d.cards || []).map((c) => {
      const cats = c.categories || [];
      const board = cats.includes('Commander') ? 'commander' : cats.some((x) => outCats.has(x) || /maybeboard|sideboard/i.test(x)) ? 'maybe' : 'main';
      const tags = tidyTags(cats);
      return {
        qty: c.quantity, name: c.card?.oracleCard?.name || c.card?.name, board,
        print: printOf(c.card?.uid, c.card?.edition?.editioncode, c.card?.collectorNumber, c.modifier),
        ...(tags.length && board !== 'commander' ? { tags } : {}),
      };
    }).filter((c) => c.name);
    return { name: d.name, game: 'mtg', commander: cards.find((c) => c.board === 'commander')?.name || '', cards, tags: [...new Set(cards.flatMap((c) => c.tags || []))] };
  }
  if ((m = link.match(/moxfield\.com\/decks\/([\w-]+)/))) {
    const res = await fetch(`https://api2.moxfield.com/v3/decks/all/${m[1]}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (res.status === 404) throw new Error('Moxfield couldn\'t find that deck. Check the link, and make sure the deck is Public or Unlisted (not Private).');
    if (!res.ok) throw new Error(`Moxfield blocked the import (${res.status}). In Moxfield use Export → Copy as plain text, then paste the list.`);
    const d = await res.json();
    const boards = d.boards || {};
    const authorTags = d.authorTags || {};
    const take = (b, board) => Object.values(boards[b]?.cards || {}).map((c) => {
      const name = c.card?.name;
      const tags = tidyTags(authorTags[name]);
      return {
        qty: c.quantity, name, board,
        print: printOf(c.card?.scryfall_id, c.card?.set, c.card?.cn, c.finish || (c.isFoil ? 'foil' : 'nonFoil')),
        ...(tags.length && board !== 'commander' ? { tags } : {}),
      };
    });
    const cards = [...take('commanders', 'commander'), ...take('companions', 'main'), ...take('mainboard', 'main'), ...take('maybeboard', 'maybe'), ...take('sideboard', 'maybe')].filter((c) => c.name);
    // The same card can be in the maybeboard and sideboard: keep one maybe line.
    const seen = new Set();
    const dedup = cards.filter((c) => c.board !== 'maybe' || (!seen.has(c.name) && seen.add(c.name)));
    return { name: d.name, game: 'mtg', format: d.format, commander: dedup.find((c) => c.board === 'commander')?.name || '', cards: dedup, tags: [...new Set(dedup.flatMap((c) => c.tags || []))] };
  }
  throw new Error('Paste a Moxfield or Archidekt deck link');
}

/* ---------------- Pokémon meta ---------------- */

async function pokemonMeta() {
  const res = await fetch('https://limitlesstcg.com/decks?format=standard', { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Limitless ${res.status}`);
  const html = await res.text();
  const rows = html.match(/<tr[\s\S]*?<\/tr>/g) || [];
  const out = [];
  for (const r of rows) {
    const a = r.match(/href="(\/decks\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const name = clean(a[2]);
    if (!name) continue;
    const share = (r.match(/(\d+(?:\.\d+)?)\s*%/) || [])[0] || '';
    const count = (clean(r).match(/\b(\d{1,5})\b(?=[^%]*$)/) || [])[1] || null;
    if (!out.some(x => x.url.endsWith(a[1]))) out.push({ name, url: 'https://limitlesstcg.com' + a[1], share: share ? share + ' of meta' : '', count });
  }
  return out.slice(0, 30);
}

/* ---------------- daily price snapshot ---------------- */

// Prices the tracked cards (owned or wishlisted by anyone) that haven't been priced today, in batches.
// Each call works for up to ~100 s, records what it finished, then starts the next call itself
// until nothing is left. Safe to call any number of times: finished cards are skipped.
async function snapshotPrices(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return { skipped: 'Supabase env not available' };
  const started = Date.now(), BUDGET = 100_000;
  const day = new Date().toISOString().slice(0, 10);
  const names = await refreshPokemonNames().catch(e => ({ error: String(e.message || e) }));
  const res = await sbFetch('rpc/toploader_cards_due', { method: 'POST', body: JSON.stringify({ p_limit: 1500 }) });
  if (!res.ok) throw new Error('Supabase ' + res.status);
  const due: string[] = (await res.json()).map(r => (typeof r === 'string' ? r : r.toploader_cards_due)).filter(Boolean);
  const rows = [], done: string[] = [];
  const camel = k => ({ 'reverse-holofoil': 'reverseHolofoil', '1st-edition-holofoil': '1stEditionHolofoil', '1st-edition': '1stEditionNormal', '1st-edition-normal': '1stEditionNormal', 'unlimited-holofoil': 'unlimitedHolofoil' }[k] || k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
  const poke = due.filter(k => k.startsWith('pokemon:'));
  const mtg = due.filter(k => k.startsWith('mtg:'));
  // MTG first: 75 cards per Scryfall request, so it's quick.
  for (let i = 0; i < mtg.length && Date.now() - started < BUDGET; i += 75) {
    const batch = mtg.slice(i, i + 75);
    const r = await fetch('https://api.scryfall.com/cards/collection', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Accept: 'application/json' },
      body: JSON.stringify({ identifiers: batch.map(k => ({ id: k.slice(4) })) }),
    });
    if (!r.ok) { await new Promise(r2 => setTimeout(r2, 1000)); continue; }
    for (const c of (await r.json()).data || []) {
      const p = c.prices || {};
      if (p.usd) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'nonfoil', price: +p.usd });
      if (p.usd_foil) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'foil', price: +p.usd_foil });
      if (p.usd_etched) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'etched', price: +p.usd_etched });
    }
    done.push(...batch);
    await new Promise(r2 => setTimeout(r2, 120));
  }
  // Pokémon from TCGdex, 10 at a time.
  for (let i = 0; i < poke.length && Date.now() - started < BUDGET; i += 10) {
    const batch = poke.slice(i, i + 10);
    const got = await Promise.all(batch.map(k => fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(k.slice(8))}`).then(r => (r.ok ? r.json() : null)).catch(() => null)));
    for (const c of got) {
      if (!c) continue;
      for (const [k, p] of Object.entries(c.pricing?.tcgplayer || {})) {
        if (!p || typeof p !== 'object') continue;
        const price = p.marketPrice ?? p.midPrice ?? p.lowPrice;
        if (price != null && price >= 0) rows.push({ card_key: 'pokemon:' + c.id, day, finish: camel(k), price });
      }
    }
    done.push(...batch);
  }
  for (let i = 0; i < rows.length; i += 1000) {
    await sbFetch('toploader_prices?on_conflict=card_key,day,finish', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + 1000)),
    });
  }
  for (let i = 0; i < done.length; i += 1000) {
    await sbFetch('toploader_snapshot_done?on_conflict=card_key,day', {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(done.slice(i, i + 1000).map(card_key => ({ card_key, day }))),
    });
  }
  // More left (or the due list was capped): start the next batch in the background.
  const more = done.length < due.length || due.length >= 1500;
  if (more && done.length > 0 && env.SUPABASE_ANON_KEY) {
    const next = fetch(`${env.SUPABASE_URL}/functions/v1/toploader-feeds/snapshot`, { headers: { Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` } }).catch(() => {});
    // @ts-ignore EdgeRuntime is provided by Supabase
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(next);
  }
  return { day, due: due.length, priced: done.length, rows: rows.length, more, names, seconds: Math.round((Date.now() - started) / 1000) };
}

// Weekly: refresh the list of every Pokémon card name the scanner snaps readings to.
async function refreshPokemonNames() {
  const r = await sbFetch('toploader_meta?key=eq.pokemon_names&select=updated_at');
  const row = r.ok ? (await r.json())[0] : null;
  if (row && Date.now() - new Date(row.updated_at).getTime() < 7 * 864e5) return { fresh: true };
  const res = await fetch('https://api.tcgdex.net/v2/en/cards', { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('TCGdex ' + res.status);
  const list = await res.json();
  const names = [...new Set(list.filter(c => c?.name && !/^(A\d|P-A)/.test(c.id || '')).map(c => c.name))].sort();
  if (names.length < 1000) throw new Error('names list looks incomplete');
  await sbFetch('toploader_meta?on_conflict=key', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ key: 'pokemon_names', value: names, updated_at: new Date().toISOString() }]),
  });
  return { refreshed: names.length };
}

/* ---------------- commander bracket ---------------- */

// body: {commanders: [name], main: [{card, quantity}]}
async function bracket(body) {
  const commanders = (body.commanders || []).slice(0, 4).map(n => ({ card: String(n).slice(0, 200) }));
  const main = (body.main || []).slice(0, 250).map(c => ({ card: String(c.card).slice(0, 200), quantity: Math.max(1, Math.min(99, c.quantity | 0 || 1)) }));
  const res = await fetch('https://backend.commanderspellbook.com/estimate-bracket', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ commanders, main }),
  });
  if (!res.ok) throw new Error(`Commander Spellbook ${res.status}`);
  const d = await res.json();
  return {
    tag: d.bracketTag,
    cards: (d.cards || []).filter(c => c.banned || c.gameChanger || c.massLandDenial || c.extraTurn)
      .map(c => ({ name: c.card?.name, banned: !!c.banned, gameChanger: !!c.gameChanger, massLandDenial: !!c.massLandDenial, extraTurn: !!c.extraTurn })),
    combos: (d.combos || []).filter(c => c.relevant !== false).slice(0, 30).map(c => ({
      id: c.combo?.id,
      cards: (c.combo?.uses || []).map(u => u.card?.name),
      produces: (c.combo?.produces || []).map(f => f.feature?.name).slice(0, 4),
      twoCard: !!c.definitelyTwoCard, maybeTwoCard: !!c.arguablyTwoCard, speed: c.speed ?? null,
      lock: !!c.lock, extraTurn: !!c.extraTurn, massLandDenial: !!c.massLandDenial,
    })),
  };
}

// Combos the deck is one card away from (Commander Spellbook "find my combos").
// body: {commanders: [name], main: [{card, quantity}]}
async function nearCombos(body) {
  const commanders = (body.commanders || []).slice(0, 4).map(n => ({ card: String(n).slice(0, 200) }));
  const main = (body.main || []).slice(0, 250).map(c => ({ card: String(c.card).slice(0, 200), quantity: 1 }));
  const have = new Set([...commanders, ...main].map(c => c.card.toLowerCase()));
  const res = await fetch('https://backend.commanderspellbook.com/find-my-combos', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ commanders, main }),
  });
  if (!res.ok) throw new Error(`Commander Spellbook ${res.status}`);
  const d = await res.json();
  const almost = (d.results?.almostIncluded || []).filter(c => c.legalities?.commander !== false);
  return {
    combos: almost.sort((a, b) => (b.popularity || 0) - (a.popularity || 0)).slice(0, 40).map(c => {
      const cards = (c.uses || []).map(u => u.card?.name).filter(Boolean);
      return {
        id: c.id, cards, missing: cards.filter(n => !have.has(n.toLowerCase()) && !have.has(n.split(' // ')[0].toLowerCase())),
        produces: (c.produces || []).map(f => f.feature?.name).filter(Boolean).slice(0, 3),
        twoCard: cards.length <= 2, popularity: c.popularity || 0, mana: c.manaValueNeeded ?? null,
      };
    }).filter(c => c.missing.length === 1),
  };
}

/* ---------------- helpers ---------------- */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

function cors(res, origin) {
  const r = new Response(res.body, res);
  r.headers.set('Access-Control-Allow-Origin', origin && originOk(origin) ? origin : ORIGINS[0]);
  r.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  r.headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
  r.headers.set('Vary', 'Origin');
  return r;
}
