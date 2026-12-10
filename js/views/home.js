// Home: greeting, what's in your box, quick actions, what to do next, latest pulls, decks, news.
// Deliberately no collection value here: Toploader is about collecting, not the portfolio.
import { gameOn, activeGame } from '../config.js';
import { countTo } from '../motion.js';
import { myProfile, friendFeed } from '../social.js';
import { deckBox } from '../boxview.js';
import { swipeRow, swipeToDelete } from '../swipe.js';
import { esc, money, pct, deltaHtml, sparkline, timeAgo, toast } from '../ui.js';
import { items, portfolio, snaps, unitValue, itemTotal, card, localHistory, state, save, priceAlerts, dismissAlert, decks, showPrices } from '../store.js';
import { coverage } from '../decklist.js';
import { tracked, progress } from '../sets.js';
import { workerEnabled, getNews, getHotCommanders, getPokemonMeta } from '../api/feeds.js';
import { refreshPrices } from '../api/cards.js';
import { openSearch } from './add.js';
import { searchBox, wireSearch } from './usearch.js';

let lastShown = null, lastShownMode = null, booted = false;
let root, range = 30, searching = false, marketOpen = false;
const RANGES = [[7, '7D'], [30, '30D'], [90, '90D'], [365, '1Y'], [0, 'ALL']];

export function render(el) { root = el; draw(); }

// Pull to refresh: fetch fresh prices for everything.
export async function onPull() {
  if (!items().length) return;
  try { const n = await refreshPrices(); toast(`Prices updated for ${n} cards`); }
  catch (e) { toast("Couldn't update prices. Try again in a moment."); }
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

function draw() {
  const its = items();
  const p = portfolio();
  const all = snaps();
  const since = range ? new Date(Date.now() - range * 864e5).toISOString().slice(0, 10) : '';
  const s = all.filter(x => x.day >= since);
  const prevSnap = s.length > 1 ? s[0] : null;
  const change = prevSnap ? p.total - prevSnap.total : null;
  const rangeLabel = RANGES.find(r => r[0] === range)[1];

  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  if (!its.length) {
    const ic = d => `<span class="ic"><svg viewBox="0 0 24 24">${d}</svg></span>`;
    const myDecks = deckRows('all');
    root.innerHTML = `
      <div class="h-top"><div><h1 class="h-hello">${hello}</h1><div class="small muted">${today}</div></div></div>
      ${searchBox('hs')}
      <section class="h-value h-start">
        <div class="label">Your collection</div>
        <div class="lcd${booted ? '' : ' boot'}"><div class="lcd-k">${gameOn('pokemon') ? 'In your binder' : 'In your box'}</div><div class="big">0 <span class="unit">cards</span></div></div>
        <p class="small muted" style="margin:8px 0 12px">${gameOn('pokemon') ? 'Add your first cards to start filling your binder.' : 'Add your first cards to start filling the box.'}</p>
        <div class="start">
          <a class="first" href="#/scan">${ic('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="9" y="7.5" width="6" height="9"/>')}<span><b>Scan cards</b><small>Point your camera. Pile mode handles stacks.</small></span><span class="chev">›</span></a>
          <button id="h-import">${ic('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>')}<span><b>Import a collection</b><small>From Collectr, TCGplayer, ManaBox, Moxfield…</small></span><span class="chev">›</span></button>
          <button id="h-add">${ic('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>')}<span><b>Search by name</b><small>Find any card and add it by hand.</small></span><span class="chev">›</span></button>
        </div>
      </section>
      <div class="home-cols"><div>
        ${myDecks.length ? `<h2>Your decks <a class="small" href="#/decks">All decks</a></h2><div class="list h-decks">${myDecks.join('')}</div>` : ''}
        <div id="h-friends"></div>
        <div id="h-pop"></div>
        <div id="h-meta"></div>
      </div><div>
        <div id="h-news"></div>
      </div></div>`;
    wireSearch(root, 'hs', { onActive: a => { searching = a; } });
    wireDeckSwipe();
    root.querySelector('#h-add').onclick = () => openSearch();
    root.querySelector('#h-import').onclick = async () => (await import('./import.js')).openImport();
    booted = true;
    drawPopular(); drawNews(); drawFriends();
    return;
  }

  const g = state.settings.homeGame || 'all';
  const pick = o => g === 'all' ? o.total : g === 'pokemon' ? o.poke : o.mtg;
  const scoped = g === 'all' ? its : its.filter(i => i.game === g);
  const recent = [...scoped].sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  const scopedCount = scoped.reduce((t, i) => t + (i.qty || 1), 0);
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const thisWeek = scoped.filter(i => (i.addedAt || '') >= weekAgo).reduce((t, i) => t + (i.qty || 1), 0);
  const setCount = new Set(scoped.map(i => i.game + ':' + (i.setCode || i.set || ''))).size;
  const deckCount = decks().filter(d => g === 'all' || d.game === g).length;
  // Cards added on each of the last 14 days, for the little activity bars on the screen.
  const days = Array.from({ length: 14 }, (_, k) => new Date(Date.now() - (13 - k) * 864e5).toISOString().slice(0, 10));
  const perDay = days.map(d => scoped.filter(i => (i.addedAt || '').slice(0, 10) === d).reduce((t, i) => t + (i.qty || 1), 0));
  const peak = Math.max(1, ...perDay);
  const next = upNext(g);
  const myDecks = gameOn('pokemon') ? [] : deckRows(g);
  // Pokémon side is about the collection's value: value readout, movers, most valuable.
  const valueSide = gameOn('pokemon');
  const value = p.poke || 0;
  const startV = prevSnap ? prevSnap.poke ?? 0 : null;
  const chg = startV != null ? value - startV : null;
  const ranked = valueSide ? scoped.map(i => ({ i, unit: unitValue(i), move: cardMove(i) })) : [];
  const valuable = [...ranked].sort((a, b) => (b.unit ?? 0) - (a.unit ?? 0)).slice(0, 6);
  const movers = ranked.filter(r => r.move && r.unit >= 0.5 && Math.abs(r.move.change) >= 0.005).sort((a, b) => Math.abs(b.move.change) - Math.abs(a.move.change)).slice(0, 10);
  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

  root.innerHTML = `
    <div class="h-top"><div><h1 class="h-hello">${hello}</h1>
      <div class="small muted">${today}</div></div></div>
    ${searchBox('hs')}

    <section class="h-value">
      <div class="row"><div class="label">Your collection</div><span class="spacer"></span>
        <div class="seg sm" id="h-game" role="tablist" aria-label="Game">${[['all', 'All'], ['pokemon', 'Pokémon'], ['mtg', 'MTG']].map(([k, l]) => `<button role="tab" aria-selected="${k === g}" data-g="${k}" class="${k === g ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="lcd${booted ? '' : ' boot'}">
        <div class="lcd-k">${valueSide ? 'In your binder' : 'In your box'}</div>
        <div class="big"><span id="h-big">${scopedCount.toLocaleString()}</span> <span class="unit">${scopedCount === 1 ? 'card' : 'cards'}</span></div>
        <div class="lcd-d small">${thisWeek ? `+${thisWeek} this week · ` : ''}${setCount} ${setCount === 1 ? 'set' : 'sets'} · ${deckCount} ${deckCount === 1 ? 'deck' : 'decks'}</div>
        <div class="lcd-bars" aria-label="Cards added each day, last two weeks">${perDay.map((n, k) => `<i style="height:${n ? Math.max(14, Math.round(n / peak * 100)) : 6}%" class="${n ? 'on' : ''}" title="${days[k]}: ${n}"></i>`).join('')}</div>
      </div>
    </section>

    <nav class="h-actions" aria-label="Quick actions">
      <a href="#/scan">${ic('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="9" y="7.5" width="6" height="9" rx="1"/>')}<span>Scan</span></a>
      <button id="h-search">${ic('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>')}<span>Search</span></button>
      <a href="#/sets">${ic('<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><path d="M14 16.5h5M16.5 14v5"/>')}<span>Sets</span></a>
      ${valueSide ? `<a href="#/wishlist">${ic('<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>')}<span>Wishlist</span></a>` : `<a href="#/decks">${ic('<rect x="6" y="3.5" width="11" height="15" rx="1.5"/><path d="M4 7v12.5A1.5 1.5 0 0 0 5.5 21H14"/>')}<span>Decks</span></a>`}
    </nav>

    ${next.length ? `<h2>Up next</h2><div class="hrow snap">${next.map(n => `<a class="nx ${n.kind}" href="${n.href}">
      <span class="k">${esc(n.tag)}</span><b>${esc(n.title)}</b><span class="s">${n.sub}</span>
      ${n.pct != null ? `<span class="bar"><i style="width:${Math.round(n.pct * 100)}%"></i></span>` : ''}</a>`).join('')}</div>` : ''}

    ${valueSide ? setsHtml() : ''}
    <div class="home-cols"><div>
      ${recent.length ? `<h2>Latest pulls <a class="small" href="#/collection">See all</a></h2><div id="h-box"></div>` : ''}
    </div><div>
      ${myDecks.length ? `<h2>Your decks <a class="small" href="#/decks">All decks</a></h2><div class="list h-decks">${myDecks.join('')}</div>` : ''}
      <div id="h-friends"></div>
      <div id="h-news"></div>
      <div id="h-pop"></div>
      <div id="h-meta"></div>
    </div></div>
    ${valueSide ? `<details class="h-market"${showPrices() || marketOpen ? ' open' : ''}>
      <summary><span><b>Prices &amp; value</b><small>How your cards' market prices have moved</small></span><span class="chev" aria-hidden="true">›</span></summary>
      <div class="h-market-body">
        <div class="hm-value"><span class="small muted">Collection value</span><b class="mono">${money(value)}</b>${chg != null ? `<span class="small">${deltaHtml(chg, startV)} past ${rangeLabel.toLowerCase()}</span>` : ''}</div>
        <div class="chart-wrap sm">${sparkline(s.map(x => ({ d: x.day, v: x.poke ?? 0 })), { w: 600, h: 80, holo: true })}</div>
        <div class="ranges" id="h-ranges">${RANGES.map(([d, l]) => `<button data-r="${d}" class="${d === range ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${movers.length ? `<h3 class="hm-h">Movers this week</h3><div class="hrow snap">${movers.map(moverCard).join('')}</div>` : ''}
        ${valuable.length ? `<h3 class="hm-h">Most valuable</h3><div class="grid h-grid">${valuable.slice(0, valuable.length >= 6 ? 6 : 3).map(r => tile(r.i, r.unit)).join('')}</div>` : ''}
      </div></details>` : ''}`;
  root.querySelector('.h-market')?.addEventListener('toggle', e => { marketOpen = e.target.open; });

  const boxEl = root.querySelector('#h-box');
  if (boxEl) deckBox(boxEl, recent.slice(0, 30).map(i => ({
    key: i.key, name: i.name,
    image: card(i.key)?.imageLarge || i.image?.replace('/low.webp', '/high.webp'),
    sub: `${esc(i.set || '')} · #${esc(i.number || '')}${i.addedAt ? ' · added ' + esc(timeAgo(i.addedAt)) : ''}`,
  })), { label: 'Your latest pulls', brand: 'Latest pulls', onOpen: c => { location.hash = '#/card/' + encodeURIComponent(c.key); } });

  wireSearch(root, 'hs', { onActive: a => { searching = a; } });
  wireDeckSwipe();
  root.querySelector('#h-search').onclick = () => openSearch();
  root.querySelector('#h-game').onclick = e => { const b = e.target.closest('button[data-g]'); if (b) { state.settings.homeGame = b.dataset.g; save(); draw(); } };
  root.querySelectorAll('[data-dismiss]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); dismissAlert(b.dataset.dismiss, Number(b.dataset.p)); });
  root.querySelector('#h-ranges')?.addEventListener('click', e => { const b = e.target.closest('button[data-r]'); if (b) { range = Number(b.dataset.r); marketOpen = true; draw(); } });
  const shownNum = scopedCount;
  countTo(root.querySelector('#h-big'), shownNum, v => Math.round(v).toLocaleString(), { from: lastShownMode === activeGame() ? lastShown ?? 0 : 0, ms: 700 });
  lastShown = shownNum; lastShownMode = activeGame(); booted = true;
  drawNews(); drawPopular(); drawFriends();
}

// What friends pulled lately (only when signed in with a profile).
async function drawFriends() {
  const box = root.querySelector('#h-friends');
  if (!box || !myProfile()) return;
  try {
    const feed = (await friendFeed(40)).filter(i => i.game === activeGame()).slice(0, 16);
    if (!box.isConnected || !feed.length) return;
    const { feedTile } = await import('./friends.js');
    box.innerHTML = `<h2>Friends' pulls <a class="small" href="#/friends">Friends</a></h2><div class="hrow fr-feed row-feed">${feed.map(feedTile).join('')}</div>`;
  } catch { /* optional */ }
}

// Things worth doing next: price targets hit, decks close to done, sets close to done.
function upNext(g) {
  const out = [];
  for (const { w, price } of priceAlerts()) {
    if (g !== 'all' && w.game !== g) continue;
    out.push({ kind: 'alert', tag: 'Price target hit', title: w.name, sub: `${money(price)} <span class="muted">· your target ${money(w.target)}</span>`, href: '#/card/' + encodeURIComponent(w.key), score: 100 });
  }
  for (const d of gameOn('pokemon') ? [] : decks()) {
    if (g !== 'all' && d.game !== g) continue;
    const cv = coverage(d);
    const miss = cv.total - cv.have;
    if (!cv.total || !miss) continue;
    out.push({ kind: 'deck', tag: 'Finish a deck', title: d.name, sub: `${miss} ${miss === 1 ? 'card' : 'cards'} to go${d.priced && showPrices() ? ` · ${money(cv.missingCost)}` : ''}`, pct: cv.pct, href: '#/deck/' + encodeURIComponent(d.id), score: 50 + cv.pct * 40 });
  }
  for (const t of tracked()) {
    if (g !== 'all' && t.game !== g) continue;
    const entry = state.setCache?.[t.key];
    if (!entry) continue;
    const pr = progress(entry, 'set');
    if (!pr.total || pr.have === pr.total) continue;
    out.push({ kind: 'set', tag: 'Complete a set', title: entry.set.name, sub: `${pr.have} of ${pr.total} · ${pr.total - pr.have} to go`, pct: pr.pct, href: `#/set/${t.game}/${encodeURIComponent(t.setId)}`, score: 40 + pr.pct * 40 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 8);
}

function deckRows(g) {
  return decks().filter(d => g === 'all' || d.game === g)
    .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')).slice(0, 3)
    .map(d => {
      const cv = coverage(d);
      return swipeRow(esc(d.id), `<a class="li" href="#/deck/${encodeURIComponent(d.id)}">
        <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">${d.game === 'mtg' ? 'MTG' : 'Pokémon'} · ${cv.have}/${cv.total} owned</div>
        <div class="bar"><i style="width:${Math.round(cv.pct * 100)}%"></i></div></div>
        <div class="v">${d.priced && cv.missingCost > 0 && showPrices() ? `<small>${money(cv.missingCost)} to finish</small>` : d.priced && cv.missingCost > 0 ? `<small>${cv.total - cv.have} to go</small>` : cv.total && cv.have === cv.total ? '<small>Complete</small>' : ''}</div></a>`);
    });
}

// What other players are building: top Commanders this week and the Pokémon meta.
async function drawPopular() {
  const pop = root.querySelector('#h-pop'), meta = root.querySelector('#h-meta');
  if (!pop || !workerEnabled()) return;
  const g = state.settings.homeGame || 'all';
  const empty = !items().length;
  if (gameOn('mtg')) getHotCommanders('week').then(list => {
    if (!pop.isConnected || !list.length) return;
    pop.innerHTML = `<h2>Popular Commanders <a class="small" href="#/decks">Browse decks</a></h2><div class="hrow snap">${list.slice(0, 12).map((c, i) => `<a class="mv" href="#/decks" data-slug="${esc(c.slug)}" data-name="${esc(c.name)}" data-img="${esc(c.image || '')}">
      ${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : '<img alt="">'}
      <div class="t">${esc(c.name)}</div><div class="small muted">#${i + 1}${c.decks ? ' · ' + c.decks.toLocaleString() + ' decks' : ''}</div></a>`).join('')}</div>`;
    pop.onclick = async e => {
      const t = e.target.closest('[data-slug]'); if (!t) return;
      e.preventDefault();
      (await import('./decks.js')).openAverageDeck(t.dataset.slug, t.dataset.name, t.dataset.img);
    };
  }).catch(() => {});
  if (meta && gameOn('pokemon')) getPokemonMeta().then(list => {
    if (!meta.isConnected || !list.length) return;
    meta.innerHTML = `<h2>Top Pokémon decks <a class="small" href="#/decks">More</a></h2><div class="list">${list.slice(0, 5).map(d => `<a class="li" target="_blank" rel="noopener" href="${esc(d.url)}">
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">${esc(d.share || '')}</div></div><div class="v small">Lists ↗</div></a>`).join('')}</div>`;
  }).catch(() => {});
}

async function drawNews() {
  const box = root.querySelector('#h-news');
  if (!box || !workerEnabled()) return;
  try {
    const g = state.settings.homeGame || 'all';
    const news = (await getNews()).filter(n => g === 'all' || n.game === g).slice(0, 4);
    if (!news.length || !box.isConnected) return;
    box.innerHTML = `<h2>News <a class="small" href="#/news">More</a></h2><div class="list">${news.map(n => `<a class="news-item" target="_blank" rel="noopener" href="${esc(n.url)}">
      <div class="src">${esc(n.source)} · ${esc(timeAgo(n.date))}</div><div class="t">${esc(n.title)}</div></a>`).join('')}</div>`;
  } catch { /* news is optional on Home */ }
}

function moverCard({ i, unit, move }) {
  const up = move.change > 0;
  return `<a class="mv" href="#/card/${encodeURIComponent(i.key)}">
    <img loading="lazy" src="${esc(i.image || '')}" alt="">
    <div class="t">${esc(i.name)}</div>
    <div class="row"><span class="mono">${money(unit)}</span><span class="delta ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${pct(Math.abs(move.change)).replace('+', '')}</span></div></a>`;
}

export function tile(i, unit, picked = false) {
  return `<a class="tile${picked ? ' picked' : ''}" data-item="${esc(i.id || '')}" href="#/card/${encodeURIComponent(i.key)}">
    <div class="img">${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : ''}</div>
    ${i.qty > 1 ? `<span class="badge">×${i.qty}</span>` : ''}${i.grade ? `<span class="badge r">${esc(i.grade)}</span>` : ''}${i.trade ? '<span class="badge trade">Trade</span>' : ''}<span class="pick" aria-hidden="true"></span>
    <div class="meta"><div class="name">${esc(i.name)}</div><div class="set">${esc(i.set || '')} · #${esc(i.number || '')}</div>
      ${showPrices() ? `<div class="price"><span>${money(unit)}</span></div>` : ''}</div></a>`;
}


function wireDeckSwipe() {
  root.querySelectorAll('.h-decks').forEach(el => swipeToDelete(el, async id => (await import('./decks.js')).removeDeck(id)));
}

// Pokémon side: the sets you're completing, front and center.
function setsHtml() {
  const list = tracked().map(t => {
    const entry = state.setCache?.[t.key];
    if (!entry) return null;
    const pr = progress(entry, 'set');
    return { t, entry, pr };
  }).filter(Boolean).sort((a, b) => b.pr.pct - a.pr.pct).slice(0, 4);
  if (!list.length) return `<h2>Your sets</h2><a class="panel set-cta" href="#/sets"><b>Track a set</b><span class="small muted">See what you're missing from any set and fill your binder page by page.</span></a>`;
  return `<h2>Your sets <a class="small" href="#/sets">All sets</a></h2><div class="list">${list.map(({ t, entry, pr }) => `<a class="li" href="#/set/${t.game}/${encodeURIComponent(t.setId)}">
    <div class="grow"><div class="t">${esc(entry.set.name)}</div><div class="s">${pr.have} of ${pr.total} · ${pr.total - pr.have} to go</div>
    <div class="bar"><i style="width:${Math.round(pr.pct * 100)}%"></i></div></div><div class="v mono">${Math.round(pr.pct * 100)}%</div></a>`).join('')}</div>`;
}
