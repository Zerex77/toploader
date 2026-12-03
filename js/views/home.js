// Home dashboard: portfolio value, trend chart, movers, most valuable, recent adds.
import { esc, money, pct, deltaHtml, sparkline, timeAgo, toast } from '../ui.js';
import { items, portfolio, snaps, unitValue, itemTotal, card, localHistory, state } from '../store.js';
import { refreshPrices } from '../api/cards.js';
import { openSearch } from './add.js';

let root;

export function render(el) { root = el; draw(); }
export function refresh() { if (root?.isConnected) draw(); }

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
  const s = snaps();
  const prevSnap = [...s].reverse().find(x => x.day < new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10)) || s[0];
  const change = prevSnap && s.length > 1 ? p.total - prevSnap.total : null;

  if (!its.length) {
    root.innerHTML = `
      <h1>Welcome to Toploader</h1>
      <p class="sub">Your Pokémon and MTG collection, priced and tracked automatically.</p>
      <div class="hero"><div class="label">Collection value</div><div class="big">$0.00</div>
        <div class="muted">Add your first card to start tracking.</div></div>
      <div class="two" style="margin-top:14px">
        <a class="btn primary" href="#/scan">Scan a card</a>
        <button class="btn" id="h-add">Search & add</button>
      </div>
      <h2>What you can do</h2>
      <div class="list">
        ${feature('Scan cards with your camera', 'Point at a card, and Toploader reads the name and number and finds the exact printing.')}
        ${feature('Live values and trends', 'Market prices from TCGplayer (via Pokémon TCG API and Scryfall), refreshed automatically, with daily history.')}
        ${feature('Commander deck builder', 'Import or pull popular decks, see what you already own, the cost to finish, and where to buy.')}
        ${feature('News and releases', 'Set release dates, meta and news for both games in one feed.')}
      </div>`;
    root.querySelector('#h-add').onclick = () => openSearch();
    return;
  }

  const ranked = its.map(i => ({ i, unit: unitValue(i), total: itemTotal(i), move: cardMove(i) }));
  const valuable = [...ranked].sort((a, b) => b.unit - a.unit).slice(0, 8);
  const movers = ranked.filter(r => r.move && r.unit >= 0.5 && (r.i.value == null || r.i.value === '')).sort((a, b) => Math.abs(b.move.change) - Math.abs(a.move.change)).slice(0, 8);
  const recent = [...its].sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || '')).slice(0, 8);
  const gain = p.cost ? p.total - p.cost : null;

  root.innerHTML = `
    <div class="hero">
      <div class="row"><div class="label">Collection value</div><span class="spacer"></span>
        <button class="btn sm" id="h-refresh">Refresh prices</button></div>
      <div class="big">${money(p.total)}</div>
      <div>${change != null ? deltaHtml(change, prevSnap.total) + ` <span class="small muted">since ${esc(prevSnap.day)}</span>` : '<span class="small muted">Change appears after a second day of tracking.</span>'}</div>
      <div class="chart-wrap">${sparkline(s.map(x => ({ d: x.day, v: x.total })), { w: 600, h: 90 })}</div>
      <div class="stats">
        <div class="stat"><b>${p.count.toLocaleString()}</b><span>cards (${p.unique} unique)</span></div>
        <div class="stat"><b>${money(p.poke, { cents: false })}</b><span>Pokémon</span></div>
        <div class="stat"><b>${money(p.mtg, { cents: false })}</b><span>MTG</span></div>
      </div>
      ${gain != null ? `<div class="small" style="margin-top:10px">Cost basis ${money(p.cost)} · ${deltaHtml(gain, p.cost)} overall</div>` : ''}
      <div class="small muted" style="margin-top:8px">Prices updated ${state.meta.lastRefresh ? timeAgo(state.meta.lastRefresh) : 'when cards were added'}${p.priced < p.count ? ` · ${p.count - p.priced} cards have no market price` : ''}</div>
    </div>

    ${movers.length ? `<h2>Movers <small>7-day change</small></h2><div class="list">${movers.map(moverRow).join('')}</div>` : ''}
    <h2>Most valuable <a class="small" href="#/collection">See all</a></h2>
    <div class="grid">${valuable.map(r => tile(r.i, r.unit)).join('')}</div>
    <h2>Recently added</h2>
    <div class="grid">${recent.map(i => tile(i, unitValue(i))).join('')}</div>`;

  root.querySelector('#h-refresh').onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const n = await refreshPrices({ onProgress: (d, t) => { b.textContent = `Updating ${d}/${t}`; } });
      toast(`Updated prices for ${n} cards`);
    } catch (err) { toast('Price refresh failed: ' + err.message); }
    b.disabled = false; b.textContent = 'Refresh prices';
  };
}

const feature = (t, d) => `<div class="li" style="cursor:default"><div class="grow"><div class="t">${t}</div><div class="s" style="white-space:normal">${d}</div></div></div>`;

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
    <div class="grow"><div class="t">${esc(i.name)}</div><div class="s">${esc(i.set || '')} · ${esc(move.src)}</div></div>
    <div class="v">${money(unit)}<small class="delta ${cls}">${move.change > 0 ? '▲' : '▼'} ${pct(Math.abs(move.change)).replace('+', '')}</small></div></a>`;
}
