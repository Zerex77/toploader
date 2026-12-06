// A friend's page: their showcase, trade matches with you, binder (Pokémon) or decks (Magic), and wishlist.
import { esc, money, pageHeader, toast, confirmBox } from '../ui.js';
import { activeGame, gameName, setActiveGame } from '../config.js';
import { items, wants } from '../store.js';
import { setPreview } from '../preview.js';
import { tilt } from '../motion.js';
import { friendView, addFriend, respondFriend, myProfile, avatar, socialReady } from '../social.js';

let root, handle;

export async function render(el, param) {
  root = el; handle = String(param || '').toLowerCase();
  root.innerHTML = pageHeader('', { back: '#/friends' }) + '<div id="fp-body"><div class="skeleton" style="height:200px"></div></div>';
  await draw();
}
export const refresh = () => {};

const qty = i => i.qty || 1;
const worth = i => (i.value != null && i.value !== '' ? Number(i.value) : i.market != null ? Number(i.market) : 0) * qty(i);
const cardLink = k => '#/card/' + encodeURIComponent(k);

async function draw() {
  const body = root.querySelector('#fp-body');
  const title = root.querySelector('.nb-title h1');
  if (!(await socialReady())) { location.hash = '#/friends'; return; }
  let f;
  try { f = await friendView(handle); } catch (e) {
    body.innerHTML = `<div class="empty err"><b>Couldn't load this page</b><span>${esc(e.message)}</span><button class="btn sm" id="fp-retry">Try again</button></div>`;
    body.querySelector('#fp-retry').onclick = draw; return;
  }
  if (!f) { body.innerHTML = `<div class="empty"><b>No one has the handle @${esc(handle)}</b>Check the spelling and try again.</div>`; return; }
  title.textContent = f.name || '@' + f.handle;
  if (f.locked) {
    body.innerHTML = `<div class="fr-hero">${avatar(f, 'xl')}<h2>${esc(f.name || f.handle)}</h2><p class="mono muted">@${esc(f.handle)}</p>
      <p class="muted">You'll see their collection once you're friends.</p><button class="btn primary" id="fp-add">Add friend</button></div>`;
    body.querySelector('#fp-add').onclick = async e => {
      e.currentTarget.disabled = true;
      try { const r = await addFriend(f.handle); toast(r === 'friends' ? `You and @${f.handle} are now friends` : 'Friend request sent'); if (r === 'friends') draw(); }
      catch (err) { toast(err.message); e.currentTarget.disabled = false; }
    };
    return;
  }

  const isMe = myProfile()?.handle === f.handle;
  const g = activeGame();
  const all = f.items || [];
  const its = all.filter(i => i.game === g);
  const other = all.filter(i => i.game !== g).reduce((n, i) => n + qty(i), 0);
  const decks = (f.decks || []).filter(d => d.game === g);
  const theirWants = (f.wants || []).filter(w => w.game === g);
  const count = its.reduce((n, i) => n + qty(i), 0);
  const setsN = new Set(its.map(i => i.set).filter(Boolean)).size;
  const value = f.values ? its.reduce((s, i) => s + worth(i), 0) : null;
  const byKey = new Map(all.map(i => [i.key, i]));
  const showcase = (f.showcase || []).map(k => byKey.get(k)).filter(Boolean);
  const mineKeys = new Set(items().map(i => i.key));
  const myWantKeys = new Set(wants().map(w => w.key));
  const canGive = isMe ? [] : theirWants.filter(w => mineKeys.has(w.key));
  const canGet = isMe ? [] : uniq(its.filter(i => myWantKeys.has(i.key))).sort((a, b) => !!b.trade - !!a.trade);
  const forTrade = uniq(its.filter(i => i.trade));
  const myTrade = new Set(items().filter(i => i.trade).map(i => i.key));

  body.innerHTML = `
    <section class="fp-head">
      ${avatar(f, 'xl')}
      <div class="grow"><div class="t">${esc(f.name || f.handle)}</div><div class="mono small muted">@${esc(f.handle)}${isMe ? ' · this is what friends see' : ''}</div></div>
    </section>
    <div class="fp-stats lcd">
      <div><b>${count.toLocaleString()}</b><span>${g === 'pokemon' ? 'CARDS' : 'CARDS'}</span></div>
      ${g === 'pokemon' ? `<div><b>${setsN}</b><span>SETS</span></div>` : `<div><b>${decks.length}</b><span>DECKS</span></div>`}
      ${value != null ? `<div><b>${money(value, { cents: false })}</b><span>VALUE</span></div>` : `<div><b>${theirWants.length}</b><span>WANTS</span></div>`}
    </div>
    ${other ? `<button class="linkish fp-other" id="fp-other">Also has ${other.toLocaleString()} ${gameName(g === 'mtg' ? 'pokemon' : 'mtg')} cards ›</button>` : ''}

    ${showcase.length ? `<h2>Showcase</h2><div class="fp-show">${showcase.map(i => `<a class="fp-sc" href="${cardLink(i.key)}" title="${esc(i.name)}">
      <img src="${esc((i.image || '').replace('/low.webp', '/high.webp'))}" alt="${esc(i.name)}">${i.grade ? `<span class="grade">${esc(i.grade)}</span>` : ''}</a>`).join('')}</div>`
    : isMe ? '<p class="small muted fp-hint">Pin up to 8 favorites here with <b>★ Showcase</b> on any card you own.</p>' : ''}

    ${canGive.length || canGet.length ? `<h2>Trade matches</h2>
      ${canGet.length ? `<div class="fp-tm get"><div class="k">They have ${canGet.length} ${canGet.length === 1 ? 'card' : 'cards'} you want${canGet.some(i => i.trade) ? ` · ${canGet.filter(i => i.trade).length} up for trade` : ''}</div><div class="hrow">${canGet.map(mini).join('')}</div></div>` : ''}
      ${canGive.length ? `<div class="fp-tm give"><div class="k">You have ${canGive.length} ${canGive.length === 1 ? 'card' : 'cards'} they want${canGive.some(w => myTrade.has(w.key)) ? ` · ${canGive.filter(w => myTrade.has(w.key)).length} on your trade list` : ''}</div><div class="hrow">${canGive.map(mini).join('')}</div></div>` : ''}` : ''}

    ${forTrade.length ? `<h2>${isMe ? 'Your trade list' : 'Up for trade'} <small>${forTrade.length}</small></h2><div class="hrow">${forTrade.slice(0, 40).map(mini).join('')}</div>` : isMe ? '<p class="small muted fp-hint">Mark cards <b>For trade</b> (on a card, or Select in your collection) and friends see them here.</p>' : ''}

    ${g === 'mtg' && decks.length ? `<h2>Decks</h2><div class="list">${decks.map(d => `<button class="li fp-deck" data-deck="${esc(d.id)}">
      ${d.image ? `<img class="thumb" src="${esc(d.image)}" alt="">` : ''}<div class="grow"><div class="t">${esc(d.name)}</div>
      <div class="s">${d.commander ? esc(d.commander) + ' · ' : ''}${(d.cards || []).reduce((n, c) => n + (c.qty || 1), 0)} cards</div></div><span class="chev">›</span></button>`).join('')}</div>` : ''}

    ${its.length ? `<h2>${g === 'pokemon' ? 'Binder' : 'Collection'} <small>${count.toLocaleString()}</small></h2>${g === 'pokemon' ? binder(its, f.values) : `<div class="fp-grid">${uniq(its).slice(0, 90).map(i => tile(i, f.values)).join('')}</div>`}`
    : `<div class="empty"><b>Nothing here yet</b>${f.share?.collection === false ? `@${esc(f.handle)} keeps their collection private.` : `No ${gameName(g)} cards yet.`}</div>`}

    ${theirWants.length ? `<h2>Wishlist <small>${theirWants.length}</small></h2><div class="hrow">${theirWants.slice(0, 30).map(mini).join('')}</div>` : ''}

    ${isMe ? '' : '<button class="btn danger-text fp-remove" id="fp-remove">Remove friend</button>'}`;

  body.querySelectorAll('.fp-sc').forEach(tilt);
  body.querySelector('#fp-other')?.addEventListener('click', () => { setActiveGame(g === 'mtg' ? 'pokemon' : 'mtg'); draw(); });
  body.querySelector('#fp-remove')?.addEventListener('click', async () => {
    if (!(await confirmBox(`Remove @${f.handle} from your friends? You'll stop seeing each other's collections.`, 'Remove'))) return;
    try { await respondFriend(f.handle, false); toast('Removed'); location.hash = '#/friends'; } catch (e) { toast(e.message); }
  });
  body.querySelectorAll('[data-deck]').forEach(b => b.onclick = () => {
    const d = decks.find(x => x.id === b.dataset.deck);
    const pid = `preview-friend-${f.handle}-${d.id}`;
    setPreview(pid, { name: d.name, game: d.game, format: d.format || 'commander', commander: d.commander, image: d.image, cards: d.cards || [], source: { type: 'friend', handle: f.handle } });
    location.hash = '#/deck/' + encodeURIComponent(pid);
  });
}

// One entry per card (a friend can have the same card in several conditions).
function uniq(list) {
  const m = new Map();
  for (const i of list) { const c = m.get(i.key); if (c) c.qty = qty(c) + qty(i); else m.set(i.key, { ...i }); }
  return [...m.values()];
}

const mini = i => `<a class="fp-mini" href="${cardLink(i.key)}" title="${esc(i.name)}">${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : `<span class="ph">${esc(i.name)}</span>`}<span>${esc(i.name)}</span></a>`;

function tile(i, values) {
  const v = values ? worth(i) : 0;
  return `<a class="btile" href="${cardLink(i.key)}" title="${esc(i.name)}">
    ${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : `<span class="ph">${esc(i.name)}</span>`}
    ${i.number ? `<span class="num">${esc(i.number)}</span>` : ''}
    <span class="qty">${qty(i) > 1 ? '×' + qty(i) : '✓'}</span>
    ${v ? `<span class="val">${money(v, { cents: v < 100 })}</span>` : ''}</a>`;
}

// Pokémon: their cards grouped by set, newest set activity first.
function binder(its, values) {
  const groups = new Map();
  for (const i of uniq(its)) {
    const k = i.set || 'Other';
    if (!groups.has(k)) groups.set(k, { name: k, cards: [], last: '' });
    const gr = groups.get(k);
    gr.cards.push(i);
    if ((i.addedAt || '') > gr.last) gr.last = i.addedAt || '';
  }
  const num = c => parseInt(String(c.number).replace(/\D/g, ''), 10) || 0;
  return [...groups.values()].sort((a, b) => b.last.localeCompare(a.last)).map(gr => `<section class="setsec fp-set">
    <div class="setsec-h static"><span class="grow"><span class="t">${esc(gr.name)}</span><span class="s"><b class="mono">${gr.cards.length}</b> ${gr.cards.length === 1 ? 'card' : 'cards'}</span></span></div>
    <div class="setsec-body">${gr.cards.sort((a, b) => num(a) - num(b)).map(c => tile(c, values)).join('')}</div></section>`).join('');
}
