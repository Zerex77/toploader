// Deck view: ownership vs collection, cost to complete, where to buy, edit.
import { deckBox } from '../boxview.js';
import { reduced } from '../motion.js';
import { isPreview, getPreview, setPreview, dropPreview } from '../preview.js';
import { $, esc, money, toast, confirmBox, timeAgo, pageHeader } from '../ui.js';
import { getRecord, putRecord, deleteRecord, restoreRecord, addWant, batch, state, save as saveSettings, showPrices } from '../store.js';
import { coverage, priceDeck, tcgplayerMassEntry, toText, isBasic, norm, deckText, buildPlan } from '../decklist.js';
import { openBuilder } from './builder.js';
import { manaHtml } from '../mana.js';
import { openHand } from './hand.js';
import { shareDeck } from '../share.js';
import { openSearch } from './add.js';
import { modal } from '../ui.js';
import { analyzeMtg, analyzePokemon, fetchBracketData, deckHash } from '../power.js';
import { getPokemonMeta } from '../api/feeds.js';
import { openDeckCard, deckTags, autoTag } from './deckcard.js';
import { withHistory, historyHtml } from '../deckhistory.js';
import { takeBuilder, setCommander } from '../deckops.js';
import { diffDecks, showDeckDiff } from './deckdiff.js';
import { importDeckUrl } from '../api/feeds.js';
import { pickFolder } from './decks.js';
import { communityReady, publishDeck, unpublishDeck, autoRepublish, getCommunityDeck, likeDeck, commentDeck, deleteComment, renderPrimer } from '../community.js';

let meta = null, analyzing = false;

let root, id, filter = 'all', pricing = false;
let comm = null, commFor = null; // the published version (likes, comments) of this deck

export function render(el, param) {
  root = el; id = param; filter = 'all'; editing = false;
  const rec = isPreview(id) ? (getPreview(id) ? { data: getPreview(id) } : null) : getRecord(id);
  if (!rec) { root.innerHTML = `${pageHeader('Deck', { back: '#/decks' })}<div class="empty"><b>This deck isn't here</b>${isPreview(id) ? 'Previews last until you close the app. Open it again from Popular decks.' : 'It may have been deleted on another device.'}</div>`; return; }
  comm = null; commFor = null;
  draw();
  if (takeBuilder(id)) setTimeout(() => { if (root.isConnected) location.hash = '#/build/' + encodeURIComponent(id); }, 60);
  loadComm(rec.data);
  // Older decks were priced before stats existed: price again to get card types, costs and roles.
  const stale = rec.data.priced && Object.values(rec.data.priced).some(x => x && (rec.data.game === 'mtg' ? (x.t === undefined || x.mc === undefined || x.pm === undefined) : x.cat === undefined));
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

export function refresh() { if (root?.isConnected && (isPreview(id) ? getPreview(id) : getRecord(id))) draw(); }

const deck = () => (isPreview(id) ? getPreview(id) : getRecord(id).data);
// A preview is only kept for this session; a saved deck goes to your decks and syncs.
const save = d => {
  if (isPreview(id)) { setPreview(id, d); queueMicrotask(refresh); return; }
  const next = { ...withHistory(getRecord(id)?.data, d), updatedAt: new Date().toISOString() };
  putRecord('deck', next, id);
  autoRepublish(id, next);
};
const commId = d => (isPreview(id) ? (d.source?.type === 'community' ? d.source.id : null) : d.publicId || null);
async function loadComm(d) {
  const cid = commId(d);
  if (!cid) { comm = null; commFor = null; return; }
  if (commFor !== cid) { comm = null; commFor = cid; }
  try { comm = await getCommunityDeck(cid); } catch { /* offline: try again next time */ }
  if (root?.isConnected && commFor === cid) draw();
}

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

let editing = false;

// Group lines the way players think about a deck.
const MTG_GROUPS = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Battle', 'Land'];
const PLURAL = { Creature: 'Creatures', Planeswalker: 'Planeswalkers', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Battle: 'Battles', Land: 'Lands' };
function groupOf(d, l) {
  const i = l.info || {};
  if (d.game === 'pokemon') return i.cat === 'Pokemon' ? 'Pokémon' : i.cat === 'Trainer' ? 'Trainers' : i.cat === 'Energy' || /energy$/i.test(l.name) ? 'Energy' : 'Other';
  const t = i.t || '';
  if (/\bLand\b/.test(t) && !/^(Instant|Sorcery)/.test(t)) return 'Lands';
  const k = MTG_GROUPS.find(g => t.includes(g));
  return k ? PLURAL[k] : (isBasic(l.name) ? 'Lands' : 'Other');
}
const ORDER = ['Pokémon', 'Trainers', 'Energy', 'Creatures', 'Planeswalkers', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Battles', 'Lands', 'Other'];

function draw() {
  const d = deck();
  const cv = coverage(d);
  box?.update(boxCards(d, cv));
  const missing = cv.lines.filter(l => l.missing > 0 && !isBasic(l.name));
  const plan = buildPlan(d, { useOthers: state.settings.buildUseOthers !== false });
  const sortBy = state.settings.deckSort || 'cmc';
  const view = state.settings.deckView || 'list';
  const cmcOf = l => (l.info?.cmc ?? 0);
  const isLand = l => /\bLand\b/.test(l.info?.t || '') && !/^(Instant|Sorcery)/.test(l.info?.t || '') || (d.game === 'mtg' && isBasic(l.name));
  const sorter = (a, b) => sortBy === 'name' ? a.name.localeCompare(b.name)
    : sortBy === 'price' ? (b.unit ?? -1) - (a.unit ?? -1) || a.name.localeCompare(b.name)
    : (isLand(a) - isLand(b)) || cmcOf(a) - cmcOf(b) || a.name.localeCompare(b.name);
  if (filter === 'shared' && !cv.shared) filter = 'all';
  const shown = cv.lines.filter(l => filter === 'all' || (filter === 'missing' ? l.missing > 0 && !isBasic(l.name) : filter === 'shared' ? l.short : l.have > 0)).sort(sorter);
  const cmd = shown.filter(l => l.board === 'commander');
  const rest = shown.filter(l => l.board !== 'commander');
  const groups = new Map();
  const groupMode = state.settings.deckGroup || 'type';
  const byTag = groupMode === 'tag';
  const costGroup = l => isLand(l) ? 'Lands' : d.game === 'pokemon' ? groupOf(d, l) : `${cmcOf(l) >= 7 ? '7+' : Math.floor(cmcOf(l))} mana`;
  for (const l of rest) {
    const gs = byTag ? ((l.tags || []).length ? l.tags : [groupOf(d, l) === 'Lands' ? 'Lands' : 'Untagged']) : groupMode === 'cost' ? [costGroup(l)] : [groupOf(d, l)];
    for (const g of gs) { if (!groups.has(g)) groups.set(g, []); groups.get(g).push(l); }
  }
  const tagOrder = [...deckTags(d), 'Untagged', 'Lands'];
  const costOrder = g => g === 'Lands' ? 99 : parseInt(g, 10);
  const sortGroups = (a, b) => byTag ? tagOrder.indexOf(a[0]) - tagOrder.indexOf(b[0]) : groupMode === 'cost' ? costOrder(a[0]) - costOrder(b[0]) : ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]);
  const ownBadge = l => isBasic(l.name) ? '' : l.missing === 0 ? (l.short ? '<span class="need shared">Shared</span>' : '') : l.have > 0 ? `<span class="need part">${l.have}/${l.qty}</span>` : '<span class="need">Need</span>';
  const usedIn = l => l.others.map(x => x.name).join(', ');
  const status = l => isBasic(l.name) ? ''
    : l.missing === 0 && l.short ? `<span class="own-dot shared" title="You own ${l.owned}, also used in ${esc(usedIn(l))}" aria-label="Shared: you own ${l.owned}, also used in ${esc(usedIn(l))}"></span>`
    : l.missing === 0 ? `<span class="own-dot" title="Owned${l.others.length ? `, also in ${esc(usedIn(l))}` : ''}" aria-label="Owned"></span>`
    : l.have > 0 ? `<span class="own-dot part" title="You own ${l.have} of ${l.qty}" aria-label="You own ${l.have} of ${l.qty}"></span>` : '<span class="own-dot miss" title="Missing" aria-label="Missing"></span>';
  const img = l => l.print?.image || l.info?.image || '';
  const big = l => l.print?.image || l.info?.imageLarge || l.info?.image || '';
  const line = l => `<div class="deck-line tappable compact" data-line="${esc(l.name)}" data-board="${esc(l.board || 'main')}">
        <span class="q">${l.qty > 1 || isBasic(l.name) ? l.qty : ''}</span>
        <span class="n"><span class="nm">${esc(l.name)}</span>${l.print ? `<span class="line-print">${esc(l.print.setCode)}${l.print.finish !== 'nonfoil' ? ' ✦' : ''}</span>` : ''}
          ${(l.tags || []).length && !byTag ? `<span class="line-tags">${l.tags.map(t => `<i>${esc(t)}</i>`).join('')}</span>` : ''}</span>
        ${status(l)}
        ${d.game === 'mtg' ? `<span class="mc">${manaHtml(l.info?.mc, l.info?.cmc, isLand(l))}</span>` : ''}
        <span class="p">${l.unit != null ? money(l.unit) : ''}</span>
        ${editing && l.board !== 'commander' ? `<button class="btn sm" data-tomaybe="${esc(l.name)}">Maybe</button>` : ''}
        ${editing ? `<button class="x" data-rm="${esc(l.name)}" aria-label="Remove ${esc(l.name)} from deck">✕</button>` : ''}
      </div>`;
  const tile = (l, cls) => `<button type="button" class="${cls} tappable-card${!isBasic(l.name) && l.missing > 0 ? (l.have > 0 ? ' is-part' : ' is-need') : l.short ? ' is-shared' : ''}" data-line="${esc(l.name)}" data-board="${esc(l.board || 'main')}" aria-label="${esc(l.name)}${l.qty > 1 ? `, ${l.qty} copies` : ''}">
      ${img(l) ? `<img src="${esc(view === 'stacks' ? big(l) : img(l))}" alt="" loading="lazy" draggable="false">` : `<span class="ph-name">${esc(l.name)}</span>`}
      ${l.qty > 1 ? `<span class="qb">×${l.qty}</span>` : ''}${ownBadge(l)}</button>`;
  const groupHead = (title, list) => `<h4><span>${title} · ${list.reduce((n, l) => n + l.qty, 0)}</span><span class="mono">${money(list.reduce((t, l) => t + (l.unit ?? 0) * l.qty, 0), { cents: false })}</span></h4>`;
  const group = (title, list) => view === 'stacks'
    ? `<div class="stack-col">${groupHead(title, list)}<div class="stack">${list.map(l => tile(l, 'st-card')).join('')}</div></div>`
    : view === 'grid'
      ? `<div class="deck-group">${groupHead(title, list)}<div class="dgrid">${list.map(l => tile(l, 'dg-card')).join('')}</div></div>`
      : `<div class="deck-group">${groupHead(title, list)}${list.map(line).join('')}</div>`;
  const missCount = missing.reduce((n, l) => n + l.missing, 0);
  const maybe = d.cards.filter(c => c.board === 'maybe').map(c => ({ ...c, info: d.priced?.[norm(c.name)] || null }));
  root.innerHTML = `
    <div class="deck-top">
      <a class="icon-btn" href="#/decks" data-back aria-label="Back to decks"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></a>
      <span class="eyebrow">${d.game === 'pokemon' ? 'Pokémon deck' : 'Commander deck'} · ${cv.total} cards</span>
      ${isPreview(id) ? '<span style="width:44px"></span>' : '<button class="icon-btn" id="k-menu" aria-label="More deck actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg></button>'}
    </div>
    ${isPreview(id) ? `<div class="preview-bar"><span><b>Preview</b> · not in your decks yet</span><button class="btn sm primary" id="k-keep">Save to my decks</button></div>` : ''}
    <div class="dk-hero">
    <div class="showcase">
      <button class="sbox" id="k-showcase" style="${boxTheme(d, cv)}" aria-label="Open the ${esc(d.name)} deck box and flip through its cards">
        <span class="sbox-lid"><span class="sbox-seam"></span><span class="sbox-mark">TOPLOADER</span></span>
        <span class="sbox-body">
          <span class="sbox-window">${showcaseArt(d, cv) ? `<img src="${esc(showcaseArt(d, cv))}" alt="">` : ''}</span>
          <span class="sbox-name">${esc(shortName(d.name))}</span>
          <span class="sbox-row"><span class="sbox-lcd">${String(cv.total).padStart(3, '0')} CARDS</span><span class="sbox-led${cv.total && cv.have === cv.total ? ' ok' : ''}"></span></span>
        </span>
      </button>
      <div class="shelf" aria-hidden="true"></div>
      <div class="sbox-hint">Tap to flip</div>
    </div>
    <div class="hero-info">
    <h1 class="deck-title">${esc(d.name)}</h1>
    ${d.source?.type === 'community' && isPreview(id) ? `<p class="deck-by">Shared by <a href="#/friend/${encodeURIComponent(d.source.handle)}">@${esc(d.source.handle)}</a></p>` : ''}
    ${commId(d) ? `<div class="comm-bar"><button class="btn sm${comm?.liked ? ' on-like' : ''}" id="k-like" ${comm ? '' : 'disabled'} aria-pressed="${!!comm?.liked}">${comm?.liked ? '♥' : '♡'} ${comm ? comm.likes : '…'}</button>
      <a class="btn sm ghost" href="#k-comments">💬 ${comm ? comm.comments.length : '…'}</a>${!isPreview(id) ? '<span class="chip ok">Public</span>' : ''}</div>` : ''}

    <p class="deck-summary" style="margin-top:14px">${cv.have === cv.total ? `<b>You own every card</b> in this deck.` : `You own <b>${cv.have} of ${cv.total}</b> cards.`}</p>
    <p class="small muted" style="margin:6px 0 0">${d.priced ? (showPrices() ? `Whole deck is worth about ${money(cv.fullCost, { cents: false })}.` : '') : pricing ? 'Getting prices…' : ''}</p>
    </div></div>
    ${finishCard(d)}
    ${buildCard(plan, d)}
    ${d.priced && !pricing ? powerCard(analysis(d)) : ''}
    ${d.priced && !pricing && d.game === 'mtg' ? curveStrip(analysis(d)) : ''}

    <div class="row wrap" style="margin-top:14px">
      <button class="btn sm primary" id="k-add">${isPreview(id) ? '+ Add cards' : 'Open deck builder'}</button>
      ${d.game === 'mtg' && !isPreview(id) ? '<button class="btn sm" id="k-lands">Basic lands</button>' : ''}
      <button class="btn sm" id="k-play">Playtest</button>
      ${isPreview(id) ? '<button class="btn sm" id="k-hand">Sample hand</button>' : ''}
      ${editing ? '<button class="btn sm primary" id="k-done">Done editing</button>' : ''}
    </div>

    ${d.primer ? `<details class="primer" ${isPreview(id) ? 'open' : ''}><summary>Primer${isPreview(id) ? '' : ' <button class="btn sm" id="k-primer-edit">Edit</button>'}</summary><div class="primer-body">${renderPrimer(d.primer)}</div></details>` : ''}
    <div class="row deck-controls" style="margin-top:12px">
      <div class="tabs" id="k-filter">${[['all', 'All'], ['missing', `Missing ${missCount}`], ['owned', `Owned ${cv.have}`], ...(cv.shared && !isPreview(id) ? [['shared', `Shared ${cv.shared}`]] : [])].map(([f, l]) => `<button data-f="${f}" class="${f === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="spacer"></span>
      <div class="seg sm icon-seg" id="k-view" role="tablist" aria-label="Show cards as">${[['list', 'List', '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>'], ['stacks', 'Stacks', '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="7" height="18" rx="1.5"/><rect x="13" y="3" width="7" height="18" rx="1.5"/><path d="M4 7h7M4 11h7M13 7h7"/></svg>'], ['grid', 'Grid', '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.2"/><rect x="13" y="4" width="7" height="7" rx="1.2"/><rect x="4" y="13" width="7" height="7" rx="1.2"/><rect x="13" y="13" width="7" height="7" rx="1.2"/></svg>']].map(([k, l, ic]) => `<button role="tab" data-v="${k}" aria-label="${l}" title="${l}" aria-selected="${view === k}" class="${view === k ? 'on' : ''}">${ic}</button>`).join('')}</div>
    </div>
    <div class="row deck-controls view-row">
      <label class="mini-select"><span class="sr-only">Group by</span><select id="k-group" aria-label="Group by">${[['type', 'By type'], ...(d.game === 'mtg' ? [['cost', 'By mana value']] : []), ['tag', 'By tag']].map(([k, l]) => `<option value="${k}" ${groupMode === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="mini-select"><span class="sr-only">Sort by</span><select id="k-sort" aria-label="Sort by">${[['cmc', d.game === 'mtg' ? 'Mana value' : 'Default'], ['name', 'Name'], ['price', 'Price']].map(([k, l]) => `<option value="${k}" ${sortBy === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    ${byTag && !rest.some(l => (l.tags || []).length) ? `<div class="tag-hint"><span>No tags yet. Tap a card to tag it${d.game === 'mtg' && d.priced ? ', or let Toploader suggest tags from each card\'s rules text' : ''}.</span>${d.game === 'mtg' && d.priced ? '<button class="btn sm primary" id="k-autotag">Auto-tag</button>' : ''}</div>` : ''}
    ${view === 'stacks' && missCount && filter !== 'owned' ? '<p class="stack-legend"><i></i> Red edge: you don’t own it yet. Tap any card to see it big.</p>' : view !== 'list' ? '<p class="stack-legend">Tap any card to see it big.</p>' : ''}
    <div class="deck-cards view-${view}">
    ${cmd.length ? group(cmd.length > 1 ? 'Commanders' : 'Commander', cmd) : d.game === 'mtg' && filter === 'all' && !isPreview(id) && rest.length ? `<div class="deck-group cmd-empty"><h4><span>Commander</span></h4><div class="cmd-hint"><span>No commander set. Pick one so it leads the list and fronts the deck box.</span><button class="btn sm primary" id="k-pickcmd">Choose</button></div></div>` : ''}
    ${[...groups.entries()].sort(sortGroups).map(([g, list]) => group(g, list)).join('') || '<p class="muted small" style="padding:10px 0">Nothing here.</p>'}
    </div>
    ${maybe.length && filter === 'all' ? `<div class="deck-group maybe-group"><h4><span>Maybeboard · ${maybe.length}</span><span class="small muted">Not counted in the deck</span></h4>${maybe.map(l => `<div class="deck-line tappable" data-line="${esc(l.name)}" data-board="maybe">
        ${l.info?.image ? `<img src="${esc(l.info.image)}" alt="" loading="lazy" style="width:34px;height:47px;object-fit:cover;border-radius:2px">` : '<span style="width:34px;height:47px;background:var(--panel-2);border-radius:2px;display:block"></span>'}
        <span class="n">${esc(l.name)}</span>
        <span class="p">${l.info?.price != null ? money(l.info.price) : '—'}</span>
        <button class="btn sm" data-promote="${esc(l.name)}">+ Deck</button>
        <button class="x" data-unmaybe="${esc(l.name)}" aria-label="Remove ${esc(l.name)} from the maybeboard">✕</button>
      </div>`).join('')}</div>` : ''}
    ${isPreview(id) ? '' : historyHtml(d)}
    ${commId(d) ? `<section class="comments" id="k-comments"><h2>Comments <small>${comm ? comm.comments.length : ''}</small></h2>
      ${comm ? (comm.comments.length ? comm.comments.map(c => `<div class="cmt"><div class="cmt-h"><b>${esc(c.who)}</b> <span class="muted small">@${esc(c.handle || '')} · ${esc(timeAgo(c.at))}</span>${c.canDelete ? `<button class="x" data-delc="${esc(c.id)}" aria-label="Delete comment">✕</button>` : ''}</div><div class="cmt-b">${esc(c.body)}</div></div>`).join('') : '<p class="small muted">No comments yet.</p>') : '<div class="skeleton" style="height:48px"></div>'}
      <form class="cmt-form" id="k-cform"><textarea class="input" id="k-ctext" maxlength="1000" rows="2" placeholder="Add a comment" aria-label="Add a comment"></textarea><button class="btn primary sm">Post</button></form>
    </section>` : ''}
    ${plan.buy.length ? `<div class="sticky-cta"><a class="btn primary block" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(plan.buy, d.game))}">Buy the ${plan.buyN} you need${d.priced ? ' · ' + money(plan.buyCost) : ''} on TCGplayer ↗</a></div>` : ''}`;

  root.querySelector('#k-power')?.addEventListener('click', () => openPower(d, analysis(d)));
  root.querySelector('#k-finish')?.addEventListener('click', async () => (await import('../finisher.js')).openFinisher({ deck, save }));
  root.querySelector('#k-showcase').addEventListener('click', e => openBox(d, coverage(deck()), e.currentTarget));
  root.querySelector('#k-want')?.addEventListener('click', () => wantMissing(d, missing));
  root.querySelector('#k-done')?.addEventListener('click', () => { editing = false; draw(); });
  root.querySelector('#k-menu')?.addEventListener('click', () => deckMenu(d, missing));
  root.querySelector('#k-keep')?.addEventListener('click', () => {
    const rec = putRecord('deck', { ...deck(), createdAt: new Date().toISOString() });
    dropPreview(id);
    toast(`Saved ${shortName(rec.data?.name || deck().name)} to your decks`);
    location.replace('#/deck/' + encodeURIComponent(rec.id));
  });
  root.querySelector('#k-filter').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; draw(); } };
  root.querySelector('#k-group').onchange = e => { state.settings.deckGroup = e.target.value; saveSettings(); draw(); };
  root.querySelector('#k-sort').onchange = e => { state.settings.deckSort = e.target.value; saveSettings(); draw(); };
  root.querySelector('#k-view').onclick = e => { const b = e.target.closest('button[data-v]'); if (b) { state.settings.deckView = b.dataset.v; saveSettings(); draw(); } };
  root.querySelector('#k-curve')?.addEventListener('click', () => openPower(deck(), analysis(deck())));
  // Tapping a card lifts it into the showcase; swipe there to flip through the deck in screen order.
  const inspect = (sel, el) => {
    const els = [...root.querySelectorAll(sel)];
    const list = els.map(x => ({ name: x.dataset.line, board: x.dataset.board || 'main' }));
    const art = x => x && (x.querySelector('img') || x);
    const find = it => art([...root.querySelectorAll(sel)].find(x => x.dataset.line === it.name && (x.dataset.board || 'main') === it.board));
    openDeckCard({ deck, save, name: el.dataset.line, board: el.dataset.board || 'main', from: art(el), list, fromFor: i => find(list[i]) });
  };
  root.querySelectorAll('.tappable-card').forEach(c => c.addEventListener('click', () => inspect('.tappable-card', c)));
  root.querySelector('#k-autotag')?.addEventListener('click', () => runAutoTag());
  root.querySelectorAll('.deck-line.tappable').forEach(row => row.addEventListener('click', e => {
    if (e.target.closest('button, a')) return;
    inspect('.deck-line.tappable', row);
  }));
  root.querySelector('#k-add').onclick = () => { if (isPreview(id)) openBuilder({ deck, save }); else location.hash = '#/build/' + encodeURIComponent(id); };
  root.querySelector('#k-build')?.addEventListener('click', () => openBuildPlan());
  root.querySelector('#k-lands')?.addEventListener('click', async () => (await import('./lands.js')).openLands({ deck, save }));
  root.querySelector('#k-pickcmd')?.addEventListener('click', () => pickCommanderFromDeck());
  root.querySelector('#k-hand')?.addEventListener('click', () => openHand(deck()));
  root.querySelector('#k-primer-edit')?.addEventListener('click', e => { e.preventDefault(); editPrimer(); });
  root.querySelector('#k-like')?.addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    try { const r = await likeDeck(commId(deck())); comm = { ...comm, liked: r.liked, likes: r.likes }; } catch (err) { toast(err.message); }
    draw();
  });
  root.querySelector('#k-cform')?.addEventListener('submit', async e => {
    e.preventDefault();
    const ta = root.querySelector('#k-ctext');
    const body = ta.value.trim(); if (!body) return;
    if (!(await communityReady())) return toast('Pick a handle in Friends to comment.');
    try { await commentDeck(commId(deck()), body); ta.value = ''; await loadComm(deck()); } catch (err) { toast(err.message); }
  });
  root.querySelectorAll('[data-delc]').forEach(b => b.onclick = async () => {
    if (!(await confirmBox('Delete this comment?', 'Delete'))) return;
    try { await deleteComment(b.dataset.delc); await loadComm(deck()); } catch (err) { toast(err.message); }
  });
  root.querySelector('#k-play').onclick = async () => (await import('./playtest.js')).openPlaytest(deck());
  root.querySelector('#k-share')?.addEventListener('click', () => shareDeck(deck()));
  const moveTo = (name, from, to) => {
    const cur = deck();
    const cards = cur.cards.map(c => ({ ...c }));
    const i = cards.findIndex(c => (from === 'maybe' ? c.board === 'maybe' : c.board !== 'maybe' && c.board !== 'commander') && c.name === name);
    if (i < 0) return;
    const [card] = cards.splice(i, 1);
    if (to) {
      const ex = cards.find(c => c.board === to && c.name === name);
      if (ex) ex.qty += 1; else cards.push({ ...card, qty: to === 'maybe' ? 1 : card.qty, board: to });
    }
    save({ ...cur, cards });
    return card;
  };
  root.querySelectorAll('[data-promote]').forEach(b => b.onclick = () => { moveTo(b.dataset.promote, 'maybe', 'main'); toast(`Moved ${b.dataset.promote} into the deck`); });
  root.querySelectorAll('[data-unmaybe]').forEach(b => b.onclick = () => {
    const card = moveTo(b.dataset.unmaybe, 'maybe', null);
    toast(`Removed ${b.dataset.unmaybe}`, { action: { label: 'Undo', run: () => { const cur = deck(); save({ ...cur, cards: [...cur.cards, card] }); } } });
  });
  root.querySelectorAll('[data-tomaybe]').forEach(b => b.onclick = () => { moveTo(b.dataset.tomaybe, 'main', 'maybe'); toast(`Moved ${b.dataset.tomaybe} to the maybeboard`); });

  root.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => {
    const cur = deck();
    const removed = cur.cards.filter(c => c.name === b.dataset.rm);
    save({ ...cur, cards: cur.cards.filter(c => c.name !== b.dataset.rm) });
    toast(`Removed ${b.dataset.rm}`, { action: { label: 'Undo', run: () => { const now = deck(); save({ ...now, cards: [...now.cards, ...removed] }); } } });
  });
}

// Everything that isn't an everyday action lives here.
function deckMenu(d, missing) {
  const ic = p => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
  const m = modal(`<h3>${esc(d.name)} <button class="btn sm" data-close>Close</button></h3>
    <div class="menu-list">
      <button data-a="hand">${ic('<rect x="3" y="6" width="8" height="12" rx="1.5" transform="rotate(-12 7 12)"/><rect x="11" y="5" width="8" height="12" rx="1.5" transform="rotate(10 15 11)"/>')}Sample hand</button>
      ${missing.length ? `<button data-a="want">${ic('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>')}Add ${missing.length} missing to wishlist</button>` : ''}
      <button data-a="duplicate">${ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/><path d="M14 11v6M11 14h6"/>')}Duplicate deck</button>
      <button data-a="folder">${ic('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>')}${d.folder ? `Folder: ${esc(d.folder)}` : 'Put in a folder'}</button>
      <button data-a="pin">${ic('<path d="M12 17v4M8 3h8l-1 6 3 3v2H6v-2l3-3z"/>')}${d.pinned ? 'Unpin from the top' : 'Pin to the top'}</button>
      ${d.game === 'mtg' && !isPreview(id) ? `<button data-a="sync">${ic('<path d="M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3"/><path d="M4 4v4h4M20 20v-4h-4"/>')}${d.source?.url ? `Update from ${d.source?.url ? (/archidekt/.test(d.source.url) ? 'Archidekt' : 'Moxfield') : 'Moxfield'}` : 'Link a Moxfield deck'}</button>` : ''}
      ${!isPreview(id) ? `<button data-a="check">${ic('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 12l2 2 4-4"/>')}Check against my real deck (scan)</button>` : ''}
      <button data-a="rename">${ic('<path d="M4 20h4L19 9l-4-4L4 16z"/>')}Rename deck</button>
      <button data-a="edit">${ic('<path d="M4 7h16M4 12h16M4 17h10"/>')}Remove cards from the list</button>
      ${missing.length ? `<button data-a="copy-missing">${ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>')}Copy missing cards</button>` : ''}
      <button data-a="share">${ic('<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 11l7.6-3.8M8.2 13l7.6 3.8"/>')}Share deck link</button>
      <button data-a="copy-all">${ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>')}Copy full decklist</button>
      <button data-a="price">${ic('<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>')}Refresh prices</button>
      <button data-a="primer">${ic('<path d="M5 4h11l3 3v13H5z"/><path d="M8 10h8M8 14h8M8 18h5"/>')}${d.primer ? 'Edit primer' : 'Write a primer'}</button>
      ${d.publicId ? `<button data-a="unpublish">${ic('<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.5 2.5 13.5 0 16M12 4c-2.5 2.5-2.5 13.5 0 16"/><path d="M5 5l14 14"/>')}Unpublish from Community</button>` : `<button data-a="publish">${ic('<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.5 2.5 13.5 0 16M12 4c-2.5 2.5-2.5 13.5 0 16"/>')}Publish to Community</button>`}
      ${d.game === 'mtg' ? `<button data-a="autotag">${ic('<path d="M3 12V4h8l9 9-8 8z"/><circle cx="7.5" cy="8.5" r="1.3"/>')}Auto-tag cards</button>` : ''}
      ${d.source?.url ? `<a href="${esc(d.source.url)}" target="_blank" rel="noopener">${ic('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>')}Open original list</a>` : ''}
      ${d.game === 'mtg' ? `<a href="https://www.cardkingdom.com/builder" target="_blank" rel="noopener">${ic('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>')}Price on Card Kingdom</a>` : ''}
      <button data-a="delete" class="danger">${ic('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>')}Delete deck</button>
    </div>`);
  m.el.querySelector('.menu-list').addEventListener('click', e => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    m.close();
    const a = b.dataset.a;
    if (a === 'rename') renameDeck(d);
    if (a === 'sync') syncFromLink();
    if (a === 'check') { location.hash = '#/scan?check=' + encodeURIComponent(id); }
    if (a === 'hand') openHand(deck());
    if (a === 'want') wantMissing(d, missing);
    if (a === 'duplicate') duplicateDeck();
    if (a === 'folder') pickFolder(deck(), f => { save({ ...deck(), folder: f || undefined }); toast(f ? `Moved to ${f}` : 'Removed from its folder'); });
    if (a === 'pin') { const p = !deck().pinned; save({ ...deck(), pinned: p }); toast(p ? 'Pinned to the top of your decks' : 'Unpinned'); }
    if (a === 'edit') { editing = true; draw(); toast('Tap ✕ next to a card to remove it'); }
    if (a === 'copy-missing') copy(toText(missing), 'Missing cards copied');
    if (a === 'copy-all') copy(deckText(deck()), 'Decklist copied');
    if (a === 'share') shareDeck(deck());
    if (a === 'price') runPricing();
    if (a === 'autotag') runAutoTag();
    if (a === 'primer') editPrimer();
    if (a === 'publish') publishFlow();
    if (a === 'unpublish') unpublishFlow();
    if (a === 'delete') {
      deleteRecord(id);
      location.hash = '#/decks';
      toast(`Deleted ${d.name}`, { action: { label: 'Undo', run: () => { restoreRecord(id); location.hash = '#/deck/' + encodeURIComponent(id); } } });
    }
  });
}

// Pull the latest list from the deck's Moxfield/Archidekt link and show what changed.
async function syncFromLink() {
  const d = deck();
  let url = d.source?.url;
  if (!url) {
    const m = modal(`<h3>Link a Moxfield deck <button class="btn sm" data-close>Cancel</button></h3>
      <p class="small muted" style="margin-top:0">Paste the deck's Moxfield or Archidekt link. After this, <b>Update from Moxfield</b> pulls in your changes any time. The deck must be Public or Unlisted.</p>
      <form id="lk-f"><input class="input" id="lk-url" placeholder="https://www.moxfield.com/decks/…" autocomplete="off"><button class="btn primary block" style="margin-top:10px">Check for changes</button></form>`);
    m.el.querySelector('#lk-f').addEventListener('submit', e => {
      e.preventDefault();
      const v = m.el.querySelector('#lk-url').value.trim();
      if (!/moxfield\.com\/decks\/|archidekt\.com\/(api\/)?decks\//.test(v)) return toast('That doesn’t look like a Moxfield or Archidekt deck link');
      m.close(); runSync(v);
    });
    return;
  }
  runSync(url);
}

async function runSync(url) {
  const site = /archidekt/.test(url) ? 'Archidekt' : 'Moxfield';
  toast(`Checking ${site}…`);
  let imp;
  try { imp = await importDeckUrl(url); } catch (e) { return toast(e.message); }
  const d = deck();
  const diff = diffDecks(d.cards, imp.cards, { boards: ['main', 'commander'] });
  showDeckDiff(diff, {
    title: `Update from ${site}`,
    note: `Compared with “${esc(imp.name || 'the deck')}” on ${site}. Cards that stay keep the printing and tags you chose here.`,
    applyLabel: `Update to match ${site}`,
    onApply: () => {
      const before = deck();
      const old = new Map(before.cards.map(c => [norm(c.name) + '|' + (c.board || 'main'), c]));
      const cards = imp.cards.map(c => { const o = old.get(norm(c.name) + '|' + c.board); return { ...c, ...(o?.print && !c.print ? { print: o.print } : {}), ...(o?.tags?.length && !c.tags?.length ? { tags: o.tags } : {}) }; });
      save({ ...before, cards, commander: imp.commander || before.commander, source: { type: 'url', url } });
      toast(`Updated from ${site}`, { action: { label: 'Undo', run: () => save(before) } });
      if (deck().cards.some(c => !isBasic(c.name) && !deck().priced?.[norm(c.name)])) runPricing(); else draw();
    },
  });
  // Even with no changes, remember the link for next time.
  if (!diff.added.length && !diff.removed.length && d.source?.url !== url) save({ ...d, source: { type: 'url', url } });
}

function wantMissing(d, missing) {
  const list = missing.filter(l => l.info?.key);
  if (!list.length) return toast('Still getting prices. Try again in a moment.');
  const ids = [];
  batch(() => list.forEach(l => ids.push(addWant({ key: l.info.key, game: d.game, name: l.info.name || l.name, image: l.info.image }, { source: `deck:${d.name}` }).id)));
  toast(`Added ${list.length} cards to your wishlist`, { action: { label: 'Undo', run: () => batch(() => ids.forEach(deleteRecord)) } });
}

// A copy to try changes on (a budget version, a different build). Not published, no history.
function duplicateDeck() {
  const { id: _i, publicId: _p, history: _h, primer: _pr, pinned: _pin, ...rest } = deck();
  const rec = putRecord('deck', { ...rest, name: `${rest.name} (copy)`, createdAt: new Date().toISOString() });
  toast('Duplicated. You’re now editing the copy.');
  location.hash = '#/deck/' + encodeURIComponent(rec.id);
}

async function publishFlow() {
  if (!(await communityReady())) { toast('Sign in and pick a handle in Friends first.'); return; }
  const d = deck();
  if (!(await confirmBox(`Publish ${d.name}? Anyone signed in to Toploader can see the list${d.primer ? ', your primer' : ''} and comment on it. Your collection and prices stay private. Edits you make later update it automatically.`, 'Publish'))) return;
  try {
    const publicId = await publishDeck(id, d);
    save({ ...deck(), publicId });
    toast('Published. It\'s in Community on the Decks tab.');
    loadComm(deck());
  } catch (e) { toast(e.message); }
}

async function unpublishFlow() {
  if (!(await confirmBox('Unpublish this deck? Its likes and comments are deleted too.', 'Unpublish'))) return;
  try {
    await unpublishDeck(id);
    const cur = { ...deck() }; delete cur.publicId;
    save(cur); comm = null; commFor = null;
    toast('Unpublished');
  } catch (e) { toast(e.message); }
}

function editPrimer() {
  const d = deck();
  const m = modal(`<h3>Primer <button class="btn sm" data-close>Cancel</button></h3>
    <p class="small muted" style="margin:0 0 8px">How the deck plays, key cards, mulligan tips. Use # for headings, **bold**, *italics* and - for lists.</p>
    <textarea class="input primer-edit" id="pr-text" maxlength="20000" rows="12">${esc(d.primer || '')}</textarea>
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="pr-prev">Preview</button><span class="spacer"></span><button class="btn primary" id="pr-save">Save primer</button></div>
    <div class="primer-body" id="pr-out" hidden></div>`);
  const ta = m.el.querySelector('#pr-text'), out = m.el.querySelector('#pr-out');
  m.el.querySelector('#pr-prev').onclick = () => { out.hidden = !out.hidden; out.innerHTML = renderPrimer(ta.value); };
  m.el.querySelector('#pr-save').onclick = () => { save({ ...deck(), primer: ta.value.trim() }); m.close(); toast('Primer saved'); };
}

function runAutoTag() {
  const cur = deck();
  if (!cur.priced) return toast('Getting prices first, then try again.');
  const { deck: next, count } = autoTag(cur);
  if (!count) return toast('Every card that could be tagged already has tags.');
  save(next);
  state.settings.deckGroup = 'tag'; saveSettings();
  draw();
  toast(`Tagged ${count} cards. Tap any card to change its tags.`, { action: { label: 'Undo', run: () => save(cur) } });
}

// Choose the commander from the cards already in the deck (legendary creatures first).
function pickCommanderFromDeck() {
  const d = deck();
  const legal = n => /Legendary.*Creature|Legendary.*Planeswalker/i.test(d.priced?.[norm(n)]?.t || '');
  const lines = d.cards.filter(c => c.board === 'main' && !isBasic(c.name));
  const legends = lines.filter(c => legal(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const others = lines.filter(c => !legal(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const row = c => { const img = c.print?.image || d.priced?.[norm(c.name)]?.image; return `<button class="li pcd-row" data-n="${esc(c.name)}" style="width:100%;text-align:left;background:none;border-left:0;border-right:0;border-top:0;color:inherit;font:inherit">
    ${img ? `<img src="${esc(img)}" alt="" loading="lazy" style="width:34px;height:47px;object-fit:cover;border-radius:3px">` : ''}<div class="grow"><div class="t">${esc(c.name)}</div><div class="s">${esc(d.priced?.[norm(c.name)]?.t || '')}</div></div><div class="v">›</div></button>`; };
  const m = modal(`<h3>Choose a commander <button class="btn sm" data-close>Cancel</button></h3>
    ${legends.length ? `<div class="list">${legends.map(row).join('')}</div>` : '<p class="small muted" style="margin-top:0">No legendary creatures in this deck yet. Add one from + Add cards, or pick any card below.</p>'}
    ${others.length ? `<details class="more" style="margin-top:12px"${legends.length ? '' : ' open'}><summary>Other cards in the deck</summary><div class="list">${others.map(row).join('')}</div></details>` : ''}`);
  m.el.addEventListener('click', e => {
    const r = e.target.closest('.pcd-row'); if (!r) return;
    m.close();
    save(setCommander(deck(), r.dataset.n, { from: 'main', mode: 'replace' }));
    toast(`${r.dataset.n} is now the commander`);
  });
}

function renameDeck(d) {
  const m = modal(`<h3>Rename deck <button class="btn sm" data-close>Cancel</button></h3>
    <label class="field"><span>Name</span><input class="input" id="rn-name" value="${esc(d.name)}" maxlength="80"></label>
    <button class="btn primary block" id="rn-save">Save</button>`);
  const input = m.el.querySelector('#rn-name');
  const go = () => { const n = input.value.trim(); if (n) { save({ ...deck(), name: n }); m.close(); } };
  m.el.querySelector('#rn-save').onclick = go;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this list:', text); }
}

/* ---------- power & stats ---------- */

// Mana symbols from a cost like "{2}{W}{U/B}". Lands show nothing; unknown costs show the mana value.

// "Cost to build": what you can use from your collection, what's in other decks, what to buy.
// A Commander deck short of 100: offer to finish it.
function finishCard(d) {
  if (isPreview(id) || d.game !== 'mtg' || !(d.format === 'commander' || d.cards.some(c => c.board === 'commander'))) return '';
  const n = d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);
  if (n >= 100) return '';
  return `<button class="finish-card" id="k-finish">
    <div class="co-ring" style="--p:${n}%"><b>${n}</b></div>
    <div class="grow"><div class="t">Finish this deck</div><div class="s">${100 - n} card${100 - n === 1 ? '' : 's'} to go. Fill the gaps with your cards and the top picks for your commander.</div></div>
    <span class="fc-go" aria-hidden="true">›</span></button>`;
}

function buildCard(plan, d) {
  if (!plan.total) return '';
  const pct = n => (100 * n / plan.total).toFixed(1);
  const done = !plan.buyN && !plan.pullN;
  return `<button class="build-card" id="k-build" aria-label="Cost to build: see the plan">
    <div class="bc-top"><span class="bc-k">Cost to build</span><b class="mono">${done ? 'Ready' : d.priced ? money(plan.buyCost) : '…'}</b></div>
    <div class="bc-bar" aria-hidden="true"><i class="r" style="width:${pct(plan.readyN)}%"></i><i class="p" style="width:${pct(plan.pullN)}%"></i><i class="b" style="width:${pct(plan.buyN)}%"></i></div>
    <div class="bc-legend"><span><i class="r"></i>${plan.readyN} ready</span>${plan.pullN ? `<span><i class="p"></i>${plan.pullN} in other decks</span>` : ''}${plan.buyN ? `<span><i class="b"></i>${plan.buyN} to buy</span>` : ''}<span class="bc-more">Plan ›</span></div>
  </button>`;
}

function openBuildPlan() {
  const m = modal('<div id="bp"></div>');
  const el = m.el.querySelector('#bp');
  const drawPlan = () => {
    const d = deck();
    const useOthers = state.settings.buildUseOthers !== false;
    const plan = buildPlan(d, { useOthers });
    const byDeck = new Map();
    for (const l of plan.pull) for (const f of l.from) { if (!byDeck.has(f.id)) byDeck.set(f.id, { name: f.name, cards: [] }); byDeck.get(f.id).cards.push({ name: l.name, n: f.n, img: l.print?.image || l.info?.image }); }
    const row = (name, n, img, right = '') => `<div class="li bp-row">${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">` : '<span class="thumb ph-thumb"></span>'}<div class="grow"><div class="t">${n > 1 ? `<span class="mono">${n}×</span> ` : ''}${esc(name)}</div></div>${right}</div>`;
    el.innerHTML = `<h3>Cost to build <button class="btn sm" data-close>Done</button></h3>
      <div class="bp-sum">
        <div><b class="mono">${plan.readyN}</b><span>ready in your collection</span></div>
        <div><b class="mono">${plan.pullN}</b><span>in your other decks</span></div>
        <div><b class="mono">${plan.buyN}</b><span>to buy${d.priced ? ` · ${money(plan.buyCost)}` : ''}</span></div>
      </div>
      <label class="switch-row"><span><b>Use cards from my other decks</b><small>Off: count cards in other decks as unavailable, so you'd buy them</small></span><input type="checkbox" id="bp-others" ${useOthers ? 'checked' : ''}><i aria-hidden="true"></i></label>
      ${plan.pull.length ? `<h4 class="dc-h">Pull from your other decks</h4>${[...byDeck.entries()].map(([id, g]) => `<div class="bp-deck"><a href="#/deck/${encodeURIComponent(id)}" data-close>${esc(g.name)} ›</a><div class="list">${g.cards.map(c => row(c.name, c.n, c.img)).join('')}</div></div>`).join('')}` : ''}
      ${plan.buy.length ? `<h4 class="dc-h">Buy ${plan.buyN} card${plan.buyN === 1 ? '' : 's'}${d.priced ? ` · ${money(plan.buyCost)}` : ''}${plan.unpriced ? ` <small class="muted">+${plan.unpriced} unpriced</small>` : ''}</h4>
        <div class="list">${[...plan.buy].sort((a, b) => (b.price ?? 0) - (a.price ?? 0)).map(l => row(l.name, l.n, l.print?.image || l.info?.image, `<span class="v mono">${l.price != null ? money(l.price * l.n) : '—'}</span>`)).join('')}</div>
        <div class="row" style="gap:8px;margin-top:10px">
          <a class="btn primary grow" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(plan.buy, d.game))}">Buy on TCGplayer ↗</a>
          <button class="btn grow" id="bp-want">♡ Add to wishlist</button></div>
        <button class="btn block ghost" id="bp-packs" style="margin-top:8px">Rather open packs? See which ones carry these</button>` : '<p class="small ok-text">Nothing to buy: you have every card.</p>'}
      ${plan.ready.length ? `<details class="more" style="margin-top:12px"><summary>Ready in your collection · ${plan.readyN}</summary><div class="list">${plan.ready.map(l => row(l.name, l.n, l.print?.image || l.info?.image)).join('')}</div></details>` : ''}
      <p class="small muted" style="margin-top:10px">Prices are the cheapest finish of each card at today's market price. Counts use every copy in your collection, any printing.</p>`;
  };
  el.addEventListener('change', e => { if (e.target.id === 'bp-others') { state.settings.buildUseOthers = e.target.checked; saveSettings(); drawPlan(); if (root?.isConnected) draw(); } });
  el.addEventListener('click', e => {
    if (e.target.closest('#bp-packs')) {
      const dk = deck(), plan = buildPlan(dk, { useOthers: state.settings.buildUseOthers !== false });
      return import('../packs.js').then(mm => mm.openPacks({ game: dk.game, title: `Packs for ${dk.name}`, missing: plan.buy.map(l => ({ name: l.name, key: l.info?.key, price: l.price, image: l.print?.image || l.info?.image })) }));
    }
    if (!e.target.closest('#bp-want')) return;
    const d = deck(), plan = buildPlan(d, { useOthers: state.settings.buildUseOthers !== false });
    wantMissing(d, plan.buy.map(l => ({ ...l, missing: l.n })));
  });
  drawPlan();
}

const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
function manaBaseHtml(mb) {
  if (!mb || !mb.hasCosts || !mb.rows.length) return '';
  const max = Math.max(1, ...mb.rows.map(r => Math.max(r.sources, r.target)));
  return `<div class="section-head"><span>Mana base</span><span>${mb.lands} lands</span></div>
    <div class="mb-rows">${mb.rows.map(r => `<div class="mb-row${r.low ? ' low' : ''}">
      <i class="ms ms-${r.c.toLowerCase()}"></i>
      <div class="mb-bar"><span style="width:${(r.sources / max) * 100}%"></span>${r.target ? `<em style="left:${(r.target / max) * 100}%" title="Suggested"></em>` : ''}</div>
      <div class="mb-txt"><b>${r.sources}</b> source${r.sources === 1 ? '' : 's'} · ${r.symbols} symbol${r.symbols === 1 ? '' : 's'}${r.low ? ` · <span class="warn-text">aim for ~${r.target}</span>` : ''}</div></div>`).join('')}</div>
    <p class="small muted" style="margin:6px 0 10px">Sources are lands that make that color. The mark shows a suggested count based on how much of the deck needs each color. Mana rocks and dorks help but aren’t counted.</p>`;
}

// Small always-visible stats: mana curve, average, colors. Tap for the full breakdown.
function curveStrip(a) {
  const max = Math.max(1, ...a.curve);
  const pipTotal = Object.values(a.pips).reduce((t, n) => t + n, 0) || 1;
  return `<button class="curve-strip" id="k-curve" aria-label="Mana curve, average ${a.avgCmc.toFixed(2)}. Tap for deck stats">
    <div class="cs-bars">${a.curve.map((n, i) => `<div><b>${n || ''}</b><i style="height:${Math.max(n ? 3 : 0, (n / max) * 34)}px"></i><span>${i === 7 ? '7+' : i}</span></div>`).join('')}</div>
    <div class="cs-side"><div class="cs-avg"><b class="mono">${a.avgCmc.toFixed(2)}</b><span>avg mana value</span></div>
      <div class="cs-pips">${['W', 'U', 'B', 'R', 'G'].filter(c => a.pips[c]).map(c => `<i class="ms ms-${c.toLowerCase()}" style="flex:${a.pips[c] / pipTotal}"></i>`).join('')}</div>
      <span class="cs-more">${a.manaBase?.low?.length ? `<span class="warn-text">Low ${a.manaBase.low.map(c => COLOR_NAMES[c]).join(', ')} sources</span>` : 'Stats ›'}</span></div></button>`;
}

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
        ${a.game === 'mtg' && deck()?.targetBracket ? `<span class="chip ${deck().targetBracket === a.bracket ? 'ok' : 'warn'}">Target ${deck().targetBracket}${deck().targetBracket === a.bracket ? ' ✓' : ''}</span>` : ''}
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
      ${isPreview(id) ? '' : `<button class="btn primary block" id="pw-plan" style="margin-bottom:14px">Plan for a bracket${d.targetBracket ? ` · target ${d.targetBracket}` : ''}</button>`}
      ${a.why.length ? `<div class="flags" style="margin-bottom:12px">${a.why.map(w => `<span class="chip">${esc(w)}</span>`).join('')}</div>` : ''}
      ${a.gameChangers.length ? `<div class="section-head"><span>Game Changers</span><span>${a.gameChangers.length}</span></div><p style="margin:4px 0 10px">${a.gameChangers.map(esc).join(', ')}</p>` : ''}
      ${a.combos.length ? `<div class="section-head"><span>Combos</span><span>${a.combos.length}</span></div>${a.combos.slice(0, 8).map(c => `<div style="margin:6px 0 10px"><div>${c.cards.map(esc).join(' + ')}</div><div class="small muted">${c.produces.map(esc).join(' · ')}${c.twoCard ? ' · two-card' : ''}</div></div>`).join('')}` : ''}
      ${a.mld.length ? `<div class="section-head"><span>Mass land denial</span></div><p style="margin:4px 0 10px">${a.mld.map(esc).join(', ')}</p>` : ''}
      <div class="section-head"><span>Mana curve</span><span>avg ${a.avgCmc.toFixed(2)}</span></div>
      <div class="curve">${a.curve.map((n, i) => `<div>${n || ''}<i style="height:${(n / max) * 70}px"></i>${i === 7 ? '7+' : i}</div>`).join('')}</div>
      ${manaBaseHtml(a.manaBase)}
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
  const pm = modal(`<h3>${esc(d.name)} <button class="btn sm" data-close>Close</button></h3>${body}`);
  pm.el.querySelector('#pw-plan')?.addEventListener('click', async () => {
    pm.close();
    const { openBracketPlan } = await import('../bracketplan.js');
    openBracketPlan({ deck, save });
  });
}

// Flip through the deck like a real deck box. Commander first, then the rest by type.
// While the deck is still loading, cards show their names and fill in as pictures arrive.
let box = null;
function boxCards(d, cv) {
  const ready = !!d.priced && !pricing;
  const lines = [...cv.lines].sort((a, b) => (b.board === 'commander') - (a.board === 'commander') || ORDER.indexOf(groupOf(d, a)) - ORDER.indexOf(groupOf(d, b)));
  return lines.filter(l => !isBasic(l.name)).map(l => ({
    key: l.info?.key, name: l.qty > 1 ? `${l.qty}× ${l.name}` : l.name,
    owned: ready ? l.missing === 0 : undefined,
    image: l.info?.imageLarge || l.info?.image?.replace('/low.webp', '/high.webp') || '',
    sub: !ready ? 'Loading card details…' : `${l.missing === 0 ? 'Owned' : l.have ? `Own ${l.have} of ${l.qty}` : 'Missing'}${l.unit != null ? ` · <b class="mono">${money(l.unit)}</b>` : ''}`,
  }));
}
function openBox(d, cv, from) {
  const cards = boxCards(d, cv);
  if (!cards.length) return toast('No cards to flip through yet.');
  const ov = document.createElement('div');
  ov.className = 'box-open';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', d.name);
  ov.innerHTML = `<div class="bo-top"><h3>${esc(d.name)}</h3><button class="btn sm" data-done>Done</button></div><div class="bo-host"></div>`;
  const close = () => {
    if (!ov.isConnected) return;
    box = null;
    document.removeEventListener('keydown', onKey);
    const out = () => { ov.remove(); document.body.classList.remove('sheet-open'); from?.focus(); };
    if (reduced()) return out();
    ov.classList.add('closing');
    lidClose(from);
    ov.addEventListener('animationend', out, { once: true });
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  ov.querySelector('[data-done]').onclick = close;
  document.addEventListener('keydown', onKey);
  const show = () => {
    $('#modal-root').appendChild(ov);
    document.body.classList.add('sheet-open');
    box = deckBox(ov.querySelector('.bo-host'), cards, {
      label: d.name, brand: shortName(d.name), theme: boxTheme(d, cv),
      onOpen: c => { if (c.key) { close(); location.hash = '#/card/' + encodeURIComponent(c.key); } },
    });
    ov.querySelector('.dbox-stage')?.focus({ preventScroll: true });
  };
  if (reduced() || !from) return show();
  // Zoom the box toward the middle of the screen and lift its lid, then the cards come out.
  const r = from.getBoundingClientRect();
  const dx = innerWidth / 2 - (r.left + r.width / 2), dy = innerHeight * 0.42 - (r.top + r.height / 2);
  from.classList.add('opening');
  const a = from.animate([
    { transform: 'none' },
    { transform: `translate(${dx}px, ${dy}px) scale(1.18)`, offset: 0.55 },
    { transform: `translate(${dx}px, ${dy}px) scale(1.3)` },
  ], { duration: 620, easing: 'cubic-bezier(.3,.7,.2,1)' });
  from.querySelector('.sbox-lid').animate([
    { transform: 'none', opacity: 1 },
    { transform: 'none', opacity: 1, offset: 0.45 },
    { transform: 'translateY(-70%) rotateX(-75deg)', opacity: 0 },
  ], { duration: 620, easing: 'cubic-bezier(.4,0,.2,1)' });
  setTimeout(show, 480);
  a.onfinish = () => { from.classList.remove('opening'); };
}

// Closing: the lid drops back on as the box settles onto its shelf.
function lidClose(from) {
  if (!from || reduced()) return;
  from.animate([{ transform: 'scale(1.08)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3,1.4,.5,1)' });
  from.querySelector('.sbox-lid')?.animate([{ transform: 'translateY(-60%) rotateX(-70deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: 'cubic-bezier(.3,1.3,.5,1)' });
}

// Picture shown in the box window: the deck's own art, else its commander's.
function showcaseArt(d, cv) {
  if (d.image) return d.image;
  const c = cv.lines.find(l => l.board === 'commander' && l.info?.image) || cv.lines.find(l => l.info?.image);
  return c ? (c.info.imageLarge || c.info.image) : '';
}

// Deck names on the box: drop "(EDHREC average)" and the like.
function shortName(n) { return String(n || 'Deck').replace(/\s*\(.*?\)\s*$/, ''); }

// Each deck box takes its commander's colors (MTG color identity) or its main Pokémon type.
const COLORS = {
  W: ['#EFE6CF', '#C7B992'], U: ['#3F7CC0', '#1D4A80'], B: ['#4D4456', '#1F1B24'], R: ['#D2553A', '#8C2A1B'], G: ['#3F8C5A', '#1D5434'], C: ['#9E988E', '#5C5852'],
  Lightning: ['#EBC844', '#AE8814'], Psychic: ['#9563BD', '#57307C'], Fighting: ['#C06E35', '#783B15'], Metal: ['#A6AFB9', '#5C646E'], Dragon: ['#C2A44A', '#6C5818'], Fairy: ['#E596B9', '#A64E76'],
};
const POKE_TYPE = { Fire: 'R', Water: 'U', Grass: 'G', Darkness: 'B', Colorless: 'C' };
function boxColors(d, cv) {
  if (d.game === 'mtg') {
    const cmd = cv.lines.filter(l => l.board === 'commander' && l.info);
    if (!cmd.length) return null;
    const ci = new Set(cmd.flatMap(l => l.info.ci || []));
    const list = ['W', 'U', 'B', 'R', 'G'].filter(c => ci.has(c));
    return list.length ? list : ['C'];
  }
  const tally = {};
  for (const l of cv.lines) {
    const t = l.info?.pt || (/(Fire|Water|Grass|Lightning|Psychic|Fighting|Darkness|Metal|Fairy|Dragon) Energy/i.exec(l.name) || [])[1];
    if (t) tally[t] = (tally[t] || 0) + l.qty * (l.info?.pt ? 2 : 1);
  }
  const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => POKE_TYPE[t] || (COLORS[t] ? t : 'C'));
  return top.length ? top : null;
}
const shade = (hex, f) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('');
const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
function boxTheme(d, cv) {
  const list = boxColors(d, cv);
  if (!list) return '';
  const cs = list.map(k => COLORS[k] || COLORS.C);
  const bg = cs.length === 1
    ? `linear-gradient(180deg, ${cs[0][0]}, ${cs[0][1]})`
    : `linear-gradient(125deg, ${cs.map((c, i) => `${c[0]} ${Math.round(i / (cs.length - 1) * 100)}%`).join(', ')})`;
  const lid = `linear-gradient(180deg, ${shade(cs[0][1], 1.05)}, ${shade(cs[cs.length - 1][1], 0.78)})`;
  const light = cs.reduce((t, c) => t + lum(c[0]), 0) / cs.length > 0.62;
  return `--box-bg:${bg};--box-lid:${lid};--box-edge:${shade(cs[0][1], 0.45)};--box-ink:${light ? '#2A241A' : '#FFFFFF'};--box-ink2:${light ? 'rgba(42,36,26,.6)' : 'rgba(255,255,255,.7)'}`;
}
