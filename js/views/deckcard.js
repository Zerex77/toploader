// One card in a deck: choose the exact printing and finish (Magic), tag it, move or remove it.
import { esc, money, modal, toast } from '../ui.js';
import { showcase, scStat, scBtn, ICONS } from '../showcase.js';
import { manaHtml } from '../mana.js';
import { mtgCollection, mtgPrintings } from '../api/mtg.js';
import { card as cachedCard } from '../store.js';
import { norm, isBasic, deckUsage, ownedIndex } from '../decklist.js';
import { setCommander, unsetCommander, commanders, basicImage } from '../deckops.js';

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

export function openDeckCard({ deck, save, name, board, from = null, list = null, fromFor = null }) {
  const isMtg = deck().game === 'mtg';
  const items = list?.length ? list : [{ name, board }];
  const start = Math.max(0, items.findIndex(x => x.name === name && (x.board || 'main') === board));
  let prints = null, printsFor = null, picking = false, pickFilter = 'All', newTag = false, showRules = false;

  // The line this sheet edits right now (the user can swipe to other cards).
  const cur = () => api.item();
  const same = it => c => c.name === it.name && (c.board || 'main') === (it.board || 'main');
  const entry = it => deck().cards.find(same(it)) || { name: it.name, board: it.board, tags: [] };
  const update = fn => { const it = cur(), d = deck(); save({ ...d, cards: d.cards.map(c => (same(it)(c) ? fn({ ...c }) : c)) }); api.redraw(); };

  const render = it => {
    const d = deck(), c = entry(it), nm = it.name, bd = it.board || 'main';
    const info = d.priced?.[norm(nm)] || {};
    const full = info.key ? cachedCard(info.key) : null;
    const img = c.print?.image || info.image || (isBasic(nm) ? basicImage(nm) : null);
    const imgL = c.print?.image || info.imageLarge || info.image || img;
    const unit = c.print?.price ?? info.price;
    const owned = ownedIndex(d.game).get(norm(nm)) || 0;
    const tags = deckTags(d);
    const mine = new Set(c.tags || []);
    const foil = /foil|etched/i.test(c.print?.finish || '') && c.print?.finish !== 'nonfoil';
    const where = bd === 'commander' ? '<span class="sc-badge gold">★ Commander</span>' : bd === 'maybe' ? '<span class="sc-badge">Maybeboard</span>' : `<span class="sc-badge">${c.qty > 1 ? `${c.qty} copies` : 'In the deck'}</span>`;
    const need = !isBasic(nm) && owned < (c.qty || 1) && bd !== 'maybe';
    const acts = [
      isMtg ? scBtn('print', picking ? 'Done' : 'Printing', ICONS.print, picking ? 'on' : '') : '',
      bd === 'maybe' ? scBtn('todeck', 'Into deck', ICONS.todeck) : bd !== 'commander' ? scBtn('tomaybe', 'Maybe', ICONS.maybe) : '',
      isMtg && bd === 'main' && !isBasic(nm) ? scBtn('cmd', 'Commander', ICONS.crown) : '',
      bd === 'commander' ? scBtn('uncmd', 'Not commander', ICONS.crown, 'on') : '',
      info.key || c.print?.key ? scBtn('details', 'Details', ICONS.info) : '',
      scBtn('rm', 'Remove', ICONS.trash, 'danger'),
    ].filter(Boolean).join('');
    const rules = full?.oracle || '';
    return {
      name: nm, img, imgL, foil,
      html: `<div class="sc-head"><div class="grow"><h2 class="sc-name">${esc(nm)}</h2>
          <div class="sc-sub">${esc(full?.type || info.t || (isBasic(nm) ? 'Basic Land' : ''))}</div></div>
          ${isMtg ? `<span class="sc-mana">${manaHtml(full?.manaCost || info.mc, info.cmc, /Land/.test(info.t || ''))}</span>` : ''}</div>
        <div class="sc-badges">${where}${need ? '<span class="sc-badge warn">Need it</span>' : ''}${mine.size ? [...mine].map(t => `<span class="sc-badge tag">${esc(t)}</span>`).join('') : ''}</div>
        <div class="sc-stats">
          ${scStat('Price', unit != null ? money(unit) : '—', c.print ? esc(c.print.finishLabel || 'Non-foil') : 'cheapest')}
          ${scStat('You own', isBasic(nm) ? '∞' : String(owned), isBasic(nm) ? 'basic land' : owned ? 'any printing' : 'not yet')}
          ${isMtg ? scStat('Printing', c.print ? `${esc(c.print.setCode)} ${esc(c.print.number)}` : 'Any', c.print ? esc((c.print.treat || [])[0] || '') : 'cheapest') : ''}
        </div>
        <div class="sc-acts">${acts}</div>
        ${picking ? `<div class="sc-sec">${printPicker(c)}</div>` : ''}
        ${usageHtml(d, nm)}
        <div class="sc-sec"><h4>Tags</h4>
          <div class="dc-tags">${tags.map(t => `<button type="button" class="dc-tag${mine.has(t) ? ' on' : ''}" data-tag="${esc(t)}" aria-pressed="${mine.has(t)}">${esc(t)}</button>`).join('')}
          ${newTag ? '<form id="dc-newtag" class="dc-newtag"><input id="dc-tagname" maxlength="24" placeholder="Tag name" autocomplete="off"><button class="btn sm primary">Add</button></form>' : '<button type="button" class="dc-tag add" id="dc-addtag">+ New tag</button>'}</div></div>
        ${rules ? `<div class="sc-sec"><h4>Rules text</h4><div class="sc-rules">${esc(rules).replace(/\n/g, '<br>')}</div></div>` : ''}`,
    };
  };

  const printPicker = c => {
    if (printsFor !== c.name) { prints = null; loadPrints(c.name); }
    if (!prints) return '<div class="skeleton" style="height:140px"></div>';
    if (!prints.length) return '<p class="small muted">Couldn\'t load printings right now.</p>';
    const tags = new Map();
    for (const p of prints) for (const t of p.treat || []) tags.set(t, (tags.get(t) || 0) + 1);
    const chips = [['All', prints.length], ...[...tags.entries()].sort((a, b) => b[1] - a[1])];
    const list = prints.filter(p => pickFilter === 'All' || (p.treat || []).includes(pickFilter));
    return `<h4>Choose a printing</h4>${chips.length > 1 ? `<div class="pills pr-chips dc-chips">${chips.map(([k, n]) => `<button type="button" class="${k === pickFilter ? 'on' : ''}" data-pf="${esc(k)}">${esc(k)}<small>${n}</small></button>`).join('')}</div>` : ''}
      <div class="dc-prints">${list.slice(0, 60).map(p => `<button type="button" class="pr-tile${c.print?.key === p.key ? ' here' : ''}" data-pk="${esc(p.key)}">
        <span class="btile pr none">${p.image ? `<img loading="lazy" src="${esc(p.image)}" alt="">` : ''}</span>
        <span class="pr-meta"><b>${esc(p.setCode)} · ${esc(p.number)}</b><i>${esc((p.treat || [])[0] || (p.released || '').slice(0, 4))}</i></span></button>`).join('')}</div>
      ${c.print ? '<button class="btn sm" id="dc-default" style="margin-top:8px">Use cheapest printing</button>' : ''}`;
  };
  let loading = null;
  const loadPrints = nm => {
    if (loading === nm) return;
    loading = nm;
    (async () => {
      let ps; try { ps = await mtgPrintings(await oracleIdFor(deck(), nm)); } catch { ps = []; }
      loading = null;
      if (cur()?.name !== nm) return;
      prints = ps; printsFor = nm; api.redraw();
    })();
  };

  const chooseFinish = p => {
    const vs = (p.variants || []).length ? p.variants : [{ finish: 'nonfoil', label: 'Non-foil', market: null }];
    const nm = cur().name;
    const apply = v => {
      update(c => ({ ...c, print: { key: p.key, id: p.id, setCode: p.setCode, number: p.number, image: p.image, treat: p.treat || [], finish: v.finish, finishLabel: v.label, price: v.market ?? null } }));
      picking = false; api.redraw();
      toast(`${nm}: ${p.setCode} ${p.number}${v.finish !== 'nonfoil' ? ' ' + v.label.toLowerCase() : ''}`);
    };
    if (vs.length === 1) return apply(vs[0]);
    const f = modal(`<h3>Which finish? <button class="btn sm" data-close>Cancel</button></h3>
      <div class="pills" style="margin-top:4px">${vs.map((v, i) => `<button type="button" data-v="${i}">${esc(v.label)}${v.market != null ? `<small>${money(v.market)}</small>` : ''}</button>`).join('')}</div>`);
    f.el.onclick = e => { const b = e.target.closest('[data-v]'); if (b) { f.close(); apply(vs[+b.dataset.v]); } };
  };

  const onClick = e => {
    const t = e.target;
    const it = cur(), nm = it.name, bd = it.board || 'main';
    const act = t.closest('[data-act]')?.dataset.act;
    if (act === 'print') { picking = !picking; return api.redraw(); }
    const pf = t.closest('[data-pf]');
    if (pf) { pickFilter = pf.dataset.pf; return api.redraw(); }
    const pk = t.closest('[data-pk]');
    if (pk) { const p = prints.find(x => x.key === pk.dataset.pk); if (p) chooseFinish(p); return; }
    if (t.closest('#dc-default')) { picking = false; return update(c => { delete c.print; return c; }); }
    const tag = t.closest('[data-tag]');
    if (tag) {
      const v = tag.dataset.tag;
      return update(c => { const s2 = new Set(c.tags || []); s2.has(v) ? s2.delete(v) : s2.add(v); c.tags = [...s2]; return c; });
    }
    if (t.closest('#dc-addtag')) { newTag = true; api.redraw(); api.body.querySelector('#dc-tagname')?.focus(); return; }
    if (act === 'details') {
      const d = deck(), c = entry(it), key = c.print?.key || d.priced?.[norm(nm)]?.key;
      api.close(); location.hash = '#/card/' + encodeURIComponent(key);
      return;
    }
    if (act === 'tomaybe' || act === 'todeck') {
      const to = act === 'tomaybe' ? 'maybe' : 'main';
      const d = deck();
      const cards = d.cards.filter(c => !same(it)(c));
      const moving = entry(it);
      const ex = cards.find(c => c.name === nm && (c.board || 'main') === to);
      if (ex) ex.qty += moving.qty || 1; else cards.push({ ...moving, board: to });
      save({ ...d, cards });
      api.close();
      toast(to === 'maybe' ? `Moved ${nm} to the maybeboard` : `Moved ${nm} into the deck`);
      return;
    }
    if (act === 'cmd') {
      const cmds = commanders(deck());
      const done = mode => { save(setCommander(deck(), nm, { from: bd, mode })); api.close(); toast(mode === 'partner' ? `${nm} is now a second commander` : `${nm} is now the commander`); };
      if (!cmds.length) return done('replace');
      const q = modal(`<h3>Make ${esc(nm)} the commander?</h3>
        <p class="muted" style="margin-top:0">This deck already has ${cmds.map(c => esc(c.name)).join(' and ')}.</p>
        <div class="col" style="display:flex;flex-direction:column;gap:8px">
          <button class="btn primary block" data-m="replace">Replace${cmds.length === 1 ? ` ${esc(cmds[0].name)}` : ''} <span class="small">(moves into the deck)</span></button>
          ${cmds.length < 2 ? '<button class="btn block" data-m="partner">Add as a second commander <span class="small">(Partner, Background)</span></button>' : ''}
          <button class="btn block" data-close>Cancel</button></div>`);
      q.el.addEventListener('click', ev => { const b = ev.target.closest('[data-m]'); if (b) { q.close(); done(b.dataset.m); } });
      return;
    }
    if (act === 'uncmd') { save(unsetCommander(deck(), nm)); api.close(); toast(`${nm} moved into the deck`); return; }
    if (act === 'rm') {
      const d = deck();
      const removed = d.cards.filter(same(it));
      const left = d.cards.filter(c => !same(it)(c));
      save({ ...d, cards: left, ...(bd === 'commander' ? { commander: left.find(c => c.board === 'commander')?.name || '' } : {}) });
      api.close();
      toast(`Removed ${nm}`, { action: { label: 'Undo', run: () => { const now = deck(); save({ ...now, cards: [...now.cards, ...removed] }); } } });
    }
  };
  const onSubmit = e => {
    if (e.target.id !== 'dc-newtag') return;
    e.preventDefault();
    const v = api.body.querySelector('#dc-tagname').value.trim().replace(/\s+/g, ' ');
    newTag = false;
    if (v) update(c => ({ ...c, tags: [...new Set([...(c.tags || []), v])] })); else api.redraw();
  };
  // Swiping to another card closes the printing picker and the new-tag box.
  let shownName = null;
  const renderFor = it => { if (shownName !== null && shownName !== it.name) { picking = false; newTag = false; } shownName = it.name; return render(it); };
  const api = showcase({ items, index: start, from, fromFor, render: renderFor, onClick, onSubmit });
  return api;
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
  return `<div class="sc-sec dc-usage${short ? ' short' : ''}">
    <b>${short ? `Shared: you own ${owned}, your decks use ${need}` : `You own ${owned}, enough for every deck`}</b>
    <div class="small">Also in ${others.map(x => `<a href="#/deck/${encodeURIComponent(x.id)}" data-close>${esc(x.name)}</a>${x.qty > 1 ? ` (${x.qty})` : ''}`).join(', ')}</div>
    ${short ? '<div class="small muted">Move the card between decks when you play, or pick up another copy.</div>' : ''}</div>`;
}
