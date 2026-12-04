// Card detail: art, prices per finish, value history, your copies, where to buy.
import { esc, money, pct, sparkline, gameChip, pageHeader, errorState } from '../ui.js';
import { card as cached, cacheCard, wantFor, items, unitValue, itemTotal, localHistory, serverHistory } from '../store.js';
import { pokemonByIds } from '../api/pokemon.js';
import { mtgCollection } from '../api/mtg.js';
import { finishLabel } from '../api/cards.js';
import { openAddSheet, openEditItem, resultRow } from './add.js';
import { takeScanResult } from '../scanstate.js';
import { openWantSheet } from './want.js';
import { modal } from '../ui.js';

let root, key, finish, remote = [];

export async function render(el, param) {
  root = el; key = param; remote = [];
  let c = cached(key);
  if (!c) {
    root.innerHTML = '<div class="skeleton" style="height:300px"></div>';
    c = await fetchCard(key);
    if (!c) { root.innerHTML = `${pageHeader('Card', { back: '#/collection' })}${errorState('this card', 'cd-retry')}`; root.querySelector('#cd-retry').onclick = () => render(root, key); return; }
    cacheCard(c);
  }
  const mine = items().filter(i => i.key === key);
  finish = mine[0]?.finish || c.variants?.find(v => v.market != null)?.finish || c.variants?.[0]?.finish;
  draw();
  const scan = takeScanResult(key);
  if (scan) showScanBanner(c, scan);
  serverHistory(key).then(rows => { remote = rows; if (root.isConnected) drawChart(); });
}

export function refresh() { if (root?.isConnected && cached(key)) draw(); }

async function fetchCard(k) {
  const [game, id] = k.split(/:(.+)/);
  try {
    if (game === 'pokemon') return (await pokemonByIds([id]))[0] || null;
    if (game === 'mtg') return (await mtgCollection([{ id }])).found[0] || null;
  } catch (e) { console.warn(e); }
  return null;
}

function history() {
  const pts = new Map();
  remote.filter(r => r.finish === finish).forEach(r => pts.set(r.day, Number(r.price)));
  localHistory(key, finish).forEach(p => pts.set(p.d, p.v));
  return [...pts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => ({ d, v }));
}

function drawChart() {
  const h = history();
  const box = root.querySelector('#d-chart');
  if (!box) return;
  box.innerHTML = sparkline(h, { w: 600, h: 120 });
  const first = h[0], last = h[h.length - 1];
  root.querySelector('#d-chart-cap').innerHTML = h.length >= 2
    ? `${esc(first.d)} → ${esc(last.d)} · <span class="delta ${last.v >= first.v ? 'up' : 'down'}">${pct((last.v - first.v) / first.v)}</span> · low ${money(Math.min(...h.map(p => p.v)))} · high ${money(Math.max(...h.map(p => p.v)))}`
    : '';
}

function draw() {
  const c = cached(key);
  const mine = items().filter(i => i.key === key);
  const ownedQty = mine.reduce((s, i) => s + (i.qty || 1), 0);
  const ownedVal = mine.reduce((s, i) => s + itemTotal(i), 0);
  const t = c.trend;
  root.innerHTML = `
    <div class="navbar"><a class="back-btn" href="#/collection" data-back aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a><span class="spacer"></span></div>
    <div class="detail">
      <div class="art"><img src="${esc(c.imageLarge || c.image || '')}" alt="${esc(c.name)}"></div>
      <div>
        <div class="row wrap">${gameChip(c.game)}${c.rarity ? `<span class="chip">${esc(c.rarity)}</span>` : ''}</div>
        <h1 style="margin-top:8px">${esc(c.name)}</h1>
        <p class="sub">${esc(c.set || '')} · #${esc(c.number || '')}${c.setTotal ? '/' + esc(c.setTotal) : ''}${c.released ? ' · ' + esc(c.released) : ''}</p>
        ${c.type ? `<p class="small muted" style="margin-top:-8px">${esc(c.type)}</p>` : ''}

        <div class="panel">
          <table class="price-table"><thead><tr><th>Finish</th><th>Low</th><th>Market</th></tr></thead><tbody>
            ${(c.variants || []).map(v => `<tr><td>${esc(v.label || finishLabel(c.game, v.finish))}${v.estimated ? ' <span class="small muted">(est.)</span>' : ''}</td><td class="muted">${money(v.low)}</td><td><b>${money(v.market)}</b></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No market price available</td></tr>'}
          </tbody></table>
          ${t ? `<div class="small muted" style="margin-top:10px">Cardmarket averages (EUR): 1-day €${t.avg1?.toFixed(2) ?? '—'} · 7-day €${t.avg7?.toFixed(2) ?? '—'} · 30-day €${t.avg30?.toFixed(2) ?? '—'}
            ${t.avg7 && t.avg30 ? ` · <span class="delta ${t.avg7 >= t.avg30 ? 'up' : 'down'}">${pct((t.avg7 - t.avg30) / t.avg30)} vs 30d</span>` : ''}</div>` : ''}
          ${c.priceUpdated ? `<div class="small muted" style="margin-top:6px">Source updated ${esc(c.priceUpdated)}</div>` : ''}
        </div>

        <h2>Price history
          <select class="input" id="d-finish" style="width:auto;padding:6px 10px">${(c.variants || []).map(v => `<option value="${esc(v.finish)}" ${v.finish === finish ? 'selected' : ''}>${esc(v.label || v.finish)}</option>`).join('')}</select></h2>
        <div class="panel"><div style="height:120px" id="d-chart"></div><div class="small muted" id="d-chart-cap" style="margin-top:8px"></div></div>

        <h2>Your copies <small>${ownedQty ? `${ownedQty} owned · ${money(ownedVal)}` : 'none yet'}</small></h2>
        <div class="list">${mine.map(i => `<div class="li" data-id="${esc(i.id)}">
          <div class="grow"><div class="t">${esc(finishLabel(i.game, i.finish))} · ${esc(i.condition || 'NM')}${i.grade ? ' · ' + esc(i.grade) : ''} <span class="muted">×${i.qty}</span></div>
          <div class="s">${i.binder ? esc(i.binder) + ' · ' : ''}${i.paid != null ? 'paid ' + money(i.paid) + ' each' : 'tap to edit'}${i.value != null ? ' · custom value' : ''}</div></div>
          <div class="v">${money(unitValue(i))}<small class="muted">each</small></div></div>`).join('')}</div>
        <div class="row" style="margin-top:10px"><button class="btn primary grow" id="d-add">+ Add ${mine.length ? 'another copy' : 'to collection'}</button>
          <button class="btn ${wantFor(key) ? 'on-want' : ''}" id="d-want">${wantFor(key) ? `♥ Wanted${wantFor(key).target != null ? ' · ≤' + money(wantFor(key).target) : ''}` : '♡ Want'}</button></div>

        <h2>Where to buy / check sales</h2>
        <div class="row wrap">${(c.buy || []).map(b => `<a class="btn sm" target="_blank" rel="noopener" href="${esc(b.url)}">${esc(b.name)} ↗</a>`).join('')}</div>
      </div>
    </div>`;
  root.querySelector('#d-add').onclick = () => openAddSheet(c);
  root.querySelector('#d-want').onclick = () => openWantSheet(c);
  root.querySelector('#d-finish')?.addEventListener('change', e => { finish = e.target.value; drawChart(); });
  root.querySelectorAll('[data-id]').forEach(row => row.onclick = () => openEditItem(mine.find(i => i.id === row.dataset.id)));
  drawChart();
}

// Arrived from the scanner: offer the add sheet right away, plus a way out if it picked wrong.
function showScanBanner(c, scan) {
  const box = document.createElement('div');
  box.className = 'notice';
  box.style.margin = '0 0 12px';
  box.innerHTML = `<div class="row wrap"><b>Scanned ✓</b><span class="spacer"></span>
    ${scan.alternatives.length ? '<button class="btn sm" id="sb-alt">Not this card?</button>' : ''}
    <a class="btn sm primary" href="#/scan">Scan next</a></div>`;
  root.prepend(box);
  box.querySelector('#sb-alt')?.addEventListener('click', () => {
    const m = modal(`<h3>Other possible matches <button class="btn sm" data-close>Close</button></h3>
      <div class="list">${scan.alternatives.map(resultRow).join('')}</div>`);
    m.el.querySelector('.list').addEventListener('click', e => {
      const row = e.target.closest('[data-key]'); if (!row) return;
      const alt = scan.alternatives.find(a => a.key === row.dataset.key);
      m.close();
      import('../store.js').then(({ cacheCard }) => { cacheCard(alt); location.hash = '#/card/' + encodeURIComponent(alt.key); setTimeout(() => openAddSheet(alt, { onDone: () => { location.hash = '#/scan'; } }), 300); });
    });
  });
  openAddSheet(c, { onDone: () => { location.hash = '#/scan'; } });
}
