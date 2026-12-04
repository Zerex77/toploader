// One set: owned vs missing, completion by mode, cost to finish, want the missing cards.
import { esc, money, toast, confirmBox } from '../ui.js';
import { loadSet, progress, isTracked, toggleTrack, wantMissing, inMode } from '../sets.js';
import { finishLabel } from '../api/cards.js';
import { state } from '../store.js';

let root, game, id, entry = null, mode = 'set', filter = 'all', err = null;

export async function render(el, param) {
  root = el;
  [game, id] = param.split(/\/(.+)/);
  id = (id || '').toLowerCase();
  entry = state.setCache?.[`${game}:${id}`] || null;
  filter = 'all'; err = null;
  if (!entry) {
    root.innerHTML = `<a href="#/sets" class="small">‹ Sets</a><h1>Loading set…</h1><div class="bar" style="margin-top:12px"><i id="ld" style="width:0"></i></div><p class="small muted mono" id="ld-t"></p>`;
  } else draw();
  try {
    const fresh = await loadSet(game, id, (d, t) => {
      const b = root.querySelector('#ld'); if (b) b.style.width = Math.round(100 * d / t) + '%';
      const tx = root.querySelector('#ld-t'); if (tx) tx.textContent = `${d} / ${t}`;
    });
    if (!fresh) err = 'Set not found';
    else entry = fresh;
  } catch (e) { err = e.message; }
  if (root.isConnected) draw();
}
export function refresh() { if (root?.isConnected && entry) draw(); }

function draw() {
  if (!entry) { root.innerHTML = `<a href="#/sets" class="small">‹ Sets</a><div class="empty"><b>Couldn't load this set</b>${esc(err || '')}</div>`; return; }
  const { set } = entry;
  const hasSecrets = set.official && entry.cards.some(c => !inMode(c, set, 'set'));
  const modes = [['set', 'Set'], ...(hasSecrets ? [['full', game === 'mtg' ? '+ Variants' : '+ Secrets']] : []), ['master', 'Master']];
  if (!modes.some(m => m[0] === mode)) mode = 'set';
  const p = progress(entry, mode);
  const tr = isTracked(game, id);
  let slots = p.slots;
  if (filter === 'missing') slots = slots.filter(s => !s.owned);
  if (filter === 'owned') slots = slots.filter(s => s.owned);
  root.innerHTML = `
    <a href="#/sets" class="small">‹ Sets</a>
    <div class="row" style="margin-top:8px;gap:12px">
      ${set.logo ? `<img src="${esc(set.logo)}" alt="" style="height:40px;max-width:120px;object-fit:contain">` : set.symbol ? `<img class="sym" src="${esc(set.symbol)}" alt="">` : ''}
      <div class="grow"><h1 style="margin:0">${esc(set.name)}</h1><div class="small muted">${esc(id.toUpperCase())}${set.released ? ' · ' + esc(set.released) : ''}</div></div>
    </div>
    <div class="seg" id="st-mode" style="margin:14px 0 10px">${modes.map(([m, l]) => `<button data-m="${m}" class="${m === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="row"><b class="mono" style="font-size:22px">${p.have} / ${p.total}</b><span class="spacer"></span><span class="mono muted">${Math.round(p.pct * 100)}%</span></div>
    <div class="bar big"><i style="width:${(p.pct * 100).toFixed(1)}%"></i></div>
    <div class="stats" style="margin-top:12px">
      <div class="stat"><b>${money(p.cost)}</b><span>to finish${p.unpriced ? ` · +${p.unpriced} unpriced` : ''}</span></div>
      <div class="stat"><b>${p.total - p.have}</b><span>missing</span></div>
    </div>
    <div class="row wrap" style="margin-top:12px">
      <button class="btn ${tr ? 'on-want' : ''}" id="st-track">${tr ? '✓ Tracking' : 'Track set'}</button>
      ${p.missing.length ? `<button class="btn" id="st-want">Want missing (${p.missing.length})</button>` : ''}
    </div>
    <div class="tabs" id="st-filter" style="margin-top:16px">${[['all', 'All'], ['missing', `Missing ${p.total - p.have}`], ['owned', `Owned ${p.have}`]].map(([f, l]) => `<button data-f="${f}" class="${f === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="grid set-grid">${slots.map(tile).join('') || '<div class="empty" style="grid-column:1/-1">Nothing here</div>'}</div>`;
  root.querySelector('#st-mode').onclick = e => { const b = e.target.closest('button'); if (b) { mode = b.dataset.m; draw(); } };
  root.querySelector('#st-filter').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; draw(); } };
  root.querySelector('#st-track').onclick = () => { toggleTrack(game, set); toast(tr ? 'Stopped tracking' : 'Tracking this set'); };
  root.querySelector('#st-want')?.addEventListener('click', async () => {
    if (await confirmBox(`Add ${p.missing.length} missing cards to your wishlist?`, 'Add')) { wantMissing(p.missing, set); toast('Added to wishlist'); }
  });
}

function tile(s) {
  const c = s.c;
  return `<a class="tile ${s.owned ? '' : 'missing'}" href="#/card/${encodeURIComponent(c.key)}">
    <div class="img">${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="${esc(c.name)}">` : ''}</div>
    <span class="badge">#${esc(c.number)}</span>${s.owned ? '<span class="badge r ok">✓</span>' : ''}
    <div class="meta"><div class="name">${esc(c.name)}</div><div class="set">${s.finish ? esc(finishLabel(c.game, s.finish)) : esc(c.rarity || '')}</div>
      <div class="price"><span>${s.price != null ? money(s.price) : '—'}</span></div></div></a>`;
}
