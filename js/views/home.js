// Home: the hub. A greeting and search, one card to pick up where you left off, then a tile for
// every part of the app with one live number each, your decks (or sets) in a row, and what other
// players are building. No feeds of recent pulls, no weekly stats: get where you're going fast.
import { gameOn, activeGame } from '../config.js';
import { myProfile, friendsList } from '../social.js';
import { esc, money, pct, deltaHtml, sparkline, timeAgo, toast, modal } from '../ui.js';
import { items, portfolio, snaps, unitValue, card, localHistory, state, save, priceAlerts, decks, showPrices, wants, getRecord } from '../store.js';
import { coverage, norm } from '../decklist.js';
import { tracked, progress } from '../sets.js';
import { workerEnabled, getNews, getHotCommanders, getPokemonMeta } from '../api/feeds.js';
import { refreshPrices } from '../api/cards.js';
import { openSearch } from './add.js';
import { searchBox, wireSearch } from './usearch.js';

let root, searching = false, range = 30;
const RANGES = [[7, '7D'], [30, '30D'], [90, '90D'], [365, '1Y'], [0, 'ALL']];

export function render(el) { root = el; draw(); }

// Pull to refresh: fetch fresh prices for everything.
export async function onPull() {
  if (!items().length) return;
  try { const n = await refreshPrices(); toast(`Prices updated for ${n} cards`); }
  catch { toast("Couldn't update prices. Try again in a moment."); }
}
// Don't redraw under someone who's typing a search; the results update themselves.
export function refresh() { if (root?.isConnected && !searching) draw(); }

// % change for a card over ~7 days: our own history first, then Cardmarket averages (Pokémon).
export function cardMove(item) {
  const hist = localHistory(item.key, item.finish);
  if (hist.length >= 2) {
    const cutoff = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const base = hist.find(p => p.d >= cutoff) || hist[0];
    const lastP = hist[hist.length - 1];
    if (base !== lastP && base.v) return { change: (lastP.v - base.v) / base.v, src: 'tracked' };
  }
  const t = card(item.key)?.trend;
  if (t?.avg7 && t?.avg30) return { change: (t.avg7 - t.avg30) / t.avg30, src: '7d vs 30d avg' };
  return null;
}

const I = {
  scan: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="9" y="7.5" width="6" height="9" rx="1"/>',
  collection: '<rect x="3.5" y="4" width="7" height="9.5" rx="1.2"/><rect x="13.5" y="4" width="7" height="9.5" rx="1.2"/><path d="M3.5 17.5h17M3.5 20.5h17"/>',
  decks: '<rect x="6" y="3.5" width="11" height="15" rx="1.5"/><path d="M4 7v12.5A1.5 1.5 0 0 0 5.5 21H14"/>',
  sets: '<rect x="4" y="4" width="7" height="7" rx="1.2"/><rect x="13" y="4" width="7" height="7" rx="1.2"/><rect x="4" y="13" width="7" height="7" rx="1.2"/><path d="M14 16.5h5M16.5 14v5"/>',
  want: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
  friends: '<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="10" r="2.5"/><path d="M15.5 14.6A4.5 4.5 0 0 1 21 19"/>',
  news: '<rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M8 9h8M8 12.5h8M8 16h5"/>',
  value: '<path d="M4 17l5-5 4 3 7-8"/><path d="M15 7h5v5"/>',
  build: '<rect x="3.5" y="6" width="9" height="13" rx="1.4"/><path d="M16 4v8M12 8h8"/>',
  import: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
};
const icon = (k, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;

// The one thing to pick up next: the deck you were just building, a deck or set close to done,
// a price target that hit. Plus a couple of smaller "also" items.
function nextUp(game) {
  const out = [];
  try {
    const last = JSON.parse(localStorage.getItem('toploader:lastBuild') || 'null');
    const id = last?.id;
    const d = id && !getRecord(id)?.deleted && getRecord(id)?.data;
    if (d && d.game === game && Date.now() - last.t < 7 * 864e5) {
      const n = d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);
      out.push({ k: 'Keep building', title: d.name, sub: `${n} ${n === 1 ? 'card' : 'cards'}${d.format === 'commander' || d.commander ? ' of 100' : ''} · ${timeAgo(new Date(last.t).toISOString())}`, href: '#/build/' + encodeURIComponent(id), cta: 'Open builder', img: deckImg(d), pct: d.commander ? Math.min(1, n / 100) : null, score: 200 });
    }
  } catch { /* nothing to resume */ }
  for (const { w, price } of priceAlerts()) {
    if (w.game !== game) continue;
    out.push({ k: 'Price target hit', title: w.name, sub: `${money(price)} · your target ${money(w.target)}`, href: '#/card/' + encodeURIComponent(w.key), cta: 'See card', img: card(w.key)?.image || w.image, score: 120 });
  }
  if (game === 'mtg') for (const d of decks()) {
    if (d.game !== 'mtg' || out.some(o => o.title === d.name)) continue;
    const n = d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);
    const cmd = d.format === 'commander' || d.cards.some(c => c.board === 'commander');
    if (cmd && n < 100) { out.push({ k: 'Finish a deck', title: d.name, sub: `${100 - n} to go`, href: '#/deck/' + encodeURIComponent(d.id), cta: 'Finish it', img: deckImg(d), pct: n / 100, score: 60 + n / 4 }); continue; }
    const cv = coverage(d);
    const miss = cv.total - cv.have;
    if (cv.total && miss && miss <= 15) out.push({ k: 'Almost built', title: d.name, sub: `${miss} ${miss === 1 ? 'card' : 'cards'} left to get`, href: '#/deck/' + encodeURIComponent(d.id), cta: 'See what’s missing', img: deckImg(d), pct: cv.pct, score: 40 + cv.pct * 30 });
  }
  for (const t of tracked()) {
    if (t.game !== game) continue;
    const entry = state.setCache?.[t.key];
    if (!entry) continue;
    const pr = progress(entry, 'set');
    if (!pr.total || pr.have === pr.total) continue;
    out.push({ k: 'Complete a set', title: entry.set.name, sub: `${pr.have} of ${pr.total} · ${pr.total - pr.have} to go`, href: `#/set/${t.game}/${encodeURIComponent(t.setId)}`, cta: 'Open set', img: entry.set.logo || entry.set.symbol, logo: true, pct: pr.pct, score: 45 + pr.pct * 40 });
  }
  return out.sort((a, b) => b.score - a.score);
}

function heroHtml(n, empty) {
  if (empty) return `<section class="hb-hero start">
      <div class="hb-hero-body"><span class="hb-k">Start here</span><h2>Build your ${gameOn('pokemon') ? 'binder' : 'collection'}</h2>
        <p>Scan your cards, import from another app, or search by name.</p>
        <div class="hb-start">
          <a class="btn primary" href="#/scan">${icon('scan')}Scan</a>
          <button class="btn" id="hb-import">${icon('import')}Import</button>
          <button class="btn" id="hb-add">${icon('search')}Search</button>
        </div></div>
    </section>`;
  if (!n) return '';
  return `<a class="hb-hero" href="${esc(n.href)}">
      ${n.img && !n.logo ? `<img class="hb-art" src="${esc(artCrop(n.img))}" alt=""><img class="hb-card" src="${esc(n.img)}" alt="" loading="lazy">` : n.img ? `<img class="hb-logo" src="${esc(n.img)}" alt="">` : ''}
      <div class="hb-hero-body"><span class="hb-k">${esc(n.k)}</span><h2>${esc(n.title)}</h2><p>${esc(n.sub)}</p>
        ${n.pct != null ? `<span class="hb-bar"><i style="width:${Math.round(n.pct * 100)}%"></i></span>` : ''}
        <span class="hb-cta">${esc(n.cta)} <b aria-hidden="true">›</b></span></div>
    </a>`;
}

function draw() {
  const game = activeGame();
  const poke = game === 'pokemon';
  const its = items().filter(i => i.game === game);
  const empty = !its.length;
  const count = its.reduce((t, i) => t + (i.qty || 1), 0);
  const sets = new Set(its.map(i => i.setCode || i.set || '')).size;
  const myDecks = decks().filter(d => d.game === game);
  const complete = myDecks.filter(d => { const cv = coverage(d); return cv.total && cv.have === cv.total; }).length;
  const tr = tracked().filter(t => t.game === game);
  const best = tr.map(t => state.setCache?.[t.key]).filter(Boolean).map(e => progress(e, 'set')).sort((a, b) => b.pct - a.pct)[0];
  const ws = wants().filter(w => w.game === game);
  const alerts = priceAlerts().filter(a => a.w.game === game).length;
  const next = nextUp(game);
  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = (myProfile()?.name || '').trim().split(/\s+/)[0];
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  const tile = (href, k, label, stat, sub = '', cls = '', badge = '') => `<a class="hb-tile ${cls}" href="${href}"${href.startsWith('#') ? '' : ' role="button"'}>
      <span class="hb-ic">${icon(k)}</span>${badge ? `<span class="hb-badge">${badge}</span>` : ''}
      <span class="hb-l">${label}</span><span class="hb-s">${stat}</span>${sub ? `<span class="hb-sub">${sub}</span>` : ''}</a>`;

  root.innerHTML = `
    <header class="hb-top"><div><div class="hb-date">${esc(today)}</div><h1 class="h-hello">${hello}${name ? `, ${esc(name)}` : ''}</h1></div></header>
    ${searchBox('hs')}
    ${heroHtml(next[0], empty)}
    ${next.length > 1 ? `<div class="hb-also">${next.slice(1, 4).map(n => `<a href="${esc(n.href)}"><span class="hb-k">${esc(n.k)}</span><b>${esc(n.title)}</b><small>${esc(n.sub)}</small></a>`).join('')}</div>` : ''}

    <nav class="hb-grid" aria-label="Toploader">
      ${poke ? bigTile({ href: '#/collection', k: 'collection', label: 'Binder', stat: count ? `${count.toLocaleString()} ${count === 1 ? 'card' : 'cards'}` : 'Empty', sub: count ? `${sets} ${sets === 1 ? 'set' : 'sets'} · tap to browse` : 'Add your first cards', slides: shuffle(its.filter(i => i.image)).slice(0, 6).map(i => ({ src: i.image.replace('/low.webp', '/high.webp'), name: i.name, full: true })) })
        : bigTile({ href: '#/decks', k: 'decks', label: 'Decks', stat: myDecks.length ? `${myDecks.length} ${myDecks.length === 1 ? 'deck' : 'decks'}` : 'Start one', sub: myDecks.length ? 'Build, tune and finish' : 'Build from your collection', slides: shuffle(myDecks.map(d => ({ src: artCrop(deckImg(d)), name: d.name })).filter(x => x.src)).slice(0, 6), action: '<button class="hb-pill" id="hb-new2">+ New deck</button>' })}
      ${poke
        ? tile('#/sets', 'sets', 'Sets', tr.length ? `${tr.length} tracking` : 'Browse', best ? `Best: ${Math.round(best.pct * 100)}% done` : 'Pick a set to complete')
        : tile('#/collection', 'collection', 'Collection', count ? count.toLocaleString() : 'Empty', count ? `${sets} ${sets === 1 ? 'set' : 'sets'}` : 'Add your first cards')}
      ${tile('#/scan', 'scan', 'Scan', 'Add cards', 'One, a stack, or a deck')}
      ${poke
        ? tile('#/decks', 'decks', 'Decks', myDecks.length ? String(myDecks.length) : 'Meta', myDecks.length ? 'Your lists' : 'Top decks right now')
        : tile('#/sets', 'sets', 'Sets', tr.length ? `${tr.length} tracking` : 'Browse', best ? `Best: ${Math.round(best.pct * 100)}% done` : 'Complete a set')}
      ${tile('#/wishlist', 'want', 'Wishlist', ws.length ? String(ws.length) : 'None yet', alerts ? `${alerts} hit your price` : ws.length ? 'Cards you\u2019re after' : 'Save cards you want', '', alerts ? String(alerts) : '')}
      ${tile('#/friends', 'friends', 'Friends', myProfile() ? '<span id="hb-fr">…</span>' : 'Invite', myProfile() ? '<span id="hb-fr-sub">Trades and shared decks</span>' : 'See their binders and trade')}
      ${tile('#/news', 'news', 'News', '<span id="hb-news">Today</span>', '<span id="hb-news-sub">Spoilers, sets and the meta</span>', 'hb-news')}
      ${poke && !empty ? `<button class="hb-tile hb-wide" id="hb-value"><span class="hb-ic">${icon('value')}</span><span class="hb-l">Prices</span><span class="hb-s">${showPrices() ? money(portfolio().poke || 0, { cents: false }) : 'Market'}</span><span class="hb-sub">How your cards' prices moved</span></button>` : ''}
    </nav>

    ${!poke ? `<h2 class="hb-h">Your decks <a class="small" href="#/decks">All</a></h2>
      <div class="hb-decks">${[...myDecks].sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')).slice(0, 10).map(deckCard).join('')}
        <button class="hb-deck add" id="hb-new"><span>+</span>New deck</button></div>` : ''}
    ${poke && tr.length ? `<h2 class="hb-h">Your sets <a class="small" href="#/sets">All</a></h2><div class="hb-sets">${tr.map(setCard).join('')}</div>` : ''}
    <div id="h-pop"></div>`;

  wireSearch(root, 'hs', { onActive: a => { searching = a; } });
  root.querySelector('#hb-import')?.addEventListener('click', async () => (await import('./import.js')).openImport());
  root.querySelector('#hb-add')?.addEventListener('click', () => openSearch());
  root.querySelector('#hb-value')?.addEventListener('click', openMarket);
  const newDeck = async () => (await import('./decks.js')).openNewDeck();
  root.querySelector('#hb-build')?.addEventListener('click', newDeck);
  root.querySelector('#hb-new')?.addEventListener('click', newDeck);
  root.querySelector('#hb-new2')?.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); newDeck(); });
  fillLive(game);
  startSlides();
  drawPopular();
}

// A deck's picture: its own, else its commander's, else its first card's.
const named = n => `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(n.split(' // ')[0])}`;
const deckImg = d => d.image || (() => {
  const c = d.cards.find(x => x.board === 'commander') || d.cards.find(x => x.board !== 'maybe');
  if (!c) return null;
  return c.print?.image || d.priced?.[norm(c.name)]?.image || (d.game === 'mtg' ? named(c.name) : null);
})();

// The big tile: what this side of the app is mostly about (decks for Magic, the binder for Pokémon).
// The big tile: what this side of the app is mostly about (decks for Magic, the binder for Pokémon).
// Your decks' commander art fills it edge to edge, drifting slowly, and crossfades to the next deck.
function bigTile({ href, k, label, stat, sub, slides = [], action = '' }) {
  return `<a class="hb-tile hb-big${slides.length ? ' has-art' : ''}" href="${href}">
    ${slides.length ? `<span class="hb-slides">${slides.map((x, i) => `<img class="${i === 0 ? 'on' : ''}${x.full ? ' full' : ''}" src="${esc(x.src)}" alt="" ${i ? 'loading="lazy"' : ''} data-name="${esc(x.name)}">`).join('')}</span>` : ''}
    <span class="hb-ic">${icon(k)}</span>
    <span class="hb-big-body">${slides.length > 0 && !slides[0].full ? `<span class="hb-now" id="hb-now">${esc(slides[0].name)}</span>` : ''}<span class="hb-l">${label}</span><span class="hb-s">${stat}</span><span class="hb-sub">${sub}</span>${action}</span></a>`;
}
const shuffle = a => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
// The art-only crop of a Scryfall picture (no frame or text), for full-bleed backgrounds.
const artCrop = u => !u ? null
  : /cards\.scryfall\.io\//.test(u) ? u.replace(/\/(normal|large|small|png|border_crop)\//, '/art_crop/').replace(/\.png(\?|$)/, '.jpg$1')
  : /api\.scryfall\.com\/cards\/named/.test(u) ? u.replace(/version=[a-z_]+/, 'version=art_crop')
  : u;
let slideTimer = null;
function startSlides() {
  clearInterval(slideTimer);
  const box = root.querySelector('.hb-slides');
  const imgs = box ? [...box.querySelectorAll('img')] : [];
  if (imgs.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let i = 0;
  slideTimer = setInterval(() => {
    if (!box.isConnected) return clearInterval(slideTimer);
    if (document.hidden) return;
    imgs[i].classList.remove('on');
    i = (i + 1) % imgs.length;
    imgs[i].classList.add('on');
    const now = root.querySelector('#hb-now');
    if (now) { now.classList.remove('in'); void now.offsetWidth; now.textContent = imgs[i].dataset.name; now.classList.add('in'); }
  }, 5200);
}

function deckCard(d) {
  const n = d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);
  const cmd = d.format === 'commander' || d.cards.some(c => c.board === 'commander');
  const cv = coverage(d);
  const status = cmd && n < 100 ? `${n}/100` : cv.total && cv.have < cv.total ? `${cv.total - cv.have} to get` : 'Ready';
  return `<a class="hb-deck" href="#/deck/${encodeURIComponent(d.id)}">
    <span class="hb-deck-art">${deckImg(d) ? `<img src="${esc(deckImg(d))}" alt="" loading="lazy">` : ''}</span>
    <span class="hb-deck-meta"><b>${esc(d.name)}</b><small class="${status === 'Ready' ? 'ok' : ''}">${status === 'Ready' ? '✓ ' : ''}${esc(status)}</small></span></a>`;
}
function setCard(t) {
  const e = state.setCache?.[t.key];
  if (!e) return '';
  const pr = progress(e, 'set');
  return `<a class="hb-set" href="#/set/${t.game}/${encodeURIComponent(t.setId)}">
    ${e.set.logo ? `<img src="${esc(e.set.logo)}" alt="" loading="lazy">` : `<b>${esc(e.set.name)}</b>`}
    <span class="hb-ring" style="--p:${Math.round(pr.pct * 100)}%"><i>${Math.round(pr.pct * 100)}%</i></span>
    <small>${pr.have}/${pr.total}</small></a>`;
}

// Numbers that need the network: friends and the newest headline.
async function fillLive(game) {
  if (myProfile()) friendsList().then(list => {
    const el = root.querySelector('#hb-fr'); if (!el?.isConnected) return;
    const fr = (list || []).filter(f => f.status === 'friends' || f.status === 'accepted').length;
    const req = (list || []).filter(f => f.status === 'incoming').length;
    el.textContent = fr ? String(fr) : 'Invite';
    root.querySelector('#hb-fr-sub').textContent = req ? `${req} new request${req === 1 ? '' : 's'}` : fr ? 'Binders, trades, decks' : 'See their binders and trade';
  }).catch(() => {});
  if (workerEnabled()) getNews().then(list => {
    const n = (list || []).find(x => x.game === game);
    const el = root.querySelector('#hb-news'); if (!n || !el?.isConnected) return;
    el.textContent = timeAgo(n.date);
    root.querySelector('#hb-news-sub').textContent = n.title;
  }).catch(() => {});
}

// What other players are building: top Commanders this week, or the Pokémon meta.
async function drawPopular() {
  const pop = root.querySelector('#h-pop');
  if (!pop || !workerEnabled()) return;
  if (gameOn('mtg')) getHotCommanders('week').then(list => {
    if (!pop.isConnected || !list.length) return;
    pop.innerHTML = `<h2 class="hb-h">Trending commanders <a class="small" href="#/decks">Browse</a></h2><div class="hrow snap hb-pop">${list.slice(0, 12).map((c, i) => `<a class="mv" href="#/decks" data-slug="${esc(c.slug)}" data-name="${esc(c.name)}" data-img="${esc(c.image || '')}">
      ${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : '<img alt="">'}
      <div class="t">${esc(c.name)}</div><div class="small muted">#${i + 1}${c.decks ? ' · ' + c.decks.toLocaleString() + ' decks' : ''}</div></a>`).join('')}</div>`;
    pop.onclick = async e => {
      const t = e.target.closest('[data-slug]'); if (!t) return;
      e.preventDefault();
      (await import('./decks.js')).openAverageDeck(t.dataset.slug, t.dataset.name, t.dataset.img);
    };
  }).catch(() => {});
  else getPokemonMeta().then(list => {
    if (!pop.isConnected || !list.length) return;
    pop.innerHTML = `<h2 class="hb-h">Top decks right now <a class="small" href="#/decks">More</a></h2><div class="list">${list.slice(0, 4).map(d => `<a class="li" target="_blank" rel="noopener" href="${esc(d.url)}">
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">${esc(d.share || '')}</div></div><div class="v small">Lists ↗</div></a>`).join('')}</div>`;
  }).catch(() => {});
}

// Prices live behind their own tile: value over time, movers, most valuable.
function openMarket() {
  const m = modal('<div id="mk"></div>');
  const el = m.el.querySelector('#mk');
  const draw2 = () => {
    const its = items().filter(i => i.game === 'pokemon');
    const all = snaps();
    const since = range ? new Date(Date.now() - range * 864e5).toISOString().slice(0, 10) : '';
    const s = all.filter(x => x.day >= since);
    const value = portfolio().poke || 0;
    const startV = s.length > 1 ? s[0].poke ?? 0 : null;
    const chg = startV != null ? value - startV : null;
    const ranked = its.map(i => ({ i, unit: unitValue(i), move: cardMove(i) }));
    const valuable = [...ranked].sort((a, b) => (b.unit ?? 0) - (a.unit ?? 0)).slice(0, 6);
    const movers = ranked.filter(r => r.move && r.unit >= 0.5 && Math.abs(r.move.change) >= 0.005).sort((a, b) => Math.abs(b.move.change) - Math.abs(a.move.change)).slice(0, 10);
    el.innerHTML = `<h3>Prices <button class="btn sm" data-close>Done</button></h3>
      <div class="hm-value"><span class="small muted">Your binder is worth about</span><b class="mono">${money(value)}</b>${chg != null ? `<span class="small">${deltaHtml(chg, startV)}</span>` : ''}</div>
      <div class="chart-wrap sm">${sparkline(s.map(x => ({ d: x.day, v: x.poke ?? 0 })), { w: 600, h: 90, holo: true })}</div>
      <div class="ranges" id="mk-r">${RANGES.map(([d, l]) => `<button data-r="${d}" class="${d === range ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${movers.length ? `<h3 class="hm-h">Moving this week</h3><div class="hrow snap">${movers.map(moverCard).join('')}</div>` : ''}
      ${valuable.length ? `<h3 class="hm-h">Most valuable</h3><div class="grid h-grid">${valuable.map(r => tile(r.i, r.unit, false, true)).join('')}</div>` : ''}
      <p class="small muted" style="margin-top:12px">Pull down on Home to refresh prices.</p>`;
  };
  el.addEventListener('click', e => { const b = e.target.closest('#mk-r [data-r]'); if (b) { range = Number(b.dataset.r); draw2(); } if (e.target.closest('a[href^="#/card/"]')) m.close(); });
  draw2();
}

function moverCard({ i, unit, move }) {
  const up = move.change > 0;
  return `<a class="mv" href="#/card/${encodeURIComponent(i.key)}">
    <img loading="lazy" src="${esc(i.image || '')}" alt="">
    <div class="t">${esc(i.name)}</div>
    <div class="row"><span class="mono">${money(unit)}</span><span class="delta ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${pct(Math.abs(move.change)).replace('+', '')}</span></div></a>`;
}

export function tile(i, unit, picked = false, price = showPrices()) {
  return `<a class="tile${picked ? ' picked' : ''}" data-item="${esc(i.id || '')}" href="#/card/${encodeURIComponent(i.key)}">
    <div class="img">${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : ''}</div>
    ${i.qty > 1 ? `<span class="badge">×${i.qty}</span>` : ''}${i.grade ? `<span class="badge r">${esc(i.grade)}</span>` : ''}${i.trade ? '<span class="badge trade">Trade</span>' : ''}<span class="pick" aria-hidden="true"></span>
    <div class="meta"><div class="name">${esc(i.name)}</div><div class="set">${esc(i.set || '')} · #${esc(i.number || '')}</div>
      ${price ? `<div class="price"><span>${money(unit)}</span></div>` : ''}</div></a>`;
}
