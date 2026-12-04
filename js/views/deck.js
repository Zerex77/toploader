// Deck view: ownership vs collection, cost to complete, where to buy, edit.
import { esc, money, toast, confirmBox, timeAgo } from '../ui.js';
import { getRecord, putRecord, deleteRecord, restoreRecord, addWant, batch, state } from '../store.js';
import { coverage, priceDeck, tcgplayerMassEntry, toText, isBasic } from '../decklist.js';
import { openSearch } from './add.js';
import { modal } from '../ui.js';
import { analyzeMtg, analyzePokemon, fetchBracketData, deckHash } from '../power.js';
import { getPokemonMeta } from '../api/feeds.js';

let meta = null, analyzing = false;

let root, id, filter = 'all', pricing = false;

export function render(el, param) {
  root = el; id = param; filter = 'all';
  const rec = getRecord(id);
  if (!rec) { root.innerHTML = '<div class="empty"><b>Deck not found</b><a href="#/decks">Back to decks</a></div>'; return; }
  draw();
  // Older decks were priced before stats existed: price again to get card types, costs and roles.
  const stale = rec.data.priced && Object.values(rec.data.priced).some(x => x && (rec.data.game === 'mtg' ? x.t === undefined : x.cat === undefined));
  if (!rec.data.priced || stale) runPricing(); else analyze();
}

// Fetch what the power estimate needs (Commander Spellbook for MTG, the meta for Pokémon).
async function analyze() {
  if (analyzing) return;
  const d = deck();
  analyzing = true;
  try {
    if (d.game === 'mtg') {
      const h = deckHash(d);
      if (d.sb?.hash !== h) {
        const sb = await fetchBracketData(d).catch(e => { console.warn(e); return null; });
        if (sb) save({ ...deck(), sb: { ...sb, hash: h } });
      }
    } else if (!meta) {
      meta = await getPokemonMeta().catch(() => []);
    }
  } finally { analyzing = false; }
  if (root?.isConnected) draw();
}

function analysis(d) {
  return d.game === 'mtg' ? analyzeMtg(d, d.sb?.hash === deckHash(d) ? d.sb : null) : analyzePokemon(d, meta);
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
  if (root.isConnected) { draw(); analyze(); }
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
          <span class="own ${l.missing === 0 ? 'have' : l.have > 0 ? 'part' : 'miss'}">${isBasic(l.name) ? 'Basic' : l.missing === 0 ? `Owned` : l.have > 0 ? `Own ${l.have}/${l.qty}` : 'Missing'}${l.qty > 1 ? ` · ×${l.qty}` : ''}</span></span>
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
    ${pricing ? '<div class="small muted" style="margin-top:8px">Pricing…</div>' : ''}
    ${d.priced && !pricing ? powerCard(analysis(d)) : ''}

    <div class="tabs" id="k-filter">${[['all', 'All'], ['missing', `Missing ${missCount}`], ['owned', `Owned ${cv.have}`]].map(([f, l]) => `<button data-f="${f}" class="${f === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${cmd.length && filter !== 'missing' || cmd.some(l => l.missing) ? `<div class="section-head"><span>Commander</span></div>${cmd.map(line).join('')}` : ''}
    <div class="section-head"><span>${filter === 'missing' ? 'Missing cards' : filter === 'owned' ? 'Owned cards' : 'Cards'} · ${rest.reduce((n, l) => n + l.qty, 0)}</span><span>${money(rest.reduce((t, l) => t + (l.unit ?? 0) * l.qty, 0), { cents: false })}</span></div>
    ${rest.map(line).join('') || '<p class="muted small" style="padding:10px 0">Nothing here.</p>'}

    <div class="row wrap" style="margin-top:16px">
      <button class="btn sm" id="k-add">+ Add card</button>
      ${missing.length ? '<button class="btn sm" id="k-want">Want missing</button>' : ''}
      <button class="btn sm" id="k-copy" ${missing.length ? '' : 'disabled'}>Copy missing</button>
      <button class="btn sm" id="k-export">Copy full list</button>
      ${d.game === 'mtg' ? '<a class="btn sm" target="_blank" rel="noopener" href="https://www.cardkingdom.com/builder">Card Kingdom ↗</a>' : ''}
      <button class="btn sm" id="k-price">${pricing ? 'Pricing…' : 'Re-price'}</button>
      <button class="btn sm" id="k-rename">Rename</button>
      <button class="btn sm danger" id="k-del">Delete</button>
    </div>
    ${missing.length ? `<div class="sticky-cta"><a class="btn primary block" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(missing, d.game))}">Buy ${missCount} missing${d.priced ? ' · ' + money(cv.missingCost) : ''} ↗</a></div>` : ''}`;

  root.querySelector('#k-power')?.addEventListener('click', () => openPower(d, analysis(d)));
  root.querySelector('#k-want')?.addEventListener('click', async () => {
    const list = missing.filter(l => l.info?.key);
    if (!list.length) return toast('Price the deck first');
    if (!await confirmBox(`Add ${list.length} missing cards to your wishlist?`, 'Add')) return;
    batch(() => list.forEach(l => addWant({ key: l.info.key, game: d.game, name: l.info.name || l.name, image: l.info.image }, { source: `deck:${d.name}` })));
    toast('Added to wishlist');
  });
  root.querySelector('#k-filter').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; draw(); } };
  root.querySelector('#k-price').onclick = runPricing;
  root.querySelector('#k-copy').onclick = () => copy(toText(missing), 'Missing list copied');
  root.querySelector('#k-export').onclick = () => copy(toText(deck().cards.map(c => ({ ...c, missing: undefined }))), 'Decklist copied');
  root.querySelector('#k-rename').onclick = () => { const n = prompt('Deck name', d.name); if (n) save({ ...deck(), name: n.trim() }); };
  root.querySelector('#k-del').onclick = () => {
    deleteRecord(id);
    location.hash = '#/decks';
    toast(`Deleted ${d.name}`, { action: { label: 'Undo', run: () => { restoreRecord(id); location.hash = '#/deck/' + encodeURIComponent(id); } } });
  };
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

/* ---------- power & stats ---------- */

function powerCard(a) {
  const issues = a.checks.filter(c => !c.ok).length;
  const title = a.game === 'mtg' ? `Bracket ${a.bracket} · ${a.bracketName}` : a.tier ? `Meta tier ${a.tier}` : 'Casual / rogue';
  const sub = a.game === 'mtg'
    ? (a.pending ? 'Checking combos…' : a.why[0] || '')
    : a.archetype ? `${esc(a.archetype.name)}${a.archetype.share ? ` · ${a.archetype.share}% of meta` : ''}` : (a.pending ? 'Checking the meta…' : 'Not a current meta deck');
  return `<button class="power" id="k-power" style="width:100%;text-align:left;color:inherit;cursor:pointer">
    <div class="ring" style="--p:${a.power * 10}%"><span>${a.power % 1 ? a.power.toFixed(1) : a.power}</span></div>
    <div><div class="t">${title}</div><div class="s">${sub}</div>
      <div class="flags">${issues ? `<span class="chip warn">${issues} legality issue${issues > 1 ? 's' : ''}</span>` : '<span class="chip ok">Legal</span>'}
        ${a.game === 'mtg' && a.gameChangers.length ? `<span class="chip">${a.gameChangers.length} Game Changer${a.gameChangers.length > 1 ? 's' : ''}</span>` : ''}
        ${a.game === 'mtg' && a.combos.length ? `<span class="chip">${a.combos.length} combo${a.combos.length > 1 ? 's' : ''}</span>` : ''}
        <span class="chip">Details ›</span></div></div></button>`;
}

function openPower(d, a) {
  const checks = `<div class="list checks">${a.checks.map(c => `<div class="li"><span style="color:var(${c.ok ? '--up' : '--down'});width:18px">${c.ok ? '✓' : '✕'}</span><div class="grow"><div class="t">${esc(c.label)}</div>${c.detail ? `<div class="s" style="white-space:normal">${esc(c.detail)}</div>` : ''}</div></div>`).join('')}</div>`;
  let body;
  if (a.game === 'mtg') {
    const max = Math.max(1, ...a.curve);
    const roleRow = [['Ramp', a.roles.ramp], ['Card draw', a.roles.draw], ['Removal', a.roles.removal], ['Board wipes', a.roles.wipe], ['Tutors', a.roles.tutor], ['Fast mana', a.roles.fast]];
    body = `
      <p class="small muted" style="margin:-4px 0 12px">Power ${a.power}/10 is Toploader's estimate. The bracket follows the official Commander Brackets rules.</p>
      ${a.why.length ? `<div class="flags" style="margin-bottom:12px">${a.why.map(w => `<span class="chip">${esc(w)}</span>`).join('')}</div>` : ''}
      ${a.gameChangers.length ? `<div class="section-head"><span>Game Changers</span><span>${a.gameChangers.length}</span></div><p style="margin:4px 0 10px">${a.gameChangers.map(esc).join(', ')}</p>` : ''}
      ${a.combos.length ? `<div class="section-head"><span>Combos</span><span>${a.combos.length}</span></div>${a.combos.slice(0, 8).map(c => `<div style="margin:6px 0 10px"><div>${c.cards.map(esc).join(' + ')}</div><div class="small muted">${c.produces.map(esc).join(' · ')}${c.twoCard ? ' · two-card' : ''}</div></div>`).join('')}` : ''}
      ${a.mld.length ? `<div class="section-head"><span>Mass land denial</span></div><p style="margin:4px 0 10px">${a.mld.map(esc).join(', ')}</p>` : ''}
      <div class="section-head"><span>Mana curve</span><span>avg ${a.avgCmc.toFixed(2)}</span></div>
      <div class="curve">${a.curve.map((n, i) => `<div>${n || ''}<i style="height:${(n / max) * 70}px"></i>${i === 7 ? '7+' : i}</div>`).join('')}</div>
      <div class="section-head"><span>Card types</span></div>
      <div class="kv">${Object.entries(a.types).filter(([, n]) => n).map(([t, n]) => `<span>${t}</span><span>${n}</span>`).join('')}</div>
      <div class="section-head"><span>Roles</span></div>
      <div class="kv">${roleRow.map(([t, n]) => `<span>${t}</span><span>${n}</span>`).join('')}</div>
      <div class="section-head"><span>Legality · Commander</span></div>${checks}
      ${a.known < a.lines ? `<p class="small muted">${a.lines - a.known} cards not identified yet. Re-price to include them.</p>` : ''}`;
  } else {
    body = `
      <p class="small muted" style="margin:-4px 0 12px">Tier is based on the current Limitless TCG meta; power ${a.power}/10 is Toploader's estimate.</p>
      ${a.archetype ? `<p><a target="_blank" rel="noopener" href="${esc(a.archetype.url)}">${esc(a.archetype.name)} lists ↗</a></p>` : ''}
      <div class="section-head"><span>Deck makeup</span></div>
      <div class="kv"><span>Pokémon</span><span>${a.pokes}</span><span>Trainers</span><span>${a.trainers}</span><span>Energy</span><span>${a.energy}</span>
        ${Object.entries(a.split).filter(([, n]) => n).map(([t, n]) => `<span class="muted">· ${t}</span><span>${n}</span>`).join('')}
        <span>Draw &amp; search cards</span><span>${a.engine}</span></div>
      <div class="section-head"><span>Legality · Standard</span></div>${checks}`;
  }
  modal(`<h3>${esc(d.name)} <button class="btn sm" data-close>Close</button></h3>${body}`);
}
