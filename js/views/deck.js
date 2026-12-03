// Deck view: ownership vs collection, cost to complete, where to buy, edit.
import { esc, money, toast, confirmBox, timeAgo } from '../ui.js';
import { getRecord, putRecord, deleteRecord } from '../store.js';
import { coverage, priceDeck, tcgplayerMassEntry, toText, isBasic } from '../decklist.js';
import { openSearch } from './add.js';

let root, id, filter = 'all', pricing = false;

export function render(el, param) {
  root = el; id = param; filter = 'all';
  const rec = getRecord(id);
  if (!rec) { root.innerHTML = '<div class="empty"><b>Deck not found</b><a href="#/decks">Back to decks</a></div>'; return; }
  draw();
  if (!rec.data.priced) runPricing();
}

export function refresh() { if (root?.isConnected && getRecord(id)) draw(); }

const deck = () => getRecord(id).data;
const save = d => putRecord('deck', { ...d, updatedAt: new Date().toISOString() }, id);

async function runPricing() {
  if (pricing) return;
  pricing = true; draw();
  try {
    const d = deck();
    const priced = await priceDeck(d, (n, t) => { const b = root.querySelector('#k-price'); if (b) b.textContent = `Pricing ${n}/${t}…`; });
    const cmd = d.commander && priced[d.commander.toLowerCase().split(' // ')[0]];
    save({ ...deck(), priced, pricedAt: new Date().toISOString(), image: deck().image || cmd?.image || Object.values(priced)[0]?.image });
  } catch (e) { toast('Pricing failed: ' + e.message); }
  pricing = false;
  if (root.isConnected) draw();
}

function draw() {
  const d = deck();
  const cv = coverage(d);
  const missing = cv.lines.filter(l => l.missing > 0 && !isBasic(l.name));
  const shown = cv.lines.filter(l => filter === 'all' || (filter === 'missing' ? l.missing > 0 && !isBasic(l.name) : l.have > 0))
    .sort((a, b) => (b.missing > 0) - (a.missing > 0) || (b.unit ?? 0) - (a.unit ?? 0));
  const cmd = cv.lines.filter(l => l.board === 'commander');
  const rest = shown.filter(l => l.board !== 'commander');
  const line = l => `<div class="deck-line">
        ${l.info?.image ? `<img src="${esc(l.info.image)}" alt="" loading="lazy" style="width:34px;height:47px;object-fit:cover;border-radius:2px">` : '<span style="width:34px;height:47px;background:var(--panel-2);border-radius:2px;display:block"></span>'}
        <span class="n">${l.info?.key ? `<a href="#/card/${encodeURIComponent(l.info.key)}">${esc(l.name)}</a>` : esc(l.name)}
          <span class="own ${l.missing === 0 ? 'have' : l.have > 0 ? 'part' : 'miss'}">${isBasic(l.name) ? 'BASIC' : l.missing === 0 ? `OWNED ×${l.qty}` : l.have > 0 ? `OWN ${l.have}/${l.qty}` : 'MISSING'}${l.qty > 1 ? ` · ×${l.qty}` : ''}</span></span>
        <span class="p">${l.unit != null ? money(l.unit) : '—'}</span>
        <button class="x" data-rm="${esc(l.name)}" aria-label="Remove ${esc(l.name)}">✕</button>
      </div>`;
  const missCount = cv.lines.filter(l => l.missing > 0 && !isBasic(l.name)).reduce((n, l) => n + l.missing, 0);
  root.innerHTML = `
    <div class="deck-hero" style="${d.image ? `background-image:url('${esc(d.image.replace(/'/g, '%27'))}')` : ''}">
      <a class="icon-btn back" href="#/decks" aria-label="Back to decks"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>
      <div class="in">
        <div class="eyebrow">${d.game === 'pokemon' ? 'Pokémon deck' : 'Commander'} · ${cv.total} cards</div>
        <h1 style="margin-top:4px">${esc(d.name)}</h1>
        ${d.source?.url ? `<a class="small" target="_blank" rel="noopener" href="${esc(d.source.url)}">Source ↗</a>` : ''}
      </div>
    </div>

    <div class="row" style="margin-top:14px"><span class="eyebrow">You own</span><span class="spacer"></span><b class="mono">${cv.have} / ${cv.total}</b></div>
    <div class="progress" style="margin-top:8px"><i style="width:${(cv.pct * 100).toFixed(1)}%"></i></div>
    <div class="stats">
      <div class="stat"><b>${d.priced ? money(cv.missingCost) : '…'}</b><span>to finish${cv.unpriced ? ` · +${cv.unpriced} unpriced` : ''}</span></div>
      <div class="stat"><b>${d.priced ? money(cv.fullCost, { cents: false }) : '…'}</b><span>deck value</span></div>
      <div class="stat"><b>${missCount}</b><span>missing</span></div>
    </div>
    <div class="small muted" style="margin-top:8px">${d.pricedAt ? `Cheapest finish of a common printing, priced ${timeAgo(d.pricedAt)}. ` : pricing ? 'Pricing cards… ' : ''}Basic lands and energy count as owned.</div>

    <div class="tabs" id="k-filter">${[['all', 'All'], ['missing', `Missing ${missCount}`], ['owned', `Owned ${cv.have}`]].map(([f, l]) => `<button data-f="${f}" class="${f === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${cmd.length && filter !== 'missing' || cmd.some(l => l.missing) ? `<div class="section-head"><span>Commander</span></div>${cmd.map(line).join('')}` : ''}
    <div class="section-head"><span>${filter === 'missing' ? 'Missing cards' : filter === 'owned' ? 'Owned cards' : 'Cards'} · ${rest.reduce((n, l) => n + l.qty, 0)}</span><span>${money(rest.reduce((t, l) => t + (l.unit ?? 0) * l.qty, 0), { cents: false })}</span></div>
    ${rest.map(line).join('') || '<p class="muted small" style="padding:10px 0">Nothing here.</p>'}

    <div class="row wrap" style="margin-top:16px">
      <button class="btn sm" id="k-add">+ Add card</button>
      <button class="btn sm" id="k-copy" ${missing.length ? '' : 'disabled'}>Copy missing</button>
      <button class="btn sm" id="k-export">Copy full list</button>
      ${d.game === 'mtg' ? '<a class="btn sm" target="_blank" rel="noopener" href="https://www.cardkingdom.com/builder">Card Kingdom ↗</a>' : ''}
      <button class="btn sm" id="k-price">${pricing ? 'Pricing…' : 'Re-price'}</button>
      <button class="btn sm" id="k-rename">Rename</button>
      <button class="btn sm danger" id="k-del">Delete</button>
    </div>
    ${missing.length ? `<div class="sticky-cta"><a class="btn primary block" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(missing, d.game))}">BUY ${missCount} MISSING${d.priced ? ' · ' + money(cv.missingCost) : ''} ↗</a></div>` : ''}`;

  root.querySelector('#k-filter').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; draw(); } };
  root.querySelector('#k-price').onclick = runPricing;
  root.querySelector('#k-copy').onclick = () => copy(toText(missing), 'Missing list copied');
  root.querySelector('#k-export').onclick = () => copy(toText(deck().cards.map(c => ({ ...c, missing: undefined }))), 'Decklist copied');
  root.querySelector('#k-rename').onclick = () => { const n = prompt('Deck name', d.name); if (n) save({ ...deck(), name: n.trim() }); };
  root.querySelector('#k-del').onclick = async () => { if (await confirmBox(`Delete ${d.name}?`)) { deleteRecord(id); location.hash = '#/decks'; } };
  root.querySelector('#k-add').onclick = () => openSearch({
    game: d.game, title: 'Add card to deck', onPick: c => {
      const cur = deck();
      const cards = [...cur.cards];
      const ex = cards.find(x => x.name.toLowerCase() === c.name.toLowerCase() && x.board !== 'side');
      if (ex) ex.qty += 1; else cards.push({ qty: 1, name: c.name, board: 'main' });
      const priced = { ...(cur.priced || {}) };
      const p = Math.min(...c.variants.map(v => v.market).filter(v => v != null));
      priced[c.name.toLowerCase().split(' // ')[0]] = { name: c.name, price: isFinite(p) ? p : null, image: c.image, key: c.key };
      save({ ...cur, cards, priced });
      toast(`Added ${c.name}`);
    },
  });
  root.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => {
    const cur = deck();
    save({ ...cur, cards: cur.cards.filter(c => c.name !== b.dataset.rm) });
  });
}

async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this list:', text); }
}
