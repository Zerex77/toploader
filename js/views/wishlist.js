// Wishlist: cards you want, current prices, target-price alerts, buy everything at once.
import { esc, money, toast, confirmBox } from '../ui.js';
import { wants, wantPrice, card as cached, isOwned, removeWant, priceAlerts, restoreRecord, batch } from '../store.js';
import { fetchMissingWants } from '../api/cards.js';
import { tcgplayerMassEntry } from '../decklist.js';
import { openWantSheet } from './want.js';
import { ownedIndex, deckUsage, norm } from '../decklist.js';
import { binderNav } from './binder-nav.js';

let root, game = 'all';

export function render(el) {
  root = el;
  draw();
  fetchMissingWants().catch(() => {});
}
export function refresh() { if (root?.isConnected) draw(); }

function draw() {
  for (const k of Object.keys(ownIdx)) delete ownIdx[k];
  const all = wants();
  const list = all.filter(w => game === 'all' || w.game === game)
    .map(w => ({ w, price: wantPrice(w), owned: isOwned(w.key), anyOwned: owns(w) }))
    .sort((a, b) => (b.price != null && b.w.target != null && b.price <= b.w.target) - (a.price != null && a.w.target != null && a.price <= a.w.target) || (b.price ?? 0) - (a.price ?? 0));
  const total = list.reduce((s, x) => s + (x.price ?? 0), 0);
  const hits = priceAlerts().length;
  const notif = typeof Notification !== 'undefined' && Notification.permission === 'default' && all.some(w => w.target != null);
  root.innerHTML = `
    ${binderNav('wishlist')}
    <header class="pg-head"><div><div class="pg-k">Cards you\u2019re after</div><h1>Wishlist</h1></div></header>
    <p class="sub">${all.length ? `${list.length} cards · ${money(total)}${hits ? ` · <span style="color:var(--up)">${hits} at target</span>` : ''}` : ''}</p>
    ${all.length ? `<div class="seg" id="w-game" style="margin:4px 0 12px">${['all', 'pokemon', 'mtg'].map(g => `<button data-g="${g}" class="${game === g ? 'on' : ''}">${{ all: 'All', pokemon: 'Pokémon', mtg: 'MTG' }[g]}</button>`).join('')}</div>` : ''}
    ${notif ? '<button class="btn sm" id="w-notif" style="margin-bottom:10px">Turn on price-drop notifications</button>' : ''}
    <div id="w-out">${list.length ? `<div class="list">${list.map(row).join('')}</div>` : `<div class="empty"><b>Nothing on your wishlist</b>Tap ♡ Want on any card, or add a deck's missing cards.</div>`}</div>
    ${list.length ? `<div class="row wrap" style="margin-top:14px">
      ${['pokemon', 'mtg'].filter(g => list.some(x => x.w.game === g && !x.owned)).map(g => `<a class="btn" target="_blank" rel="noopener" href="${esc(tcgplayerMassEntry(list.filter(x => x.w.game === g && !x.owned).map(x => ({ name: x.w.name, qty: 1 })), g))}">Buy ${g === 'mtg' ? 'MTG' : 'Pokémon'} list ↗</a>`).join('')}
      ${list.some(x => !x.owned) ? '<button class="btn" id="w-packs">Which packs?</button>' : ''}
      ${list.some(x => x.owned) ? '<button class="btn" id="w-clean">Remove ones you own</button>' : ''}</div>` : ''}`;
  root.querySelector('#w-game')?.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { game = b.dataset.g; draw(); } });
  root.querySelector('#w-notif')?.addEventListener('click', async () => { const p = await Notification.requestPermission(); toast(p === 'granted' ? 'Notifications on' : 'Notifications blocked'); draw(); });
  root.querySelector('#w-packs')?.addEventListener('click', async () => {
    const need = list.filter(x => !x.owned);
    const g = need.some(x => x.w.game === 'mtg') && (game === 'mtg' || !need.some(x => x.w.game === 'pokemon')) ? 'mtg' : 'pokemon';
    (await import('../packs.js')).openPacks({ game: g, title: 'Packs for your wishlist', missing: need.filter(x => x.w.game === g).map(x => ({ name: x.w.name, key: x.w.key, price: x.price, image: x.w.image, rarity: x.w.rarity, set: x.w.set })) });
  });
  root.querySelector('#w-clean')?.addEventListener('click', async () => {
    const owned = list.filter(x => x.owned);
    const ids = owned.map(x => x.w.id);
    owned.forEach(x => removeWant(x.w.key));
    toast(`Removed ${owned.length} card${owned.length > 1 ? 's' : ''} you own`, { action: { label: 'Undo', run: () => batch(() => ids.forEach(restoreRecord)) } });
  });
  root.querySelectorAll('[data-edit]').forEach(b => b.onclick = e => {
    e.preventDefault();
    const w = wants().find(x => x.key === b.dataset.edit);
    openWantSheet(cached(w.key) || { ...w, variants: [] });
  });
}

// Copies you own of this card in any printing (so you don't buy one you already have).
const ownIdx = {};
function owns(w) {
  const idx = ownIdx[w.game] ||= ownedIndex(w.game);
  return idx.get(norm(w.name)) || 0;
}

function row({ w, price, owned, anyOwned }) {
  const hit = price != null && w.target != null && price <= w.target;
  const inDecks = !owned && anyOwned ? (deckUsage(w.game).get(norm(w.name)) || []) : [];
  return `<a class="li" href="#/card/${encodeURIComponent(w.key)}">
    <img class="thumb" loading="lazy" src="${esc(w.image || cached(w.key)?.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(w.name)}${owned ? ' <span class="chip" style="padding:1px 5px">owned</span>' : ''}</div>
      ${!owned && anyOwned ? `<div class="s warn-text">You already own ${anyOwned} (another printing)${inDecks.length ? ` · in ${esc(inDecks.map(x => x.name).join(', '))}` : ''}</div>` : ''}
      <div class="s">${esc(w.set || '')}${w.number ? ' · #' + esc(w.number) : ''}${w.target != null ? ` · target ${money(w.target)}` : ''}</div></div>
    <div class="v" style="${hit ? 'color:var(--up)' : ''}">${price != null ? money(price) : '<span class="muted">…</span>'}${hit ? '<small>at target</small>' : ''}</div>
    <button class="btn sm" data-edit="${esc(w.key)}" aria-label="Edit">⋯</button></a>`;
}
