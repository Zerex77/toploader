// "Which packs?" — for cards you're missing (a deck's buy list, your wishlist), find the products
// that contain them and rank them by how many of your cards each could give you, and how often.
//
// Magic: every printing of each card that's sold in boosters (Scryfall is:booster), grouped by set;
// Commander precon decks are listed separately because their contents are fixed (a sure thing).
// Pokémon: each card belongs to one set, so it's grouped by its set.
// Pack odds are estimates from typical pack layouts and a set's size by rarity; packs are random,
// so the sheet always shows what the same cards cost as singles next to it.
import { esc, money, modal, toast } from './ui.js';
import { card as cachedCard } from './store.js';

const SCRY = 'https://api.scryfall.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function scry(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return { data: [], has_more: false };
  if (!res.ok) throw new Error('Scryfall ' + res.status);
  return res.json();
}

// Every Scryfall set (size, type, icon), cached for a week.
let setsP = null;
function allSets() {
  if (setsP) return setsP;
  setsP = (async () => {
    try { const c = JSON.parse(localStorage.getItem('toploader:sets') || 'null'); if (c && Date.now() - c.t < 7 * 864e5) return new Map(c.d); } catch { /* refetch */ }
    const j = await scry(SCRY + '/sets');
    const d = (j.data || []).map(s => [s.code, { code: s.code, name: s.name, type: s.set_type, count: s.card_count, icon: s.icon_svg_uri, released: s.released_at, parent: s.parent_set_code }]);
    try { localStorage.setItem('toploader:sets', JSON.stringify({ t: Date.now(), d })); } catch { /* full */ }
    return new Map(d);
  })();
  setsP.catch(() => { setsP = null; });
  return setsP;
}

// All printings of the given names matching an extra filter, a dozen names per search.
async function printings(names, filter) {
  const out = [];
  for (let i = 0; i < names.length; i += 12) {
    const q = '(' + names.slice(i, i + 12).map(n => `!"${n.split(' // ')[0].replace(/"/g, '')}"`).join(' or ') + `) ${filter} game:paper unique:prints`;
    let url = `${SCRY}/cards/search?q=${encodeURIComponent(q)}&order=released`;
    while (url) {
      const j = await scry(url);
      out.push(...(j.data || []));
      url = j.has_more ? j.next_page : null;
      await sleep(110);
    }
  }
  return out;
}

// Roughly what a pack holds, and how a set splits by rarity (typical modern sets).
const MTG_SLOTS = { common: 6.5, uncommon: 3.3, rare: 0.86 + 0.25, mythic: 0.14 + 0.04 };
const MTG_SHARE = { common: 0.39, uncommon: 0.31, rare: 0.23, mythic: 0.08 };
const POKE = (r = '') => /common/i.test(r) && !/uncommon/i.test(r) ? 'common' : /uncommon/i.test(r) ? 'uncommon' : /^rare$|holo rare|rare holo$/i.test(r) ? 'rare' : 'special';
const POKE_SLOTS = { common: 4.8, uncommon: 3.8, rare: 1.0, special: 0.35 };
const POKE_SHARE = { common: 0.36, uncommon: 0.27, rare: 0.12, special: 0.25 };

function oddsFor(cards, setSize, slots, share) {
  // Chance a pack holds a given card = slots for its rarity / cards of that rarity in the set.
  let e = 0;
  for (const c of cards) {
    const pool = Math.max(1, Math.round((setSize || 250) * (share[c.r] ?? 0.1)));
    e += Math.min(1, (slots[c.r] ?? 0.2) / pool);
  }
  return e;
}
const oneIn = e => (e >= 1 ? 'Most packs have one' : `About 1 in ${Math.max(2, Math.round(1 / e))} packs has one`);

async function mtgPlan(missing) {
  const names = [...new Set(missing.map(m => m.name))];
  const [sets, booster, precon] = await Promise.all([allSets(), printings(names, 'is:booster'), printings(names, 'st:commander -is:booster').catch(() => [])]);
  const groups = new Map();
  const add = (map, c, extra = {}) => {
    const s = sets.get(c.set) || { code: c.set, name: c.set_name, type: c.set_type, count: 250, icon: null, released: c.released_at };
    if (!map.has(s.code)) map.set(s.code, { set: s, cards: new Map(), ...extra });
    const g = map.get(s.code);
    if (!g.cards.has(c.name)) g.cards.set(c.name, { name: c.name, r: c.rarity === 'special' || c.rarity === 'bonus' ? 'mythic' : c.rarity, img: c.image_uris?.small || c.card_faces?.[0]?.image_uris?.small, price: missing.find(m => m.name.split(' // ')[0] === c.name.split(' // ')[0])?.price ?? null });
  };
  for (const c of booster) if (!['promo', 'token', 'memorabilia', 'alchemy', 'minigame'].includes(c.set_type) && !c.digital) add(groups, c);
  const packs = [...groups.values()].map(g => {
    const cards = [...g.cards.values()];
    return { ...g, cards, e: oddsFor(cards, g.set.count, MTG_SLOTS, MTG_SHARE) };
  }).sort((a, b) => b.cards.length - a.cards.length || b.e - a.e).slice(0, 10);
  const pre = new Map();
  for (const c of precon) add(pre, c);
  const decks = [...pre.values()].map(g => ({ ...g, cards: [...g.cards.values()] })).sort((a, b) => b.cards.length - a.cards.length).slice(0, 6);
  return { packs, decks };
}

function pokePlan(missing) {
  const groups = new Map();
  for (const m of missing) {
    const c = m.key ? cachedCard(m.key) : null;
    const id = (m.key || '').replace(/^pokemon:/, '');
    const code = c?.setId || id.replace(/-[^-]+$/, '');
    if (!code) continue;
    if (!groups.has(code)) groups.set(code, { set: { code, name: c?.set || m.set || code, count: c?.setTotal || c?.printedTotal || 200, icon: c?.setSymbol || null }, cards: new Map() });
    groups.get(code).cards.set(m.name + id, { name: m.name, r: POKE(c?.rarity || m.rarity), img: m.image || c?.image, price: m.price ?? null });
  }
  const packs = [...groups.values()].map(g => { const cards = [...g.cards.values()]; return { ...g, cards, e: oddsFor(cards, g.set.count, POKE_SLOTS, POKE_SHARE) }; })
    .sort((a, b) => b.cards.length - a.cards.length || b.e - a.e).slice(0, 10);
  return { packs, decks: [] };
}

const RLABEL = { common: 'common', uncommon: 'uncommon', rare: 'rare', mythic: 'mythic', special: 'special' };
const mix = cards => {
  const n = {};
  for (const c of cards) n[c.r] = (n[c.r] || 0) + 1;
  return ['mythic', 'special', 'rare', 'uncommon', 'common'].filter(r => n[r]).map(r => `${n[r]} ${RLABEL[r]}${n[r] > 1 ? 's' : ''}`).join(', ');
};

// openPacks({ game, missing: [{ name, key?, price?, image? }], title })
export function openPacks({ game, missing, title = 'Which packs?' }) {
  if (!missing.length) return toast('Nothing missing.');
  const m = modal('<div id="pk"></div>');
  m.el.classList.add('pk-sheet');
  const el = m.el.querySelector('#pk');
  el.innerHTML = `<h3>${esc(title)} <button class="btn sm" data-close>Done</button></h3><div class="co-load"><div class="spin"></div>Finding which packs carry your ${missing.length} card${missing.length === 1 ? '' : 's'}…</div>`;
  const draw = ({ packs, decks }) => {
    const singles = g => g.cards.reduce((t, c) => t + (c.price ?? 0), 0);
    const block = (g, sure) => `<div class="pk-set">
      <div class="pk-top">${g.set.icon ? `<img class="pk-icon" src="${esc(g.set.icon)}" alt="">` : '<span class="pk-icon ph"></span>'}
        <div class="grow"><b>${esc(g.set.name)}</b><small>${g.set.released ? g.set.released.slice(0, 4) + ' · ' : ''}${sure ? 'Commander precon' : esc(mix(g.cards))}</small></div>
        <span class="pk-n"><b>${g.cards.length}</b><small>of yours</small></span></div>
      ${sure ? '<p class="pk-odds sure">In the precon decks from this release: no luck needed. (Check which deck each card is in before buying.)</p>' : `<p class="pk-odds">${oneIn(g.e)} of these.</p>`}
      <div class="pk-cards">${g.cards.slice(0, 12).map(c => `<span class="pk-card" title="${esc(c.name)}">${c.img ? `<img src="${esc(c.img)}" alt="${esc(c.name)}" loading="lazy">` : `<i>${esc(c.name)}</i>`}</span>`).join('')}${g.cards.length > 12 ? `<span class="pk-more">+${g.cards.length - 12}</span>` : ''}</div>
      ${singles(g) ? `<p class="small muted pk-singles">These ${g.cards.length} as singles: about ${money(singles(g))}</p>` : ''}
    </div>`;
    const covered = new Set(packs.flatMap(p => p.cards.map(c => c.name.split(' // ')[0])));
    const none = missing.filter(x => !covered.has(x.name.split(' // ')[0]) && !decks.some(d => d.cards.some(c => c.name.split(' // ')[0] === x.name.split(' // ')[0])));
    el.innerHTML = `<h3>${esc(title)} <button class="btn sm" data-close>Done</button></h3>
      <p class="small muted" style="margin:-6px 0 12px">Packs ranked by how many of your ${missing.length} missing card${missing.length === 1 ? '' : 's'} they carry. Odds are estimates; packs are random, so singles are usually cheaper for specific cards.</p>
      ${decks.length ? `<h4 class="co-h">Sure things</h4>${decks.map(g => block(g, true)).join('')}` : ''}
      ${packs.length ? `<h4 class="co-h">Booster packs</h4>${packs.map(g => block(g, false)).join('')}` : '<p class="muted">None of these cards come in packs you can still open.</p>'}
      ${none.length ? `<p class="small muted" style="margin-top:12px">Not in any pack: ${esc(none.slice(0, 8).map(x => x.name).join(', '))}${none.length > 8 ? ` and ${none.length - 8} more` : ''}. Those are singles only.</p>` : ''}`;
  };
  (game === 'mtg' ? mtgPlan(missing) : Promise.resolve(pokePlan(missing)))
    .then(r => { if (m.el.isConnected) draw(r); })
    .catch(() => { if (m.el.isConnected) el.innerHTML = `<h3>${esc(title)} <button class="btn sm" data-close>Done</button></h3><p class="muted">Couldn’t reach Scryfall right now. Try again in a moment.</p>`; });
  return m;
}
