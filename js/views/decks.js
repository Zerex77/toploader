// Decks hub: my decks, new/import, popular Commander decks, Pokémon meta decks.
import { gameOn, activeGame } from '../config.js';
import { analyzeMtg, deckHash } from '../power.js';
import { esc, money, modal, toast, errorState, searchIcon, debounce } from '../ui.js';
import { searchCommanders, edhrecSlug } from '../api/mtg.js';
import { decks, putRecord, deleteRecord, restoreRecord, cacheCard, getRecord, state, save as saveState, showPrices } from '../store.js';
import { ownedCards, fillOwnedDetails, infoFor, printFromItem, queueBuilder } from '../deckops.js';
import { norm } from '../decklist.js';
import { swipeRow, swipeToDelete } from '../swipe.js';
import { getPreview, setPreview } from '../preview.js';
import { parseDecklist, coverage } from '../decklist.js';
import { workerEnabled, getHotCommanders, getAverageDeck, importDeckUrl, getPokemonMeta } from '../api/feeds.js';
import { communityReady, listCommunity, getCommunityDeck } from '../community.js';
import { socialReady } from '../social.js';

let root, period = 'week', csort = 'new';

export function render(el) {
  root = el;
  root.innerHTML = `
    <header class="pg-head"><div><div class="pg-k" id="d-kick">${gameOn('pokemon') ? 'Pokémon' : 'Magic'}</div><h1>Decks</h1></div>
      <div class="pg-acts"><button class="pg-ic primary" id="d-new" aria-label="New deck"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button></div></header>
    <div class="search">${searchIcon}<input class="input" type="search" id="d-q" placeholder="${gameOn('pokemon') ? 'Find a deck: search the Pokémon meta' : 'Find a deck: search any commander'}" aria-label="Find a deck to add" enterkeyhint="search" autocomplete="off"></div>
    <div id="d-results" aria-live="polite"></div>
    <div id="d-mine"></div>
    <h2 class="hb-h">Community <span class="seg sm" id="d-csort"><button data-s="new" class="${csort === 'new' ? 'on' : ''}">New</button><button data-s="top" class="${csort === 'top' ? 'on' : ''}">Top</button></span></h2>
    <div id="d-comm"></div>
    ${gameOn('mtg') ? `<h2 class="hb-h">Popular commanders <span class="seg sm" id="d-period"><button data-p="week" class="on">Week</button><button data-p="month">Month</button><button data-p="year">Year</button></span></h2>
    <div id="d-hot"></div>` : ''}
    ${gameOn('pokemon') ? '<h2 class="hb-h">Meta decks</h2><div id="d-pmeta"></div>' : ''}`;
  root.querySelector('#d-new').onclick = openNewDeck;
  root.querySelector('#d-period')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    period = b.dataset.p;
    root.querySelectorAll('#d-period button').forEach(x => x.classList.toggle('on', x === b));
    drawHot();
  });
  root.querySelector('#d-q').addEventListener('input', debounce(e => findDecks(e.target.value), 300));
  root.querySelector('#d-csort').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    csort = b.dataset.s;
    root.querySelectorAll('#d-csort button').forEach(x => x.classList.toggle('on', x === b));
    drawCommunity();
  });
  drawMine(); drawCommunity(); if (gameOn('mtg')) drawHot(); if (gameOn('pokemon')) drawPokeMeta();
}

const commRow = d => `<button class="li comm-row" data-comm="${esc(d.id)}">
    ${d.image ? `<img class="thumb" src="${esc(d.image)}" alt="" loading="lazy">` : '<span class="thumb ph"></span>'}
    <div class="grow"><div class="t">${esc(d.name)}</div>
      <div class="s">by @${esc(d.handle)}${d.commander && !d.name.includes(d.commander) ? ` · ${esc(d.commander)}` : ''}</div></div>
    <div class="v comm-stats"><span class="${d.liked ? 'liked' : ''}">♥ ${d.likes}</span><span>💬 ${d.comments}</span></div></button>`;

// Decks other players have published.
async function drawCommunity() {
  const box = root.querySelector('#d-comm');
  if (!box) return;
  if (!(await socialReady())) { box.innerHTML = '<div class="notice">Sign in to browse decks other players have shared, and to share yours.</div>'; return; }
  if (!(await communityReady())) { box.innerHTML = '<div class="notice">Pick a handle in <a href="#/friends">Friends</a> to browse and share community decks.</div>'; return; }
  box.innerHTML = '<div class="skeleton" style="height:64px"></div>';
  try {
    const list = await listCommunity(activeGame(), csort);
    if (!box.isConnected) return;
    box.innerHTML = list.length ? `<div class="list">${list.map(commRow).join('')}</div>`
      : '<div class="empty"><b>No shared decks yet</b>Open one of your decks, tap ⋯ and choose <i>Publish to Community</i> to be the first.</div>';
    box.onclick = e => { const b = e.target.closest('[data-comm]'); if (b) openCommunityDeck(b.dataset.comm); };
  } catch (e) {
    box.innerHTML = errorState('community decks', 'cm-retry');
    box.querySelector('#cm-retry').onclick = () => drawCommunity();
  }
}

// Open a shared deck as a preview (your own published deck opens as your deck).
export async function openCommunityDeck(cid) {
  const own = decks().find(d => d.publicId === cid);
  if (own) { location.hash = '#/deck/' + encodeURIComponent(own.id); return; }
  try {
    const d = await getCommunityDeck(cid);
    if (!d) return toast('That deck is no longer shared.');
    const pid = 'preview-community-' + cid;
    setPreview(pid, { name: d.name, game: d.game, format: d.format, commander: d.commander, image: d.image, cards: d.cards, primer: d.primer,
      source: { type: 'community', id: d.id, handle: d.handle, who: d.who } });
    location.hash = '#/deck/' + encodeURIComponent(pid);
  } catch (e) { toast(e.message || "Couldn't open that deck."); }
}

// Search for decks to add: Commanders (opens their average deck as a preview) and Pokémon meta decks.
let findSeq = 0;
async function findDecks(text) {
  const out = root.querySelector('#d-results');
  const q = text.trim();
  const seq = ++findSeq;
  if (q.length < 2) { out.innerHTML = ''; return; }
  out.innerHTML = '<div class="skeleton" style="height:64px;margin-top:10px"></div>';
  const [cmd, meta, comm] = await Promise.all([
    gameOn('mtg') ? searchCommanders(q).catch(() => null) : [],
    workerEnabled() && gameOn('pokemon') ? getPokemonMeta().catch(() => []) : [],
    communityReady().then(ok => (ok ? listCommunity(activeGame(), 'top', q) : [])).catch(() => []),
  ]);
  if (seq !== findSeq || !root.isConnected) return;
  const words = q.toLowerCase().split(/\s+/);
  const poke = (meta || []).filter(d => words.every(w => d.name.toLowerCase().includes(w))).slice(0, 6);
  const shared = (comm || []).slice(0, 5);
  if (cmd === null && !poke.length && !shared.length) { out.innerHTML = '<p class="small muted" style="margin:10px 2px">Search isn\'t reachable right now. Try again in a moment.</p>'; return; }
  if (!(cmd || []).length && !poke.length && !shared.length) { out.innerHTML = `<p class="small muted" style="margin:10px 2px">No ${gameOn('pokemon') ? 'commanders or Pokémon decks' : 'commanders'} match “${esc(q)}”.</p>`; return; }
  const pip = c => `<span class="pip pip-${c.toLowerCase()}" aria-hidden="true"></span>`;
  out.innerHTML = `${shared.length ? `<div class="eyebrow" style="margin:12px 2px 6px">Community decks</div><div class="list find">${shared.map(commRow).join('')}</div>` : ''}<div class="list find">${(cmd || []).map(c => `<button class="li" data-cmd="${esc(c.name)}" data-img="${esc(c.image)}">
      ${c.art ? `<img class="art-thumb" src="${esc(c.art)}" alt="" loading="lazy">` : ''}
      <div class="grow"><div class="t">${esc(c.name)}</div><div class="s">${c.colors.length ? c.colors.map(pip).join('') : '<span class="pip pip-c" aria-hidden="true"></span>'} Commander</div></div>
      <div class="v small">Average deck ›</div></button>`).join('')}
    ${poke.map(d => `<a class="li" target="_blank" rel="noopener" href="${esc(d.url)}">
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">Pokémon · ${esc(d.share || 'meta deck')}</div></div><div class="v small">Lists ↗</div></a>`).join('')}</div>`;
  out.onclick = e => {
    const cm = e.target.closest('[data-comm]'); if (cm) return openCommunityDeck(cm.dataset.comm);
    const b = e.target.closest('[data-cmd]'); if (!b) return;
    if (!workerEnabled()) return toast('Popular decks need the feeds server.');
    openAverageDeck(edhrecSlug(b.dataset.cmd), b.dataset.cmd, b.dataset.img);
  };
}

export function refresh() { if (root?.isConnected) drawMine(); }

let folderFilter = '';
const DECK_SORTS = [['recent', 'Recently edited'], ['name', 'Name'], ['complete', 'Most complete'], ['value', 'Value']];
// A deck's picture: its own, else its commander's, else its first card's.
function deckArt(d) {
  if (d.image) return d.image;
  const c = d.cards.find(x => x.board === 'commander') || d.cards.find(x => x.board !== 'maybe');
  if (!c) return null;
  return c.print?.image || d.priced?.[norm(c.name)]?.image || (d.game === 'mtg' ? `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(c.name.split(' // ')[0])}` : null);
}
function drawMine() {
  const all = decks().filter(d => gameOn(d.game) || !['mtg', 'pokemon'].includes(d.game));
  const box = root.querySelector('#d-mine');
  if (!all.length) {
    box.innerHTML = '<div class="empty"><b>No decks yet</b>Tap + to build one from cards you own, paste a list, import a Moxfield or Archidekt link, or start from a popular deck below.</div>';
    return;
  }
  const sortBy = state.settings.deckListSort || 'recent';
  const folders = [...new Set(all.map(d => d.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (folderFilter && folderFilter !== '-' && !folders.includes(folderFilter)) folderFilter = '';
  const covs = new Map(all.map(d => [d.id, coverage(d)]));
  const time = d => d.updatedAt || d.createdAt || '';
  const list = all.filter(d => !folderFilter || (folderFilter === '-' ? !d.folder : d.folder === folderFilter)).sort((a, b) =>
    (!!b.pinned - !!a.pinned)
    || (sortBy === 'name' ? (a.name || '').localeCompare(b.name || '')
      : sortBy === 'complete' ? covs.get(b.id).pct - covs.get(a.id).pct
      : sortBy === 'value' ? covs.get(b.id).fullCost - covs.get(a.id).fullCost
      : time(b).localeCompare(time(a))));
  const tools = all.length > 2 || folders.length ? `<div class="row deck-list-tools">
      <span class="spacer"></span>
      <label class="mini-select"><span class="sr-only">Sort decks</span><select id="d-sort">${DECK_SORTS.map(([k, l]) => `<option value="${k}" ${sortBy === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    ${folders.length ? `<div class="pills pr-chips deck-folders" id="d-folders">${[['', 'All'], ...folders.map(f => [f, f]), ['-', 'No folder']].map(([k, l]) => `<button type="button" data-f="${esc(k)}" class="${folderFilter === k ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>` : ''}` : '';
  const k = root.querySelector('#d-kick');
  if (k) k.textContent = `${all.length} deck${all.length === 1 ? '' : 's'}`;
  box.innerHTML = `${tools}<div class="dk-grid">${list.map(d => {
    const cv = covs.get(d.id);
    const n = d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side').reduce((t, c) => t + c.qty, 0);
    const cmd = d.game === 'mtg' && (d.format === 'commander' || d.cards.some(c => c.board === 'commander'));
    const status = cmd && n < 100 ? `${n}/100 cards` : cv.have === cv.total ? 'All owned' : `${cv.total - cv.have} to get`;
    const img = deckArt(d);
    return `<a class="dk-card" href="#/deck/${encodeURIComponent(d.id)}">
      <span class="dk-art">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}${d.pinned ? '<span class="dk-pin" aria-label="Pinned">📌</span>' : ''}
        ${d.game === 'mtg' && d.priced && d.sb?.hash === deckHash(d) ? `<span class="dk-br">B${analyzeMtg(d, d.sb).bracket}</span>` : ''}</span>
      <span class="dk-meta"><b>${esc(d.name)}</b>
        <small>${d.folder && !folderFilter ? `${esc(d.folder)} · ` : ''}${esc(status)}${d.priced && showPrices() && cv.missingCost > 0 ? ` · ${money(cv.missingCost)}` : ''}</small>
        <span class="dk-bar"><i style="width:${Math.round((cmd && n < 100 ? n / 100 : cv.pct) * 100)}%"></i></span></span></a>`;
  }).join('')}</div>`;
  box.querySelector('#d-sort')?.addEventListener('change', e => { state.settings.deckListSort = e.target.value; saveState(); drawMine(); });
  box.querySelector('#d-folders')?.addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { folderFilter = b.dataset.f; drawMine(); } });
}

// Pick or make a folder for a deck. done('') removes it from its folder.
export function pickFolder(d, done) {
  const folders = [...new Set(decks().map(x => x.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const m = modal(`<h3>Folder for ${esc(d.name)} <button class="btn sm" data-close>Cancel</button></h3>
    ${folders.length ? `<div class="list">${folders.map(f => `<button class="li" data-f="${esc(f)}" style="width:100%;text-align:left;background:none;border-left:0;border-right:0;border-top:0;color:inherit;font:inherit"><div class="grow"><div class="t">${esc(f)}</div></div>${d.folder === f ? '<span class="v">✓</span>' : ''}</button>`).join('')}</div>` : ''}
    <form id="pf-new" class="row" style="margin-top:12px;gap:8px"><input class="input" id="pf-name" maxlength="32" placeholder="New folder, e.g. Built, Ideas, Lent out" autocomplete="off"><button class="btn primary">Add</button></form>
    ${d.folder ? '<button class="btn block" data-f="" style="margin-top:10px">Take it out of its folder</button>' : ''}`);
  m.el.addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; m.close(); done(b.dataset.f); });
  m.el.querySelector('#pf-new').addEventListener('submit', e => { e.preventDefault(); const v = m.el.querySelector('#pf-name').value.trim(); if (!v) return; m.close(); done(v); });
}

// Swipe-deleted decks can come back with Undo.
export function removeDeck(id) {
  const name = decks().find(d => d.id === id)?.name || 'deck';
  deleteRecord(id);
  toast(`Deleted ${name}`, { action: { label: 'Undo', run: () => restoreRecord(id) } });
}

function needWorker(box) {
  box.innerHTML = `<div class="notice">Popular decks and imports from links need the free feeds server. See the README to set it up. Pasting a decklist works now.</div>`;
}

// Open the EDHREC average deck for a Commander as a preview. It only joins your decks
// if you tap "Save to my decks"; one you already saved opens as your copy.
export async function openAverageDeck(slug, name, img) {
  const url = `https://edhrec.com/average-decks/${slug}`;
  const have = decks().find(d => d.source?.url === url);
  if (have) { location.hash = '#/deck/' + encodeURIComponent(have.id); return; }
  const pid = 'preview-' + slug;
  if (!getPreview(pid)) {
    toast('Loading average deck…');
    try {
      const d = await getAverageDeck(slug);
      setPreview(pid, {
        name: `${name} (EDHREC average)`, game: 'mtg', format: 'commander', commander: name,
        image: img, cards: d.cards, source: { type: 'edhrec', url },
      });
    } catch (err) { return toast("Couldn't load that deck. Try again in a moment."); }
  }
  location.hash = '#/deck/' + encodeURIComponent(pid);
}

async function drawHot() {
  const box = root.querySelector('#d-hot');
  if (!workerEnabled()) return needWorker(box);
  box.innerHTML = '<div class="skeleton"></div><div class="skeleton" style="margin-top:8px"></div>';
  try {
    const list = await getHotCommanders(period);
    box.innerHTML = `<div class="grid">${list.slice(0, 24).map((c, i) => `<button class="tile" data-slug="${esc(c.slug)}" data-name="${esc(c.name)}" data-img="${esc(c.image || '')}">
      <div class="img">${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : ''}</div>
      <span class="badge">#${i + 1}</span>
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="set">${c.decks ? c.decks.toLocaleString() + ' decks' : ''}</div></div></button>`).join('')}</div>`;
    box.onclick = e => {
      const t = e.target.closest('[data-slug]'); if (!t) return;
      openAverageDeck(t.dataset.slug, t.dataset.name, t.dataset.img);
    };
  } catch (e) {
    box.innerHTML = errorState('popular decks', 'pd-retry');
    box.querySelector('#pd-retry').onclick = () => drawHot();
  }
}

async function drawPokeMeta() {
  const box = root.querySelector('#d-pmeta');
  if (!workerEnabled()) { box.innerHTML = '<p class="small muted">Available once the feeds server is set up.</p>'; return; }
  try {
    const list = await getPokemonMeta();
    if (!list.length) throw new Error('No data');
    box.innerHTML = `<div class="list">${list.slice(0, 12).map(d => `<a class="li" target="_blank" rel="noopener" href="${esc(d.url)}">
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">${esc(d.share || '')}${d.count ? ` · ${d.count} players` : ''}</div></div><div class="v small">Lists ↗</div></a>`).join('')}</div>`;
  } catch {
    box.innerHTML = errorState('the Pokémon meta', 'pm-retry');
    box.querySelector('#pm-retry').onclick = () => drawPokeMeta();
  }
}

export function openNewDeck() {
  const m = modal(`<h3>New deck <button class="btn sm" data-close>Cancel</button></h3>
    <div class="seg" id="n-game" style="margin-bottom:8px"><button data-g="mtg" class="${gameOn('mtg') ? 'on' : ''}">MTG</button><button data-g="pokemon" class="${gameOn('pokemon') ? 'on' : ''}">Pokémon</button></div>
    <label class="field"><span>Deck name</span><input class="input" id="n-name" placeholder="e.g. Krenko Goblins"></label>
    <button class="btn block primary" id="n-coll">Build from your collection</button>
    <p class="small muted n-or">Pick cards you own${gameOn('mtg') ? ', starting with your commander' : ''}. Or bring in a deck from somewhere else:</p>
    <label class="field"><span>Moxfield or Archidekt link</span><input class="input" id="n-url" placeholder="https://www.moxfield.com/decks/…"></label>
    <label class="field"><span>Or paste a list</span><textarea class="input" id="n-list" placeholder="1 Krenko, Mob Boss\n1 Sol Ring\n...${gameOn('pokemon') ? '\n\nPokémon Live exports work too:\n4 Charizard ex OBF 125' : ''}"></textarea></label>
    <button class="btn block" id="n-go">Create deck</button>`);
  let game = activeGame();
  m.el.querySelector('#n-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g;
    m.el.querySelectorAll('#n-game button').forEach(x => x.classList.toggle('on', x === b));
  };
  m.el.querySelector('#n-coll').onclick = () => {
    const name = m.el.querySelector('#n-name').value.trim();
    m.close();
    if (game === 'mtg') pickCommander(name);
    else startDeck({ name: name || 'New deck', game: 'pokemon' });
  };
  m.el.querySelector('#n-go').onclick = async e => {
    const btn = e.currentTarget;
    const url = m.el.querySelector('#n-url').value.trim();
    const text = m.el.querySelector('#n-list').value;
    let name = m.el.querySelector('#n-name').value.trim();
    let cards = [], source = null, commander = '';
    btn.disabled = true; btn.textContent = 'Working…';
    try {
      if (url) {
        const d = await importDeckUrl(url);
        cards = d.cards; name = name || d.name; commander = d.commander || ''; source = { type: 'url', url };
        game = d.game || game;
      } else if (!text.trim()) {
        // Nothing to import: start an empty deck and add cards from your collection.
        m.close();
        if (game === 'mtg') pickCommander(name); else startDeck({ name: name || 'New deck', game });
        return;
      } else {
        cards = parseDecklist(text, game);
      }
      if (!cards.length) throw new Error('No cards found. Check the list format.');
      commander = commander || cards.find(c => c.board === 'commander')?.name || '';
      const rec = putRecord('deck', { name: name || commander || 'Untitled deck', game, format: game === 'mtg' ? 'commander' : 'standard', commander, cards, source, createdAt: new Date().toISOString() });
      m.close();
      location.hash = '#/deck/' + encodeURIComponent(rec.id);
    } catch (err) {
      toast(err.message);
      btn.disabled = false; btn.textContent = 'Create deck';
    }
  };
}

// A new deck from your collection, opened with the Add cards sheet on "Your cards".
export function startDeck({ name, game, commander = null, first = null }) {
  const cards = [], priced = {};
  if (first) {
    cards.push({ qty: 1, name: first.name, board: 'main', ...(first.print ? { print: first.print } : {}) });
    if (first.info) priced[norm(first.name)] = first.info;
  }
  if (commander) {
    cards.push({ qty: 1, name: commander.name, board: 'commander', ...(commander.print ? { print: commander.print } : {}) });
    if (commander.info) priced[norm(commander.name)] = commander.info;
  }
  const rec = putRecord('deck', {
    name: name || commander?.name || 'New deck', game, format: game === 'mtg' ? 'commander' : 'standard',
    commander: commander?.name || '', cards, ...(Object.keys(priced).length ? { priced } : {}), source: { type: 'collection' }, createdAt: new Date().toISOString(),
  });
  queueBuilder(rec.id);
  location.hash = '#/deck/' + encodeURIComponent(rec.id);
}

// Choose a commander from the legendary creatures you own (or start without one).
function pickCommander(name) {
  let list = ownedCards('mtg'), q = '';
  const m = modal(`<h3>Pick your commander <button class="btn sm" data-close>Cancel</button></h3>
    <p class="small muted" style="margin-top:0">Legendary creatures in your collection. The deck builder then shows your cards that fit its colors.</p>
    <div class="search">${searchIcon}<input class="input" type="search" id="pc-q" placeholder="Filter" autocomplete="off"></div>
    <div id="pc-out" style="margin-top:10px"></div>
    <button class="btn block" id="pc-none" style="margin-top:12px">Start without a commander</button>`);
  const out = m.el.querySelector('#pc-out');
  const isCmd = e => e.card?.isCommander ?? /Legendary.*Creature|can be your commander/i.test((e.card?.type || '') + ' ' + (e.card?.oracle || ''));
  const draw = () => {
    const words = q.trim().toLowerCase();
    const cmds = list.filter(e => isCmd(e) && (!words || e.name.toLowerCase().includes(words))).sort((a, b) => a.name.localeCompare(b.name));
    out.innerHTML = cmds.length ? `<div class="list">${cmds.map(e => `<button class="li pc-row" data-n="${esc(e.name)}" style="width:100%;text-align:left;background:none;border-left:0;border-right:0;border-top:0;color:inherit;font:inherit">
        ${e.best.image || e.card?.image ? `<img class="thumb" src="${esc(e.best.image || e.card?.image)}" alt="" loading="lazy" style="width:40px;height:56px;object-fit:cover;border-radius:4px">` : ''}
        <div class="grow"><div class="t">${esc(e.name)}</div><div class="s">${esc((e.card?.type || '').split(' — ')[1] || e.card?.type || '')}</div></div><div class="v">›</div></button>`).join('')}</div>`
      : `<p class="small muted">${words ? 'No legendary creatures match.' : 'No legendary creatures in your collection yet. You can start without a commander and add one later from search.'}</p>`;
  };
  out.addEventListener('click', e => {
    const r = e.target.closest('.pc-row'); if (!r) return;
    const own = list.find(x => x.name === r.dataset.n); if (!own) return;
    m.close();
    startDeck({ name, game: 'mtg', commander: { name: own.name, info: infoFor('mtg', own.card), print: printFromItem(own.best) } });
  });
  m.el.querySelector('#pc-q').addEventListener('input', debounce(e => { q = e.target.value; draw(); }, 120));
  m.el.querySelector('#pc-none').onclick = () => { m.close(); startDeck({ name, game: 'mtg' }); };
  out.innerHTML = '<div class="skeleton" style="height:64px"></div>';
  // Older collections may be missing card types: look them up first.
  fillOwnedDetails(list, cacheCard).then(() => { list = ownedCards('mtg'); draw(); });
}
