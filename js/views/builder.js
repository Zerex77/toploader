// Deck builder sheet: search cards (inside the commander's colors) and EDHREC suggestions,
// each with "add to deck" and "add to maybeboard".
import { esc, money, modal, toast, debounce, searchIcon } from '../ui.js';
import { searchForDeck, mtgCollection, edhrecSlug } from '../api/mtg.js';
import { searchPokemon } from '../api/pokemon.js';
import { mtgInfo, norm, ownedIndex } from '../decklist.js';
import { workerEnabled, getCommanderRecs } from '../api/feeds.js';

// opts: { deck: () => current deck, save: deck => void }
export function openBuilder({ deck, save }) {
  const d0 = deck();
  const cmd = d0.cards.filter(c => c.board === 'commander');
  const canSuggest = d0.game === 'mtg' && cmd.length && workerEnabled();
  const identity = d0.game === 'mtg' && cmd.length ? [...new Set(cmd.flatMap(c => d0.priced?.[norm(c.name)]?.ci || []))] : null;
  let tab = canSuggest ? 'recs' : 'search';
  let results = [], recs = null, q = '';

  const m = modal(`<h3>Add cards <button class="btn sm" data-close>Done</button></h3>
    ${canSuggest ? `<div class="seg" id="b-tab" style="margin-bottom:10px"><button data-t="recs">Suggested</button><button data-t="search">Search</button></div>` : ''}
    <div id="b-search" class="search" hidden>${searchIcon}<input class="input" type="search" id="b-q" placeholder="${d0.game === 'mtg' ? (identity ? 'Search cards in your commander’s colors' : 'Search Magic cards') : 'Search Pokémon cards'}" enterkeyhint="search" autocomplete="off"></div>
    <div id="b-out" class="b-out"></div>`);
  m.el.classList.add('builder-sheet');
  const out = m.el.querySelector('#b-out');

  const inDeck = name => deck().cards.filter(c => norm(c.name) === norm(name)).reduce((t, c) => t + (c.board === 'maybe' ? 0 : c.qty), 0);
  const inMaybe = name => deck().cards.some(c => c.board === 'maybe' && norm(c.name) === norm(name));
  const owned = ownedIndex(d0.game);
  const row = ({ name, img, sub, price }) => {
    const n = inDeck(name);
    return `<div class="li b-row" data-name="${esc(name)}">
      ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">` : '<span class="thumb ph-thumb"></span>'}
      <div class="grow"><div class="t">${esc(name)}</div><div class="s">${sub || ''}${owned.get(norm(name)) ? ' · <b class="own">Owned</b>' : ''}</div></div>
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
    const list = recs.filter(r => !have.has(norm(r.name)));
    if (!list.length) { out.innerHTML = '<p class="small muted">No suggestions for this commander right now.</p>'; return; }
    const groups = new Map();
    for (const r of list) { if (!groups.has(r.cat)) groups.set(r.cat, []); groups.get(r.cat).push(r); }
    out.innerHTML = [...groups].map(([cat, rs]) => `<h4 class="b-cat">${esc(cat)}</h4><div class="list">${rs.slice(0, 12).map(r => row({
      name: r.name,
      img: `https://api.scryfall.com/cards/named?format=image&version=small&exact=${encodeURIComponent(r.name)}`,
      sub: `In ${Math.round(r.pct * 100)}% of decks${r.syn > 0.15 ? ` · <b class="syn">+${Math.round(r.syn * 100)}% synergy</b>` : ''}`,
    })).join('')}</div>`).join('');
  }

  const runSearch = debounce(async () => {
    if (q.trim().length < 2) { out.innerHTML = '<p class="small muted">Type a card name, or Scryfall search like “t:goblin cmc<=3”.</p>'; return; }
    out.innerHTML = '<div class="skeleton" style="height:64px"></div>';
    const mine = q;
    try {
      results = d0.game === 'mtg' ? await searchForDeck(q, { identity }) : await searchPokemon(q, { limit: 30 });
    } catch { results = []; }
    if (mine !== q || tab !== 'search') return;
    if (!results.length) { out.innerHTML = `<p class="small muted">No cards match “${esc(q)}”${identity ? ' in your commander’s colors' : ''}.</p>`; return; }
    out.innerHTML = `<div class="list">${results.map(c => {
      const p = Math.min(...(c.variants || []).map(v => v.market).filter(v => v != null));
      return row({ name: c.name, img: c.image, sub: esc(c.game === 'mtg' ? (c.type || '').split(' — ')[0] : [c.set, c.number && '#' + c.number].filter(Boolean).join(' · ')), price: isFinite(p) ? p : null });
    }).join('')}</div>`;
  }, 300);

  function show(t) {
    tab = t;
    m.el.querySelectorAll('#b-tab button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    m.el.querySelector('#b-search').hidden = t !== 'search';
    if (t === 'recs') drawRecs(); else { runSearch(); setTimeout(() => m.el.querySelector('#b-q')?.focus(), 50); }
  }
  m.el.querySelector('#b-tab')?.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) show(b.dataset.t); });
  m.el.querySelector('#b-q').addEventListener('input', e => { q = e.target.value; runSearch(); });

  out.addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const rowEl = btn.closest('.b-row');
    const name = rowEl.dataset.name;
    const board = btn.dataset.act === 'maybe' ? 'maybe' : 'main';
    const cur = deck();
    const cards = cur.cards.map(c => ({ ...c }));
    if (board === 'maybe') {
      const i = cards.findIndex(c => c.board === 'maybe' && norm(c.name) === norm(name));
      if (i >= 0) { cards.splice(i, 1); save({ ...cur, cards }); btn.classList.remove('on'); toast(`Took ${name} off the maybeboard`); return; }
      cards.push({ qty: 1, name, board: 'maybe' });
    } else {
      const ex = cards.find(c => c.board !== 'maybe' && c.board !== 'side' && norm(c.name) === norm(name));
      const single = cur.game === 'mtg' && cur.format === 'commander';
      if (ex && single && !/^(plains|island|swamp|mountain|forest|wastes)$/i.test(name)) return toast(`${name} is already in the deck (Commander decks use one copy).`);
      if (ex) ex.qty += 1; else cards.push({ qty: 1, name, board: 'main' });
      const mi = cards.findIndex(c => c.board === 'maybe' && norm(c.name) === norm(name));
      if (mi >= 0) cards.splice(mi, 1);
    }
    // Card details for prices, types and power: from the search result when we have it, else look it up.
    const priced = { ...(cur.priced || {}) };
    if (!priced[norm(name)]) {
      const hit = results.find(r => r.name === name);
      if (hit && cur.game === 'mtg') priced[norm(name)] = mtgInfo(hit);
      else if (hit) { const p = Math.min(...hit.variants.map(v => v.market).filter(v => v != null)); priced[norm(name)] = { name: hit.name, price: isFinite(p) ? p : null, image: hit.image, key: hit.key, cat: hit.category || null, pt: hit.types?.[0] || null }; }
      else if (cur.game === 'mtg') {
        const { found } = await mtgCollection([{ name: name.split(' // ')[0] }]).catch(() => ({ found: [] }));
        if (found[0]) priced[norm(name)] = mtgInfo(found[0]);
      }
    }
    save({ ...deck(), cards, priced });
    navigator.vibrate?.(10);
    if (board === 'maybe') { btn.classList.add('on'); toast(`Added ${name} to the maybeboard`); }
    else {
      const n = inDeck(name);
      btn.textContent = `+ (${n})`;
      btn.closest('.b-row').querySelector('.b-maybe')?.classList.remove('on');
      toast(`Added ${name} to the deck`);
      btn.animate?.([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(.3,1.6,.5,1)' });
    }
  });

  show(tab);
  return m;
}
