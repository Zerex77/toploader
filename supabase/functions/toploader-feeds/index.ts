// @ts-nocheck
// Toploader feeds server — Supabase Edge Function (Deno).
// Public, read-only routes (no sign-in needed):
//   GET /news                         merged Pokémon + MTG news from RSS feeds
//   GET /edhrec/commanders?period=    top commanders (week|month|year) from EDHREC
//   GET /edhrec/average/:slug         EDHREC average deck for a commander
//   GET /import?url=                  import a Moxfield or Archidekt deck link
//   GET /pokemon/meta                 current Pokémon TCG meta decks (Limitless)
//   POST /bracket                    Commander bracket data via Commander Spellbook (Game Changers, combos…)
//   GET /snapshot                     daily price snapshot (pg_cron calls this; runs once per day)
// Deployed with verify_jwt = true: callers send the project anon key (the app and pg_cron do).

const env = {
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_SERVICE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  POKEMON_TCG_API_KEY: Deno.env.get('POKEMON_TCG_API_KEY'),
};
let lastSnapshotDay: string | null = null;

// Small in-memory cache (per running instance).
const cache = new Map<string, { t: number; body: string }>();
const TTL = 30 * 60 * 1000;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
  const url = new URL(req.url);
  const key = url.pathname.replace(/^.*\/toploader-feeds/, '') + url.search;
  const cacheable = req.method === 'GET' && !/^\/(import|snapshot)/.test(key);
  const hit = cacheable && cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return cors(new Response(hit.body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Cache': 'hit' } }));
  let res: Response;
  try {
    res = await route(url, env, req);
  } catch (e) {
    res = json({ error: String((e as Error).message || e) }, 502);
  }
  if (cacheable && res.status === 200) {
    const body = await res.text();
    cache.set(key, { t: Date.now(), body });
    res = new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=1800' } });
  }
  return cors(res);
});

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
  if (p === '' || p === '/') return json({ ok: true, routes: ['/news', '/edhrec/commanders', '/edhrec/average/:slug', '/import?url=', '/pokemon/meta'] });
  if (p === '/news') return json(await news());
  if (p === '/edhrec/commanders') return json(await topCommanders(url.searchParams.get('period') || 'week'));
  if (p.startsWith('/edhrec/average/')) return json(await averageDeck(decodeURIComponent(p.split('/').pop())));
  if (p === '/import') return json(await importDeck(url.searchParams.get('url') || ''));
  if (p === '/pokemon/meta') return json(await pokemonMeta());
  if (p === '/snapshot') return json(await snapshotPrices(env));
  if (p === '/bracket' && req.method === 'POST') return json(await bracket(await req.json()));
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

/* ---------------- deck imports ---------------- */

async function importDeck(link) {
  let m;
  if ((m = link.match(/archidekt\.com\/(?:api\/)?decks\/(\d+)/))) {
    const res = await fetch(`https://archidekt.com/api/decks/${m[1]}/`, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`Archidekt ${res.status} (is the deck public?)`);
    const d = await res.json();
    const cards = (d.cards || []).filter(c => !(c.categories || []).some(x => /maybeboard|sideboard/i.test(x))).map(c => ({
      qty: c.quantity, name: c.card?.oracleCard?.name || c.card?.name, board: (c.categories || []).includes('Commander') ? 'commander' : 'main',
    })).filter(c => c.name);
    return { name: d.name, game: 'mtg', commander: cards.find(c => c.board === 'commander')?.name || '', cards };
  }
  if ((m = link.match(/moxfield\.com\/decks\/([\w-]+)/))) {
    const res = await fetch(`https://api2.moxfield.com/v3/decks/all/${m[1]}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Moxfield blocked the import (${res.status}). In Moxfield use Export → Copy as plain text, then paste the list.`);
    const d = await res.json();
    const boards = d.boards || {};
    const take = (b, board) => Object.values(boards[b]?.cards || {}).map(c => ({ qty: c.quantity, name: c.card?.name, board }));
    const cards = [...take('commanders', 'commander'), ...take('companions', 'main'), ...take('mainboard', 'main')].filter(c => c.name);
    return { name: d.name, game: 'mtg', commander: cards.find(c => c.board === 'commander')?.name || '', cards };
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

async function snapshotPrices(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) return { skipped: 'Supabase env not available' };
  const sb = (path, init = {}) => fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const res = await sb('toploader_tracked_cards?select=card_key');
  if (!res.ok) throw new Error('Supabase ' + res.status);
  const keys = (await res.json()).map(r => r.card_key).filter(Boolean);
  const day = new Date().toISOString().slice(0, 10);
  // Run at most once per day, so calling this URL repeatedly costs nothing.
  if (lastSnapshotDay === day) return { skipped: 'already ran today', day };
  lastSnapshotDay = day;
  const rows = [];
  const poke = keys.filter(k => k.startsWith('pokemon:')).map(k => k.slice(8)).slice(0, 1000);
  const mtg = keys.filter(k => k.startsWith('mtg:')).map(k => k.slice(4)).slice(0, 1500);
  // Pokémon prices from TCGdex, 8 cards at a time.
  const camel = k => ({ 'reverse-holofoil': 'reverseHolofoil', '1st-edition-holofoil': '1stEditionHolofoil', '1st-edition': '1stEditionNormal', '1st-edition-normal': '1stEditionNormal', 'unlimited-holofoil': 'unlimitedHolofoil' }[k] || k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
  for (let i = 0; i < poke.length; i += 8) {
    const got = await Promise.all(poke.slice(i, i + 8).map(id => fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null)));
    for (const c of got) {
      if (!c) continue;
      for (const [k, p] of Object.entries(c.pricing?.tcgplayer || {})) {
        if (!p || typeof p !== 'object') continue;
        const price = p.marketPrice ?? p.midPrice ?? p.lowPrice;
        if (price != null) rows.push({ card_key: 'pokemon:' + c.id, day, finish: camel(k), price });
      }
    }
  }
  for (let i = 0; i < mtg.length; i += 75) {
    const r = await fetch('https://api.scryfall.com/cards/collection', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Accept: 'application/json' },
      body: JSON.stringify({ identifiers: mtg.slice(i, i + 75).map(id => ({ id })) }),
    });
    if (!r.ok) continue;
    for (const c of (await r.json()).data || []) {
      const p = c.prices || {};
      if (p.usd) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'nonfoil', price: +p.usd });
      if (p.usd_foil) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'foil', price: +p.usd_foil });
      if (p.usd_etched) rows.push({ card_key: 'mtg:' + c.id, day, finish: 'etched', price: +p.usd_etched });
    }
    await new Promise(r2 => setTimeout(r2, 120));
  }
  for (let i = 0; i < rows.length; i += 1000) {
    await sb('toploader_prices?on_conflict=card_key,day,finish', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + 1000)),
    });
  }
  return { cards: keys.length, rows: rows.length, day };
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

/* ---------------- helpers ---------------- */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

function cors(res) {
  const r = new Response(res.body, res);
  r.headers.set('Access-Control-Allow-Origin', Deno.env.get('ALLOWED_ORIGIN') || '*');
  r.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  r.headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
  r.headers.set('Vary', 'Origin');
  return r;
}
