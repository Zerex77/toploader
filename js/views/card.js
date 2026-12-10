// Card detail: art, prices per finish, value history, your copies, where to buy.
import { esc, money, pct, sparkline, gameChip, pageHeader, errorState, toast } from '../ui.js';
import { myProfile, inShowcase, toggleShowcase } from '../social.js';
import { card as cached, cacheCard, wantFor, items, unitValue, itemTotal, localHistory, serverHistory, showPrices } from '../store.js';
import { pokemonByIds } from '../api/pokemon.js';
import { mtgCollection, mtgPrintings } from '../api/mtg.js';
import { finishLabel } from '../api/cards.js';
import { openAddSheet, openEditItem, resultRow } from './add.js';
import { takeScanResult } from '../scanstate.js';
import { openWantSheet } from './want.js';
import { modal } from '../ui.js';
import { tilt } from '../motion.js';
import { deckUsage, ownedIndex, norm } from '../decklist.js';

let root, key, finish, remote = [];
let printFilter = 'All', printsAll = false;

export async function render(el, param) {
  root = el; key = param; remote = []; printFilter = 'All'; printsAll = false;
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
  const vs = (c.variants || []);
  const cur = vs.find(v => v.finish === finish) || vs[0];
  const want = wantFor(key);
  const buy = (c.buy || [])[0];
  root.innerHTML = `
    <div class="navbar"><a class="back-btn" href="#/collection" data-back aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a><span class="spacer"></span></div>
    <div class="detail">
      <div class="art" id="d-art"><img src="${esc(c.image || c.imageLarge || '')}" data-large="${esc(c.imageLarge || '')}" alt="${esc(c.name)}"></div>
      <div>
        <div class="row wrap">${gameChip(c.game)}${c.rarity ? `<span class="chip">${esc(c.rarity)}</span>` : ''}</div>
        <h1 style="margin-top:8px">${esc(c.name)}</h1>
        <p class="sub" style="margin-bottom:0">${esc(c.set || '')} · #${esc(c.number || '')}${c.setTotal ? '/' + esc(c.setTotal) : ''}${c.released ? ' · ' + esc(c.released.slice(0, 4)) : ''}</p>
        ${(c.treat || []).length || c.artist ? `<div class="treat-row">${(c.treat || []).map(t => `<span class="treat">${esc(t)}</span>`).join('')}${c.artist ? `<span class="small muted">Art by ${esc(c.artist)}</span>` : ''}</div>` : ''}

        <div class="price-hero"><span class="big" id="d-price">${cur?.market != null ? money(cur.market) : '—'}</span>
          <span class="small muted">market price${vs.length > 1 && cur ? ' · ' + esc(cur.label || finishLabel(c.game, cur.finish)) : ''}</span>
          <button class="hint-i" id="d-what" aria-label="What is market price?">i</button></div>
        ${vs.length > 1 ? `<div class="pills" id="d-fins" role="radiogroup" aria-label="Finish" style="margin-top:10px">${vs.map(v => `<button type="button" role="radio" aria-checked="${v.finish === finish}" class="${v.finish === finish ? 'on' : ''}" data-f="${esc(v.finish)}">${esc(v.label || finishLabel(c.game, v.finish))}${v.market != null ? `<small>${money(v.market)}</small>` : ''}</button>`).join('')}</div>` : ''}

        ${ownedQty ? `<a class="own-summary" href="#d-copies"><span class="status have"></span><span>You own <b>${ownedQty}</b>${showPrices() ? ` · worth <b class="mono">${money(ownedVal)}</b>` : ''}</span><span class="spacer"></span><span class="small muted">See copies ›</span></a>` : ''}

        <div class="actions-row">
          <button class="btn primary" id="d-add">+ Add${mine.length ? ' another' : ' to collection'}</button>
          ${mine.length ? '<button class="btn" id="d-remove">− Remove</button>' : ''}
          <button class="btn ${want ? 'on-want' : ''}" id="d-want" aria-pressed="${!!want}">${want ? '♥ Wanted' : '♡ Want'}</button>
          <button class="btn" id="d-deck">+ Deck</button>
          ${buy ? `<a class="btn" target="_blank" rel="noopener" href="${esc(buy.url)}">Buy ↗</a>` : ''}
          ${mine.length && myProfile() ? `<button class="btn ${inShowcase(c.key) ? 'on-show' : ''}" id="d-show" aria-pressed="${inShowcase(c.key)}">${inShowcase(c.key) ? '★ Showcased' : '☆ Showcase'}</button>` : ''}
        </div>
        ${want?.target != null ? `<p class="small muted" style="margin:0">You'll get an alert at ${money(want.target)} or less.</p>` : ''}
        ${usedIn(c)}
        <div id="d-popular"></div>
        ${c.game === 'mtg' && c.oracleId ? '<div id="d-prints"><h2>Printings &amp; variants</h2><div class="skeleton" style="height:120px"></div></div>' : ''}

        <h2>Price history</h2>
        <div class="panel"><div style="height:120px" id="d-chart"></div><div class="small muted" id="d-chart-cap" style="margin-top:8px"></div></div>

        ${mine.length ? `<h2 id="d-copies">Your copies <small>tap to edit or remove</small></h2>
        <div class="list">${mine.map(i => `<button class="li" style="width:100%;text-align:left;background:none;border-left:0;border-right:0;border-top:0;color:inherit;font:inherit" data-id="${esc(i.id)}">
          <div class="grow"><div class="t">${i.qty > 1 ? `<span class="mono">${i.qty}×</span> ` : ''}${esc(finishLabel(i.game, i.finish))} · ${esc(i.condition || 'NM')}${i.grade ? ' · ' + esc(i.grade) : ''}</div>
          <div class="s">${[i.binder, i.paid != null ? 'paid ' + money(i.paid) + ' each' : '', i.value != null ? 'your value' : ''].filter(Boolean).map(esc).join(' · ') || 'No binder'}</div></div>
          <div class="v">${money(unitValue(i))}<small class="muted">each</small></div></button>`).join('')}</div>` : ''}

        <details class="more" style="margin-top:18px"><summary>Price details <span class="muted">all finishes, Cardmarket, where to check</span></summary>
          <table class="price-table"><thead><tr><th>Finish</th><th>Low</th><th>Market</th></tr></thead><tbody>
            ${vs.map(v => `<tr><td>${esc(v.label || finishLabel(c.game, v.finish))}${v.estimated ? ' <span class="small muted">(est.)</span>' : ''}</td><td class="muted">${money(v.low)}</td><td><b>${money(v.market)}</b></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No market price available</td></tr>'}
          </tbody></table>
          ${t ? `<p class="small muted">Cardmarket (Europe) averages: 1-day €${t.avg1?.toFixed(2) ?? '—'} · 7-day €${t.avg7?.toFixed(2) ?? '—'} · 30-day €${t.avg30?.toFixed(2) ?? '—'}${t.avg7 && t.avg30 ? ` · <span class="delta ${t.avg7 >= t.avg30 ? 'up' : 'down'}">${pct((t.avg7 - t.avg30) / t.avg30)} vs 30-day</span>` : ''}</p>` : ''}
          ${c.priceUpdated ? `<p class="small muted">Prices from TCGplayer, updated ${esc(c.priceUpdated)}.</p>` : ''}
          <div class="row wrap" style="margin-top:8px">${(c.buy || []).map(b => `<a class="btn sm" target="_blank" rel="noopener" href="${esc(b.url)}">${esc(b.name)} ↗</a>`).join('')}</div>
        </details>
      </div>
    </div>`;
  tilt(root.querySelector('#d-art'));
  // Start with the picture that's already loaded (the one that flew in), then sharpen it.
  const hero = root.querySelector('#d-art img');
  if (hero?.dataset.large && hero.dataset.large !== hero.getAttribute('src')) {
    const big = new Image(); big.src = hero.dataset.large;
    big.decode?.().then(() => { if (hero.isConnected) hero.src = big.src; }).catch(() => {});
  }
  // Tap the card to inspect it full screen.
  root.querySelector('#d-art')?.addEventListener('click', async () => {
    const { showcase } = await import('../showcase.js');
    const foil = /foil|etched/i.test(finish || '') && finish !== 'nonfoil';
    showcase({ items: [c], from: hero, render: x => ({ name: x.name, img: x.image, imgL: x.imageLarge || x.image, foil,
      html: `<div class="sc-head"><div class="grow"><h2 class="sc-name">${esc(x.name)}</h2><div class="sc-sub">${esc(x.set || '')}${x.number ? ` · #${esc(x.number)}` : ''}</div></div></div>
        ${x.oracle ? `<div class="sc-sec"><div class="sc-rules">${esc(x.oracle).replace(/\n/g, '<br>')}</div></div>` : ''}
        ${x.artist ? `<p class="small muted" style="margin-top:12px">Art by ${esc(x.artist)}</p>` : ''}` }) });
  });
  root.querySelector('#d-add').onclick = () => openAddSheet(c, { defaults: { finish } });
  root.querySelector('#d-want').onclick = () => openWantSheet(c);
  root.querySelector('#d-deck').onclick = async () => (await import('./todeck.js')).openToDeck(c, { finish });
  root.querySelector('#d-show')?.addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const on = await toggleShowcase(c.key);
      b.classList.toggle('on-show', on); b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? '★ Showcased' : '☆ Showcase';
      toast(on ? 'Pinned to your showcase. Friends see it at the top of your page.' : 'Removed from your showcase');
    } catch (err) { toast(err.message); }
    b.disabled = false;
  });
  root.querySelector('#d-what').onclick = () => modal(`<h3>Market price <button class="btn sm" data-close>Got it</button></h3>
    <p>What this card has recently sold for on TCGplayer, the biggest US card marketplace. It's updated every day and is for an ungraded copy in near-mint condition. For your played copies (LP, MP, HP, DMG) Toploader estimates the value with the usual discounts: 85%, 70%, 50% and 35% of near mint.</p>
    <p class="small muted">Played cards usually sell for less, and graded slabs for more. You can set your own value for any copy.</p>`);
  root.querySelector('#d-fins')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    finish = b.dataset.f;
    draw();
  });
  root.querySelector('#d-remove')?.addEventListener('click', async () => (await import('./remove.js')).openRemove(c));
  root.querySelector('.own-summary')?.addEventListener('click', e => { e.preventDefault(); root.querySelector('#d-copies')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  root.querySelectorAll('[data-id]').forEach(row => row.onclick = () => openEditItem(mine.find(i => i.id === row.dataset.id)));
  drawChart();
  if (c.game === 'mtg' && c.oracleId) drawPrints(c);
  drawPopular(c);
}

// MTG: every printing of this card — borderless, showcase, extended art, retro frames, promos.
async function drawPrints(c) {
  const box = root.querySelector('#d-prints');
  let prints;
  try { prints = await mtgPrintings(c.oracleId); } catch { prints = null; }
  if (!box?.isConnected) return;
  if (!prints?.length) { box.innerHTML = ''; return; }
  const owned = new Map();
  for (const i of items()) if (i.game === 'mtg') owned.set(i.key, (owned.get(i.key) || 0) + (i.qty || 1));
  const tags = new Map();
  for (const p of prints) for (const t of (p.treat || [])) tags.set(t, (tags.get(t) || 0) + 1);
  const regular = prints.filter(p => !(p.treat || []).length).length;
  const ownedN = prints.filter(p => owned.has(p.key)).length;
  const chips = [['All', prints.length], ...(regular && tags.size ? [['Regular', regular]] : []), ...[...tags.entries()].sort((a, b) => b[1] - a[1]), ...(ownedN ? [['Yours', ownedN]] : [])];
  if (!chips.some(([k]) => k === printFilter)) printFilter = 'All';
  const shown = prints.filter(p => printFilter === 'All' || (printFilter === 'Regular' ? !(p.treat || []).length : printFilter === 'Yours' ? owned.has(p.key) : (p.treat || []).includes(printFilter)));
  const LIMIT = 18;
  const list = printsAll ? shown : shown.slice(0, LIMIT);
  const price = p => { const v = (p.variants || []).find(x => x.finish === 'nonfoil' && x.market != null) || (p.variants || []).find(x => x.market != null); return v ? money(v.market, { cents: v.market < 100 }) + (v.finish !== 'nonfoil' ? ' ✦' : '') : ''; };
  box.innerHTML = `<h2>Printings &amp; variants <small>${prints.length}</small></h2>
    ${chips.length > 1 ? `<div class="pills pr-chips" role="tablist" aria-label="Filter printings">${chips.map(([k, n]) => `<button type="button" role="tab" aria-selected="${k === printFilter}" class="${k === printFilter ? 'on' : ''}" data-pf="${esc(k)}">${esc(k)}<small>${n}</small></button>`).join('')}</div>` : ''}
    <div class="pr-grid">${list.map(p => `<a class="pr-tile${p.key === c.key ? ' here' : ''}" href="#/card/${encodeURIComponent(p.key)}" data-pk="${esc(p.key)}" title="${esc(`${p.set} #${p.number}`)}">
      <span class="btile pr${owned.has(p.key) ? '' : ' none'}">${p.image ? `<img loading="lazy" src="${esc(p.image)}" alt="${esc(`${p.name}, ${p.set}`)}">` : `<span class="ph">${esc(p.set)}</span>`}
        ${owned.has(p.key) ? `<span class="qty">${owned.get(p.key) > 1 ? '×' + owned.get(p.key) : '✓'}</span>` : ''}${p.key === c.key ? '<span class="here-tag">Viewing</span>' : ''}</span>
      <span class="pr-meta"><b>${esc(p.setCode)} · ${esc(p.number)}</b><i>${esc((p.treat || [])[0] || (p.released || '').slice(0, 4))}</i><em>${price(p)}</em></span></a>`).join('')}</div>
    ${shown.length > LIMIT && !printsAll ? `<button class="btn ghost pr-more" id="pr-more">Show all ${shown.length}</button>` : ''}
    <p class="small muted" style="margin-top:6px">✦ foil-only price. Gold frame = in your collection.</p>`;
  box.onclick = e => {
    const chip = e.target.closest('[data-pf]');
    if (chip) { printFilter = chip.dataset.pf; printsAll = false; return drawPrints(c); }
    if (e.target.closest('#pr-more')) { printsAll = true; return drawPrints(c); }
    const t = e.target.closest('[data-pk]');
    if (t) { const p = prints.find(x => x.key === t.dataset.pk); if (p) cacheCard(p); }
  };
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

// Which of your decks run this card, and whether you own enough copies for all of them.
function usedIn(c) {
  const use = deckUsage(c.game).get(norm(c.name)) || [];
  if (!use.length) return '';
  const owned = ownedIndex(c.game).get(norm(c.name)) || 0;
  const need = use.reduce((t, x) => t + x.qty, 0);
  return `<h2>In your decks <small>${use.length}</small></h2>
    <div class="list">${use.map(x => `<a class="li" href="#/deck/${encodeURIComponent(x.id)}"><div class="grow"><div class="t">${esc(x.name)}</div><div class="s">${x.qty} cop${x.qty === 1 ? 'y' : 'ies'}</div></div><span class="v">›</span></a>`).join('')}</div>
    <p class="small ${owned < need ? 'warn-text' : 'muted'}" style="margin-top:6px">${owned >= need ? `You own ${owned}, enough for every deck.` : owned ? `You own ${owned} but your decks use ${need}. Move it between decks or pick up ${need - owned} more.` : `You don't own this card yet. Your decks use ${need}.`}</p>`;
}

// Decks built with this card, on every card page:
//   Magic: this card as your commander (if it can be one), EDHREC's most popular commanders that run
//   it (each opens their average deck with cost to build), and Toploader community decks with it.
//   Pokémon: community decks, plus tournament decks on Limitless.
async function drawPopular(c) {
  const box = root.querySelector('#d-popular');
  if (!box) return;
  const [{ getCardDecks, workerEnabled }, { edhrecSlug }, comm] = await Promise.all([
    import('../api/feeds.js'), import('../api/mtg.js'), import('../community.js'),
  ]);
  const mtg = c.game === 'mtg';
  const basic = /\bBasic Land\b/.test(c.type || '');
  const slug = edhrecSlug(c.name);
  box.innerHTML = '<h2>Decks with this card</h2><div class="skeleton" style="height:150px"></div>';
  const [edh, shared] = await Promise.all([
    mtg && !basic && workerEnabled() ? getCardDecks(slug).catch(() => null) : null,
    comm.communityReady().then(ok => (ok ? comm.communityWithCard(c.game, c.name) : [])).catch(() => []),
  ]);
  if (!box.isConnected) return;
  const top = (edh?.top?.length ? edh.top : edh?.newest || []).filter(t => t.slug !== slug);
  const pct = edh?.decks && edh?.of ? Math.round((edh.decks / edh.of) * 1000) / 10 : null;
  const tile = (t, lead = false) => `<button type="button" class="pop-cmd${lead ? ' lead' : ''}" data-slug="${esc(t.slug)}" data-name="${esc(t.name)}" data-img="${esc(t.image)}">
      <img src="${esc(t.image)}" alt="" loading="lazy">
      <span class="t">${lead ? 'Build around it' : esc(t.name)}</span>
      <span class="s">${lead ? 'As your commander' : `${t.pct != null ? `In ${t.pct}% of its decks` : ''}${t.decks ? ` · ${t.decks.toLocaleString()}` : ''}`}</span></button>`;
  const own = mtg && c.isCommander ? tile({ slug, name: c.name, image: c.imageLarge || c.image }, true) : '';
  const limitless = `https://limitlesstcg.com/cards?q=${encodeURIComponent(c.name)}`;
  box.innerHTML = `<h2>Decks with this card</h2>
    ${mtg ? (top.length || own ? `<p class="small muted" style="margin:-4px 0 10px">${pct != null && !basic ? `In <b>${pct}%</b> of Commander decks that could play it (${edh.decks.toLocaleString()} decks on EDHREC). ` : ''}${top.length ? 'Most popular commanders running it. ' : ''}Tap one for its average deck and what it'd cost you to build.</p>
      <div class="hrow pop-row">${own}${top.slice(0, 16).map(t => tile(t)).join('')}</div>`
      : `<p class="small muted" style="margin:-4px 0 10px">${basic ? 'Basic lands are in nearly every deck.' : 'EDHREC doesn’t have deck data for this card yet (new cards take a little while).'} <a href="https://edhrec.com/cards/${esc(slug)}" target="_blank" rel="noopener">Open on EDHREC ↗</a></p>`)
    : `<p class="small muted" style="margin:-4px 0 10px">Limitless shows the tournament decks that play ${esc(c.name)}: open it there and pick this printing.</p><a class="btn sm" href="${esc(limitless)}" target="_blank" rel="noopener">Find it on Limitless ↗</a>`}
    ${shared?.length ? `<h3 class="dc-h" style="margin-top:14px">Shared on Toploader</h3><div class="list">${shared.map(d => `<button class="li pop-comm" data-cid="${esc(d.id)}" style="width:100%;text-align:left;background:none;border-left:0;border-right:0;border-top:0;color:inherit;font:inherit">
      ${d.image ? `<img class="thumb" src="${esc(d.image)}" alt="" loading="lazy">` : '<span class="thumb ph-thumb"></span>'}
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">@${esc(d.handle)}${d.commander ? ` · ${esc(d.commander)}` : ''} · ♥ ${d.likes}</div></div><span class="v">›</span></button>`).join('')}</div>` : ''}`;
  box.addEventListener('click', async e => {
    const b = e.target.closest('.pop-cmd'), cm = e.target.closest('.pop-comm');
    if (!b && !cm) return;
    const decks = await import('./decks.js');
    if (b) decks.openAverageDeck(b.dataset.slug, b.dataset.name, b.dataset.img);
    else decks.openCommunityDeck(cm.dataset.cid);
  });
}
