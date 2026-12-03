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
  const shown = cv.lines.filter(l => filter === 'all' || (filter === 'missing' ? l.missing > 0 : l.missing === 0))
    .sort((a, b) => (b.board === 'commander') - (a.board === 'commander') || (b.missing > 0) - (a.missing > 0) || (b.unit ?? 0) - (a.unit ?? 0));
  root.innerHTML = `
    <a href="#/decks" class="small">‹ Decks</a>
    <div class="row" style="margin-top:8px;align-items:flex-start">
      ${d.image ? `<img src="${esc(d.image)}" alt="" style="width:84px;border-radius:8px">` : ''}
      <div class="grow"><h1>${esc(d.name)}</h1>
        <p class="sub">${d.game === 'pokemon' ? 'Pokémon' : 'MTG Commander'}${d.commander ? ' · ' + esc(d.commander) : ''}${d.source?.url ? ` · <a target="_blank" rel="noopener" href="${esc(d.source.url)}">source ↗</a>` : ''}</p></div>
    </div>
    <div class="hero">
      <div class="row"><div class="label">You own</div><span class="spacer"></span><b>${cv.have} / ${cv.total} cards</b></div>
      <div class="progress" style="margin:10px 0"><i style="width:${(cv.pct * 100).toFixed(1)}%"></i></div>
      <div class="stats">
        <div class="stat"><b>${(cv.pct * 100).toFixed(0)}%</b><span>complete</span></div>
        <div class="stat"><b>${d.priced ? money(cv.missingCost) : '…'}</b><span>to finish${cv.unpriced ? ` (+${cv.unpriced} unpriced)` : ''}</span></div>
        <div class="stat"><b>${d.priced ? money(cv.fullCost, { cents: false }) : '…'}</b><span>full deck value</span></div>
      </div>
      <div class="small muted" style="margin-top:8px">${d.pricedAt ? `Cheapest finish of a common printing, priced ${timeAgo(d.pricedAt)}. ` : ''}Basic lands and energy count as owned.</div>
    </div>

    <h2>Buy what's missing <small>${missing.length} cards</small></h2>
    <div class="row wrap">
      <a class="btn primary sm ${missing.length ? '' : 'hidden'}" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(missing, d.game))}">TCGplayer cart ↗</a>
      <button class="btn sm" id="k-copy" ${missing.length ? '' : 'disabled'}>Copy missing list</button>
      ${d.game === 'mtg' ? '<a class="btn sm" target="_blank" rel="noopener" href="https://www.cardkingdom.com/builder">Card Kingdom (paste list) ↗</a>' : '<a class="btn sm" target="_blank" rel="noopener" href="https://www.cardmarket.com/en/Pokemon/Wants">Cardmarket wants ↗</a>'}
      <button class="btn sm" id="k-price">${pricing ? 'Pricing…' : 'Re-price'}</button>
    </div>

    <h2>Cards <span class="seg" id="k-filter">${['all', 'missing', 'owned'].map(f => `<button data-f="${f}" class="${f === filter ? 'on' : ''}">${f[0].toUpperCase() + f.slice(1)}</button>`).join('')}</span></h2>
    <div class="panel" style="padding:4px 10px">
      ${shown.map(l => `<div class="deck-line">
        <span class="dot ${l.missing === 0 ? 'have' : l.have > 0 ? 'part' : 'miss'}" title="${l.have}/${l.qty} owned"></span>
        <span class="q">${l.qty}</span>
        <span class="n">${l.info?.key ? `<a href="#/card/${encodeURIComponent(l.info.key)}">${esc(l.name)}</a>` : esc(l.name)}${l.board === 'commander' ? ' <span class="chip">CMDR</span>' : ''}</span>
        <span class="p">${l.unit != null ? money(l.unit) : isBasic(l.name) ? '<span class="muted">basic</span>' : '<span class="muted">—</span>'}</span>
        <button class="btn sm" data-rm="${esc(l.name)}" aria-label="Remove ${esc(l.name)}">✕</button>
      </div>`).join('') || '<p class="muted small" style="padding:10px">Nothing here.</p>'}
    </div>
    <div class="row wrap" style="margin-top:12px">
      <button class="btn sm" id="k-add">+ Add card</button>
      <button class="btn sm" id="k-export">Copy full list</button>
      <button class="btn sm" id="k-rename">Rename</button>
      <span class="spacer"></span>
      <button class="btn sm danger" id="k-del">Delete deck</button>
    </div>`;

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
