// One card in a deck: choose the exact printing and finish (Magic), tag it, move or remove it.
import { esc, money, modal, toast } from '../ui.js';
import { mtgCollection, mtgPrintings } from '../api/mtg.js';
import { card as cachedCard } from '../store.js';
import { norm, isBasic, deckUsage, ownedIndex } from '../decklist.js';
import { setCommander, unsetCommander, commanders } from '../deckops.js';

export const DEFAULT_TAGS = ['Ramp', 'Card draw', 'Removal', 'Board wipe', 'Tutor', 'Counterspell', 'Protection', 'Recursion', 'Win condition', 'Combo'];
// What the rules-text roles from deck analysis map to.
const ROLE_TAG = { ramp: 'Ramp', fast: 'Ramp', draw: 'Card draw', removal: 'Removal', wipe: 'Board wipe', tutor: 'Tutor', counter: 'Counterspell' };

// Every tag used in this deck, defaults first.
export function deckTags(d) {
  const used = new Set();
  for (const c of d.cards) for (const t of c.tags || []) used.add(t);
  return [...new Set([...DEFAULT_TAGS, ...used])];
}

// Suggest tags from rules text for cards that have none. Returns how many cards got tags.
export function autoTag(d) {
  let n = 0;
  const cards = d.cards.map(c => {
    if ((c.tags || []).length || c.board === 'commander') return c;
    const roles = d.priced?.[norm(c.name)]?.roles || [];
    const tags = [...new Set(roles.map(r => ROLE_TAG[r]).filter(Boolean))];
    if (!tags.length) return c;
    n++;
    return { ...c, tags };
  });
  return { deck: { ...d, cards }, count: n };
}

async function oracleIdFor(d, name) {
  const info = d.priced?.[norm(name)];
  if (info?.oid) return info.oid;
  const cached = info?.key && cachedCard(info.key);
  if (cached?.oracleId) return cached.oracleId;
  const { found } = await mtgCollection([{ name: name.split(' // ')[0] }]);
  return found[0]?.oracleId || null;
}

export function openDeckCard({ deck, save, name, board, big = false }) {
  const d0 = deck();
  const isMtg = d0.game === 'mtg';
  const same = c => c.name === name && (c.board || 'main') === board;
  const entry = () => deck().cards.find(same) || { name, board, tags: [] };
  const update = fn => {
    const cur = deck();
    save({ ...cur, cards: cur.cards.map(c => (same(c) ? fn({ ...c }) : c)) });
  };
  const m = modal(`<div id="dc"></div>`);
  m.el.classList.add('dc-sheet');
  const root = m.el.querySelector('#dc');
  let prints = null, picking = false, pickFilter = 'All', newTag = false, large = big;

  const draw = () => {
    const d = deck(), c = entry();
    const info = d.priced?.[norm(name)] || {};
    const img = c.print?.image || info.image;
    const imgL = c.print?.image || info.imageLarge || info.image;
    const unit = c.print?.price ?? info.price;
    const tags = deckTags(d);
    const mine = new Set(c.tags || []);
    root.innerHTML = `
      ${large && imgL ? `<button type="button" class="dc-big" id="dc-big" aria-label="Show smaller"><img src="${esc(imgL)}" alt="${esc(name)}"></button>` : ''}
      <div class="dc-head">
        ${large && imgL ? '' : `<button type="button" class="dc-art" id="dc-grow" aria-label="Show ${esc(name)} larger">${img ? `<img src="${esc(img)}" alt="">` : ''}</button>`}
        <div class="grow">
          <h3 style="margin:0">${esc(name)} <button class="btn sm" data-close>Done</button></h3>
          <div class="small muted">${c.qty > 1 ? `${c.qty} copies · ` : ''}${board === 'commander' ? 'Commander' : board === 'maybe' ? 'Maybeboard' : 'In the deck'}</div>
          ${isMtg ? `<div class="dc-print">${c.print ? `<b>${esc(c.print.setCode)} · ${esc(c.print.number)}</b>${(c.print.treat || [])[0] ? ` · ${esc(c.print.treat[0])}` : ''} · ${esc(c.print.finishLabel || 'Non-foil')}` : '<span class="muted">Cheapest printing</span>'}${unit != null ? ` · <span class="mono">${money(unit)}</span>` : ''}</div>` : ''}
          ${isMtg ? `<button class="btn sm" id="dc-pick">${picking ? 'Hide printings' : 'Choose printing'}</button>` : ''}
        </div>
      </div>
      ${picking ? printPicker(c) : ''}
      ${usageHtml(d, name)}
      <h4 class="dc-h">Tags</h4>
      <div class="dc-tags">${tags.map(t => `<button type="button" class="dc-tag${mine.has(t) ? ' on' : ''}" data-tag="${esc(t)}" aria-pressed="${mine.has(t)}">${esc(t)}</button>`).join('')}
        ${newTag ? '<form id="dc-newtag" class="dc-newtag"><input id="dc-tagname" maxlength="24" placeholder="Tag name" autocomplete="off"><button class="btn sm primary">Add</button></form>' : '<button type="button" class="dc-tag add" id="dc-addtag">+ New tag</button>'}</div>
      <div class="row wrap dc-actions">
        ${info.key || c.print?.key ? `<a class="btn sm" href="#/card/${encodeURIComponent(c.print?.key || info.key)}" data-close>Card details ›</a>` : ''}
        ${board === 'maybe' ? '<button class="btn sm" id="dc-todeck">Move into deck</button>' : board !== 'commander' ? '<button class="btn sm" id="dc-tomaybe">Move to maybeboard</button>' : ''}
        ${isMtg && board === 'main' && !isBasic(name) ? `<button class="btn sm" id="dc-cmd">${commanders(d).length ? 'Make commander' : '★ Make commander'}</button>` : ''}
        ${board === 'commander' ? '<button class="btn sm" id="dc-uncmd">Not the commander</button>' : ''}
        <button class="btn sm danger-text" id="dc-rm">Remove</button>
      </div>`;
    if (picking && !prints) loadPrints();
  };

  const printPicker = c => {
    if (!prints) return '<div class="skeleton" style="height:140px;margin-top:12px"></div>';
    if (!prints.length) return '<p class="small muted">Couldn\'t load printings right now.</p>';
    const tags = new Map();
    for (const p of prints) for (const t of p.treat || []) tags.set(t, (tags.get(t) || 0) + 1);
    const chips = [['All', prints.length], ...[...tags.entries()].sort((a, b) => b[1] - a[1])];
    const list = prints.filter(p => pickFilter === 'All' || (p.treat || []).includes(pickFilter));
    return `${chips.length > 1 ? `<div class="pills pr-chips dc-chips">${chips.map(([k, n]) => `<button type="button" class="${k === pickFilter ? 'on' : ''}" data-pf="${esc(k)}">${esc(k)}<small>${n}</small></button>`).join('')}</div>` : ''}
      <div class="dc-prints">${list.slice(0, 60).map(p => `<button type="button" class="pr-tile${c.print?.key === p.key ? ' here' : ''}" data-pk="${esc(p.key)}">
        <span class="btile pr none">${p.image ? `<img loading="lazy" src="${esc(p.image)}" alt="">` : ''}</span>
        <span class="pr-meta"><b>${esc(p.setCode)} · ${esc(p.number)}</b><i>${esc((p.treat || [])[0] || (p.released || '').slice(0, 4))}</i></span></button>`).join('')}</div>
      ${c.print ? '<button class="btn sm" id="dc-default" style="margin-top:8px">Use cheapest printing</button>' : ''}`;
  };

  const loadPrints = async () => {
    try { prints = await mtgPrintings(await oracleIdFor(deck(), name)); } catch { prints = []; }
    if (root.isConnected) draw();
  };

  // After picking a printing, choose the finish.
  const chooseFinish = p => {
    const vs = (p.variants || []).length ? p.variants : [{ finish: 'nonfoil', label: 'Non-foil', market: null }];
    const apply = v => {
      update(c => ({ ...c, print: { key: p.key, id: p.id, setCode: p.setCode, number: p.number, image: p.image, treat: p.treat || [], finish: v.finish, finishLabel: v.label, price: v.market ?? null } }));
      picking = false; draw();
      toast(`${name}: ${p.setCode} ${p.number}${v.finish !== 'nonfoil' ? ' ' + v.label.toLowerCase() : ''}`);
    };
    if (vs.length === 1) return apply(vs[0]);
    const f = modal(`<h3>Which finish? <button class="btn sm" data-close>Cancel</button></h3>
      <div class="pills" style="margin-top:4px">${vs.map((v, i) => `<button type="button" data-v="${i}">${esc(v.label)}${v.market != null ? `<small>${money(v.market)}</small>` : ''}</button>`).join('')}</div>`);
    f.el.onclick = e => { const b = e.target.closest('[data-v]'); if (b) { f.close(); apply(vs[+b.dataset.v]); } };
  };

  root.onclick = e => {
    const t = e.target;
    if (t.closest('#dc-pick')) { picking = !picking; return draw(); }
    const pf = t.closest('[data-pf]');
    if (pf) { pickFilter = pf.dataset.pf; return draw(); }
    const pk = t.closest('[data-pk]');
    if (pk) { const p = prints.find(x => x.key === pk.dataset.pk); if (p) chooseFinish(p); return; }
    if (t.closest('#dc-default')) { update(c => { delete c.print; return c; }); picking = false; return draw(); }
    if (t.closest('#dc-grow')) { large = true; return draw(); }
    if (t.closest('#dc-big')) { large = false; return draw(); }
    const tag = t.closest('[data-tag]');
    if (tag) {
      const v = tag.dataset.tag;
      update(c => { const s = new Set(c.tags || []); s.has(v) ? s.delete(v) : s.add(v); c.tags = [...s]; return c; });
      return draw();
    }
    if (t.closest('#dc-addtag')) { newTag = true; draw(); root.querySelector('#dc-tagname')?.focus(); return; }
    if (t.closest('#dc-tomaybe') || t.closest('#dc-todeck')) {
      const to = t.closest('#dc-tomaybe') ? 'maybe' : 'main';
      const cur = deck();
      const cards = cur.cards.filter(c => !same(c));
      const moving = entry();
      const ex = cards.find(c => c.name === name && (c.board || 'main') === to);
      if (ex) ex.qty += moving.qty || 1; else cards.push({ ...moving, board: to });
      save({ ...cur, cards });
      m.close();
      toast(to === 'maybe' ? `Moved ${name} to the maybeboard` : `Moved ${name} into the deck`);
      return;
    }
    if (t.closest('#dc-cmd')) {
      const cur = deck(), cmds = commanders(cur);
      const done = mode => { save(setCommander(deck(), name, { from: board, mode })); m.close(); toast(mode === 'partner' ? `${name} is now a second commander` : `${name} is now the commander`); };
      if (!cmds.length) return done('replace');
      const q = modal(`<h3>Make ${esc(name)} the commander?</h3>
        <p class="muted" style="margin-top:0">This deck already has ${cmds.map(c => esc(c.name)).join(' and ')}.</p>
        <div class="col" style="display:flex;flex-direction:column;gap:8px">
          <button class="btn primary block" data-m="replace">Replace${cmds.length === 1 ? ` ${esc(cmds[0].name)}` : ''} <span class="small">(moves into the deck)</span></button>
          ${cmds.length < 2 ? '<button class="btn block" data-m="partner">Add as a second commander <span class="small">(Partner, Background)</span></button>' : ''}
          <button class="btn block" data-close>Cancel</button></div>`);
      q.el.addEventListener('click', ev => { const b = ev.target.closest('[data-m]'); if (b) { q.close(); done(b.dataset.m); } });
      return;
    }
    if (t.closest('#dc-uncmd')) {
      save(unsetCommander(deck(), name)); m.close(); toast(`${name} moved into the deck`);
      return;
    }
    if (t.closest('#dc-rm')) {
      const cur = deck();
      const removed = cur.cards.filter(same);
      const left = cur.cards.filter(c => !same(c));
      save({ ...cur, cards: left, ...(board === 'commander' ? { commander: left.find(c => c.board === 'commander')?.name || '' } : {}) });
      m.close();
      toast(`Removed ${name}`, { action: { label: 'Undo', run: () => { const now = deck(); save({ ...now, cards: [...now.cards, ...removed] }); } } });
    }
  };
  root.onsubmit = e => {
    if (e.target.id !== 'dc-newtag') return;
    e.preventDefault();
    const v = root.querySelector('#dc-tagname').value.trim().replace(/\s+/g, ' ');
    newTag = false;
    if (v) update(c => ({ ...c, tags: [...new Set([...(c.tags || []), v])] }));
    draw();
  };
  draw();
}

// Your copies vs the decks that use this card.
function usageHtml(d, name) {
  if (isBasic(name) || String(d.id || '').startsWith('preview')) return '';
  const owned = ownedIndex(d.game).get(norm(name)) || 0;
  const use = deckUsage(d.game).get(norm(name)) || [];
  const others = use.filter(x => x.id !== d.id);
  if (!others.length) return '';
  const need = use.reduce((t, x) => t + x.qty, 0);
  const short = owned < need;
  return `<div class="dc-usage${short ? ' short' : ''}">
    <b>${short ? `Shared: you own ${owned}, your decks use ${need}` : `You own ${owned}, enough for every deck`}</b>
    <div class="small">Also in ${others.map(x => `<a href="#/deck/${encodeURIComponent(x.id)}" data-close>${esc(x.name)}</a>${x.qty > 1 ? ` (${x.qty})` : ''}`).join(', ')}</div>
    ${short ? '<div class="small muted">Move the card between decks when you play, or pick up another copy.</div>' : ''}</div>`;
}
