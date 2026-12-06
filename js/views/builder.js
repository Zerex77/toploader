// Deck builder sheet: EDHREC suggestions, your collection, and card search (inside the commander's
// colors), each with "add to deck" and "add to maybeboard".
import { esc, money, modal, toast, debounce, searchIcon } from '../ui.js';
import { searchForDeck, edhrecSlug } from '../api/mtg.js';
import { searchPokemon } from '../api/pokemon.js';
import { norm, ownedIndex } from '../decklist.js';
import { workerEnabled, getCommanderRecs } from '../api/feeds.js';
import { state, save as saveState, cacheCard } from '../store.js';
import { addToDeck, infoFor, printFromItem, ownedCards, fillOwnedDetails } from '../deckops.js';

const MTG_TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Battle', 'Land'];
const POKE_TYPES = ['Pokémon', 'Trainer', 'Energy'];

// opts: { deck: () => current deck, save: deck => void }
export function openBuilder({ deck, save }) {
  const d0 = deck();
  const cmd = d0.cards.filter(c => c.board === 'commander');
  const canSuggest = d0.game === 'mtg' && cmd.length && workerEnabled();
  const identity = d0.game === 'mtg' && cmd.length ? [...new Set(cmd.flatMap(c => d0.priced?.[norm(c.name)]?.ci || []))] : null;
  let owned = ownedCards(d0.game);
  const remembered = state.settings.builderTab;
  const ok = t => (t === 'mine' && owned.length) || (t === 'recs' && canSuggest) || t === 'search';
  let tab = ok(remembered) ? remembered : owned.length ? 'mine' : canSuggest ? 'recs' : 'search';
  let results = [], recs = null, q = '', mq = '';
  let recsMine = !!state.settings.recsMine;
  const sf = { type: '', mv: '', own: false };
  const mf = { fits: !!identity, notIn: true, type: 'All' };
  let filled = false;

  const m = modal(`<h3>Add cards <button class="btn sm" data-close>Done</button></h3>
    <div class="seg" id="b-tab" style="margin-bottom:10px">${canSuggest ? '<button data-t="recs">Suggested</button>' : ''}<button data-t="mine">Your cards</button><button data-t="search">Search</button></div>
    <div id="b-search" hidden>
      <div class="search">${searchIcon}<input class="input" type="search" id="b-q" placeholder="${d0.game === 'mtg' ? (identity ? 'Search cards in your commander’s colors' : 'Search Magic cards') : 'Search Pokémon cards'}" enterkeyhint="search" autocomplete="off"></div>
      ${d0.game === 'mtg' ? `<div class="pills pr-chips b-mf" id="b-sf" style="margin-top:10px"></div>` : ''}
    </div>
    <div id="b-rf" class="pills pr-chips b-mf" hidden style="margin-bottom:8px"></div>
    <div id="b-mine" hidden>
      <div class="search">${searchIcon}<input class="input" type="search" id="b-mq" placeholder="Filter your cards" enterkeyhint="search" autocomplete="off"></div>
      <div class="pills pr-chips b-mf" id="b-mf" style="margin-top:10px"></div>
    </div>
    <div id="b-out" class="b-out"></div>`);
  m.el.classList.add('builder-sheet');
  const out = m.el.querySelector('#b-out');

  const inDeck = name => deck().cards.filter(c => norm(c.name) === norm(name)).reduce((t, c) => t + (c.board === 'maybe' ? 0 : c.qty), 0);
  const inMaybe = name => deck().cards.some(c => c.board === 'maybe' && norm(c.name) === norm(name));
  const ownIdx = ownedIndex(d0.game);
  const row = ({ name, img, sub, price, mine }) => {
    const n = inDeck(name);
    return `<div class="li b-row" data-name="${esc(name)}">
      ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">` : '<span class="thumb ph-thumb"></span>'}
      <div class="grow"><div class="t">${esc(name)}</div><div class="s">${sub || ''}${!mine && ownIdx.get(norm(name)) ? ' · <b class="own">Owned</b>' : ''}</div></div>
      <div class="b-acts">
        ${price != null ? `<span class="mono small">${money(price)}</span>` : ''}
        <button class="btn sm b-maybe${inMaybe(name) ? ' on' : ''}" data-act="maybe" aria-label="Add ${esc(name)} to maybeboard">Maybe</button>
        <button class="btn sm primary b-add" data-act="add" aria-label="Add ${esc(name)} to deck">${n ? `+ (${n})` : '+'}</button>
      </div></div>`;
  };

  async function drawRecs() {
    out.innerHTML = '<div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px;margin-top:8px"></div>';
    if (!recs) {
      const name = cmd[0].name;
      recs = await getCommanderRecs(edhrecSlug(name)).catch(() => []);
    }
    if (tab !== 'recs') return;
    const have = new Set(deck().cards.filter(c => c.board !== 'maybe').map(c => norm(c.name)));
    const all = recs.filter(r => !have.has(norm(r.name)));
    const mineN = all.filter(r => ownIdx.get(norm(r.name))).length;
    const rf = m.el.querySelector('#b-rf');
    rf.hidden = !all.length;
    rf.innerHTML = `<button type="button" data-rf="0" class="${recsMine ? '' : 'on'}">All suggestions<small>${all.length}</small></button><button type="button" data-rf="1" class="${recsMine ? 'on' : ''}" ${mineN ? '' : 'disabled'}>In your collection<small>${mineN}</small></button>`;
    const list = recsMine ? all.filter(r => ownIdx.get(norm(r.name))) : all;
    if (!list.length) { out.innerHTML = `<p class="small muted">${recsMine ? 'None of the suggestions are in your collection.' : 'No suggestions for this commander right now.'}</p>`; return; }
    const groups = new Map();
    for (const r of list) { if (!groups.has(r.cat)) groups.set(r.cat, []); groups.get(r.cat).push(r); }
    out.innerHTML = [...groups].map(([cat, rs]) => `<h4 class="b-cat">${esc(cat)}</h4><div class="list">${rs.slice(0, 12).map(r => row({
      name: r.name,
      img: `https://api.scryfall.com/cards/named?format=image&version=small&exact=${encodeURIComponent(r.name)}`,
      sub: `In ${Math.round(r.pct * 100)}% of decks${r.syn > 0.15 ? ` · <b class="syn">+${Math.round(r.syn * 100)}% synergy</b>` : ''}`,
    })).join('')}</div>`).join('');
  }

  const SF_TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land'];
  const SF_MV = [['0-1', 'mv<=1'], ['2', 'mv=2'], ['3', 'mv=3'], ['4', 'mv=4'], ['5', 'mv=5'], ['6+', 'mv>=6']];
  function drawSf() {
    const box = m.el.querySelector('#b-sf'); if (!box) return;
    box.innerHTML = `<button type="button" data-own="1" class="${sf.own ? 'on' : ''}" aria-pressed="${sf.own}">I own it</button>`
      + SF_TYPES.map(t => `<button type="button" data-st="${t}" class="${sf.type === t ? 'on' : ''}">${t}</button>`).join('')
      + '<span class="b-sep" aria-hidden="true"></span>'
      + SF_MV.map(([l, v]) => `<button type="button" data-mv="${v}" class="${sf.mv === v ? 'on' : ''}" aria-label="Mana value ${l}">${l}</button>`).join('');
  }
  m.el.querySelector('#b-sf')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.own) sf.own = !sf.own;
    else if (b.dataset.st) sf.type = sf.type === b.dataset.st ? '' : b.dataset.st;
    else if (b.dataset.mv) sf.mv = sf.mv === b.dataset.mv ? '' : b.dataset.mv;
    drawSf(); runSearch();
  });
  const runSearch = debounce(async () => {
    const extra = d0.game === 'mtg' ? [sf.type && `t:${sf.type.toLowerCase()}`, sf.mv].filter(Boolean).join(' ') : '';
    const text = [q.trim(), extra].filter(Boolean).join(' ');
    if (text.length < 2) { out.innerHTML = `<p class="small muted">${d0.game === 'mtg' ? 'Type a card name or tap a type or mana value. Scryfall search works too, like “t:goblin o:haste”.' : 'Type a card name.'}</p>`; return; }
    out.innerHTML = '<div class="skeleton" style="height:64px"></div>';
    const mine = text;
    try {
      results = d0.game === 'mtg' ? await searchForDeck(text, { identity }) : await searchPokemon(q, { limit: 30 });
    } catch { results = []; }
    const now = [q.trim(), d0.game === 'mtg' ? [sf.type && `t:${sf.type.toLowerCase()}`, sf.mv].filter(Boolean).join(' ') : ''].filter(Boolean).join(' ');
    if (mine !== now || tab !== 'search') return;
    if (sf.own) results = results.filter(c => ownIdx.get(norm(c.name)));
    if (!results.length) { out.innerHTML = `<p class="small muted">No cards match${q.trim() ? ` “${esc(q)}”` : ''}${sf.own ? ' in your collection' : ''}${identity ? ' in your commander’s colors' : ''}.</p>`; return; }
    out.innerHTML = `<div class="list">${results.map(c => {
      const p = Math.min(...(c.variants || []).map(v => v.market).filter(v => v != null));
      return row({ name: c.name, img: c.image, sub: esc(c.game === 'mtg' ? (c.type || '').split(' — ')[0] : [c.set, c.number && '#' + c.number].filter(Boolean).join(' · ')), price: isFinite(p) ? p : null });
    }).join('')}</div>`;
  }, 300);

  // Your collection: one row per card name, filtered to what can go in this deck.
  const typeOf = e => {
    const t = e.card?.type || e.card?.supertype || '';
    if (d0.game === 'mtg') return MTG_TYPES.find(x => t.includes(x)) || null;
    const cat = String(e.card?.category || t);
    return /^pok/i.test(cat) ? 'Pokémon' : /^trainer/i.test(cat) ? 'Trainer' : /^energy/i.test(cat) ? 'Energy' : null;
  };
  const fits = e => {
    if (!identity) return true;
    const ci = e.card?.colors;
    return Array.isArray(ci) ? ci.every(c => identity.includes(c)) : true;
  };
  const isCommander = e => cmd.some(c => norm(c.name) === norm(e.name));
  function mineList() {
    const words = mq.trim().toLowerCase();
    return owned.filter(e => !isCommander(e)
      && (!words || e.name.toLowerCase().includes(words) || (e.card?.type || '').toLowerCase().includes(words))
      && (!mf.fits || fits(e))
      && (!mf.notIn || !inDeck(e.name))
      && (mf.type === 'All' || typeOf(e) === mf.type));
  }
  function drawMine() {
    if (!owned.length) { out.innerHTML = `<p class="small muted">No ${d0.game === 'mtg' ? 'Magic' : 'Pokémon'} cards in your collection yet. Add some from the Collection tab or scan them, then they show up here.</p>`; m.el.querySelector('#b-mf').innerHTML = ''; return; }
    // Filter chips, with counts that ignore the type filter.
    const base = owned.filter(e => !isCommander(e) && (!mf.fits || fits(e)) && (!mf.notIn || !inDeck(e.name)));
    const types = (d0.game === 'mtg' ? MTG_TYPES : POKE_TYPES).map(t => [t, base.filter(e => typeOf(e) === t).length]).filter(([, n]) => n);
    m.el.querySelector('#b-mf').innerHTML = [
      identity ? `<button type="button" data-mf="fits" class="${mf.fits ? 'on' : ''}" aria-pressed="${mf.fits}">Fits colors</button>` : '',
      `<button type="button" data-mf="notIn" class="${mf.notIn ? 'on' : ''}" aria-pressed="${mf.notIn}">Not in deck</button>`,
      `<button type="button" data-mt="All" class="${mf.type === 'All' ? 'on' : ''}">All<small>${base.length}</small></button>`,
      ...types.map(([t, n]) => `<button type="button" data-mt="${t}" class="${mf.type === t ? 'on' : ''}">${t}<small>${n}</small></button>`),
    ].join('');
    const list = mineList().sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
    if (!list.length) {
      out.innerHTML = `<p class="small muted">${mq ? `None of your cards match “${esc(mq)}”` : 'Nothing left to add with these filters'}${mf.fits ? ' in your commander’s colors' : ''}.</p>`;
      return;
    }
    const shown = list.slice(0, 150);
    out.innerHTML = `<p class="small muted" style="margin:0 2px 6px">${list.length} card${list.length === 1 ? '' : 's'} you own${mf.notIn ? ' that aren’t in this deck' : ''}. Adding uses your copy’s printing.</p>
      <div class="list">${shown.map(e => row({
        name: e.name, mine: true,
        img: e.best.image || e.card?.image,
        sub: `<b class="own">You own ${e.qty}</b>${typeOf(e) ? ' · ' + esc(typeOf(e)) : ''}${e.items.length > 1 ? ` · ${e.items.length} printings` : ''}`,
        price: e.value || null,
      })).join('')}</div>${list.length > shown.length ? `<p class="small muted">Showing the ${shown.length} most valuable. Type a name to find the rest.</p>` : ''}`;
    // Older collections may be missing card types and colors: look them up once, then redraw.
    if (!filled && d0.game === 'mtg') {
      filled = true;
      fillOwnedDetails(owned, cacheCard).then(changed => { if (changed) { owned = ownedCards(d0.game); if (tab === 'mine') drawMine(); } });
    }
  }
  m.el.querySelector('#b-rf').addEventListener('click', e => {
    const b = e.target.closest('[data-rf]'); if (!b || b.disabled) return;
    recsMine = b.dataset.rf === '1'; state.settings.recsMine = recsMine; saveState(); drawRecs();
  });
  m.el.querySelector('#b-mf').addEventListener('click', e => {
    const f = e.target.closest('[data-mf]'), t = e.target.closest('[data-mt]');
    if (f) mf[f.dataset.mf] = !mf[f.dataset.mf];
    else if (t) mf.type = t.dataset.mt;
    else return;
    drawMine();
  });
  m.el.querySelector('#b-mq').addEventListener('input', debounce(e => { mq = e.target.value; drawMine(); }, 120));

  function show(t) {
    tab = t;
    m.el.querySelectorAll('#b-tab button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    m.el.querySelector('#b-search').hidden = t !== 'search';
    m.el.querySelector('#b-mine').hidden = t !== 'mine';
    m.el.querySelector('#b-rf').hidden = t !== 'recs';
    if (t === 'search') drawSf();
    if (state.settings.builderTab !== t) { state.settings.builderTab = t; saveState(); }
    if (t === 'recs') drawRecs();
    else if (t === 'mine') drawMine();
    else { runSearch(); setTimeout(() => m.el.querySelector('#b-q')?.focus(), 50); }
  }
  m.el.querySelector('#b-tab')?.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) show(b.dataset.t); });
  m.el.querySelector('#b-q').addEventListener('input', e => { q = e.target.value; runSearch(); });

  out.addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const rowEl = btn.closest('.b-row');
    const name = rowEl.dataset.name;
    const board = btn.dataset.act === 'maybe' ? 'maybe' : 'main';
    const cur = deck();
    if (board === 'maybe') {
      const i = cur.cards.findIndex(c => c.board === 'maybe' && norm(c.name) === norm(name));
      if (i >= 0) { const cards = cur.cards.filter((_, j) => j !== i); save({ ...cur, cards }); btn.classList.remove('on'); toast(`Took ${name} off the maybeboard`); return; }
    }
    // Card details for prices, types and power: from your collection or the search result when we have it.
    let info = null, print = null;
    const mine = tab === 'mine' ? owned.find(o => norm(o.name) === norm(name)) : null;
    if (mine) {
      info = infoFor(cur.game, mine.card);
      if (cur.game === 'mtg') print = printFromItem(mine.best);
    } else {
      info = infoFor(cur.game, results.find(r => r.name === name));
    }
    const r = await addToDeck(cur, name, { board, info, print });
    if (r.error) return toast(r.error);
    save({ ...deck(), cards: r.deck.cards, priced: r.deck.priced });
    navigator.vibrate?.(10);
    if (board === 'maybe') { btn.classList.add('on'); toast(`Added ${name} to the maybeboard`); }
    else {
      const n = inDeck(name);
      btn.textContent = `+ (${n})`;
      rowEl.querySelector('.b-maybe')?.classList.remove('on');
      toast(`Added ${name} to the deck`);
      btn.animate?.([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(.3,1.6,.5,1)' });
      // In "Not in deck" mode, the card leaves the list.
      if (tab === 'mine' && mf.notIn) {
        const a = rowEl.animate?.([{ opacity: 1 }, { opacity: 0, transform: 'translateX(24px)' }], { duration: 220, easing: 'ease-in' });
        if (a) a.onfinish = () => drawMine(); else drawMine();
      }
    }
  });

  show(tab);
  return m;
}
