// Home dashboard: portfolio value, trend chart, movers, most valuable, recent adds.
import { esc, money, pct, deltaHtml, sparkline, timeAgo, toast } from '../ui.js';
import { items, portfolio, snaps, unitValue, itemTotal, card, localHistory, state, priceAlerts, dismissAlert } from '../store.js';
import { refreshPrices } from '../api/cards.js';
import { openSearch, openAddMenu } from './add.js';
import { searchBox, wireSearch } from './usearch.js';

let root, range = 30, searching = false;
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

  if (!its.length) {
    const ic = d => `<span class="ic"><svg viewBox="0 0 24 24">${d}</svg></span>`;
    root.innerHTML = `
      <div class="welcome">
        <h1>Start your collection</h1>
        <p>Pokémon and Magic cards, priced live and tracked every day.</p>
        <div class="start">
          <a class="first" href="#/scan">${ic('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="9" y="7.5" width="6" height="9"/>')}<span><b>Scan cards</b><small>Point your camera. Bulk mode handles whole piles.</small></span><span class="chev">›</span></a>
          <button id="h-import">${ic('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>')}<span><b>Import a collection</b><small>From Collectr, TCGplayer, ManaBox, Moxfield…</small></span><span class="chev">›</span></button>
          <button id="h-add">${ic('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>')}<span><b>Search by name</b><small>Find any card and add it by hand.</small></span><span class="chev">›</span></button>
        </div>
      </div>`;
    root.querySelector('#h-add').onclick = () => openSearch();
    root.querySelector('#h-import').onclick = async () => (await import('./import.js')).openImport();
    return;
  }

  const ranked = its.map(i => ({ i, unit: unitValue(i), total: itemTotal(i), move: cardMove(i) }));
  const valuable = [...ranked].sort((a, b) => b.unit - a.unit).slice(0, 8);
  const movers = ranked.filter(r => r.move && r.unit >= 0.5 && (r.i.value == null || r.i.value === '')).sort((a, b) => Math.abs(b.move.change) - Math.abs(a.move.change)).slice(0, 8);
  const recent = [...its].sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || '')).slice(0, 8);
  const gain = p.cost ? p.total - p.cost : null;

  root.innerHTML = `
    ${searchBox('hs')}
    <div class="hero">
      <div class="row"><div class="label">Portfolio value</div><span class="spacer"></span>
        <button class="btn sm" id="h-refresh" aria-label="Refresh prices">Refresh</button>
        <button class="btn sm primary" id="h-addcards">+ Add cards</button></div>
      <div class="big">${money(p.total)}</div>
      <div class="row wrap" style="gap:8px">${change != null ? deltaHtml(change, prevSnap.total) + ` <span class="small muted">past ${rangeLabel.toLowerCase()}</span>` : ''}</div>
      <div class="chart-wrap">${sparkline(s.map(x => ({ d: x.day, v: x.total })), { w: 600, h: 150, holo: true })}</div>
      <div class="ranges" id="h-ranges">${RANGES.map(([d, l]) => `<button data-r="${d}" class="${d === range ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="stats">
        <div class="stat"><b>${p.count.toLocaleString()}</b><span>${p.count === 1 ? 'card' : 'cards'}</span></div>
        <div class="stat"><b>${money(p.poke, { cents: false })}</b><span>Pokémon</span></div>
        <div class="stat"><b>${money(p.mtg, { cents: false })}</b><span>MTG</span></div>
      </div>
      ${gain != null ? `<div class="small" style="margin-top:10px">Cost basis <span class="mono">${money(p.cost)}</span> · ${deltaHtml(gain, p.cost)} overall</div>` : ''}
    </div>

    <div class="home-cols"><div>
    ${alertsHtml()}
    ${movers.length ? `<h2>Movers <small>7-day change</small></h2><div class="list">${movers.map(moverRow).join('')}</div>` : ''}
    </div><div>
    ${recent.length ? `<h2>Recently added</h2><div class="list">${recent.slice(0, 5).map(recentRow).join('')}</div>` : ''}
    </div></div>
    <h2>Most valuable <a class="small" href="#/collection">See all</a></h2>
    <div class="grid">${valuable.map(r => tile(r.i, r.unit)).join('')}</div>`;

  wireSearch(root, 'hs', { onActive: a => { searching = a; } });
  root.querySelector('#h-addcards').onclick = () => openAddMenu();
  root.querySelectorAll('[data-dismiss]').forEach(b => b.onclick = e => { e.preventDefault(); dismissAlert(b.dataset.dismiss, Number(b.dataset.p)); });
  root.querySelector('#h-ranges').onclick = e => { const b = e.target.closest('button[data-r]'); if (b) { range = Number(b.dataset.r); draw(); } };
  root.querySelector('#h-refresh').onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const n = await refreshPrices({ onProgress: (d, t) => { b.textContent = `Updating ${d}/${t}`; } });
      toast(`Updated prices for ${n} cards`);
    } catch (err) { toast('Price refresh failed: ' + err.message); }
    b.disabled = false; b.textContent = 'Refresh';
  };
}

function alertsHtml() {
  const a = priceAlerts();
  if (!a.length) return '';
  return `<h2>Price alerts <a class="small" href="#/wishlist">Wishlist</a></h2><div class="list">${a.slice(0, 5).map(({ w, price }) => `<a class="li" href="#/card/${encodeURIComponent(w.key)}">
    <img class="thumb" loading="lazy" src="${esc(w.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(w.name)}</div><div class="s">target ${money(w.target)}</div></div>
    <div class="v" style="color:var(--up)">${money(price)}</div>
    <button class="btn sm" data-dismiss="${esc(w.key)}" data-p="${price}" aria-label="Dismiss">✕</button></a>`).join('')}</div>`;
}

function recentRow(i) {
  return `<a class="li" href="#/card/${encodeURIComponent(i.key)}">
    <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(i.name)}</div><div class="s">${esc(i.set || '')}${i.addedAt ? ' · ' + esc(timeAgo(i.addedAt)) : ''}</div></div>
    <div class="v">${money(unitValue(i))}</div></a>`;
}

export function tile(i, unit) {
  return `<a class="tile" href="#/card/${encodeURIComponent(i.key)}">
    <div class="img">${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : ''}</div>
    ${i.qty > 1 ? `<span class="badge">×${i.qty}</span>` : ''}${i.grade ? `<span class="badge r">${esc(i.grade)}</span>` : ''}
    <div class="meta"><div class="name">${esc(i.name)}</div><div class="set">${esc(i.set || '')} · #${esc(i.number || '')}</div>
      <div class="price"><span>${money(unit)}</span></div></div></a>`;
}

function moverRow({ i, unit, move }) {
  const cls = move.change > 0 ? 'up' : 'down';
  return `<a class="li" href="#/card/${encodeURIComponent(i.key)}">
    <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(i.name)}</div><div class="s">${esc(i.set || '')}</div></div>
    <div class="v">${money(unit)}<small class="delta ${cls}">${move.change > 0 ? '▲' : '▼'} ${pct(Math.abs(move.change)).replace('+', '')}</small></div></a>`;
}
