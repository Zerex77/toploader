// Shared sheets: search for a card, add it to the collection, edit an owned item.
import { esc, money, modal, toast, debounce, searchIcon, gameChip, confirmBox } from '../ui.js';
import { addItem, putRecord, deleteRecord, items, priceFor, cacheCard, card as cachedCard } from '../store.js';
import { searchCards, finishLabel } from '../api/cards.js';

const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];
const GRADES = ['', 'PSA 10', 'PSA 9', 'PSA 8', 'PSA 7', 'BGS 10', 'BGS 9.5', 'BGS 9', 'CGC 10', 'CGC 9.5', 'CGC 9', 'TAG 10', 'SGC 10', 'Other'];

export const binders = () => [...new Set(items().map(i => i.binder).filter(Boolean))].sort();

export function resultRow(c) {
  const p = c.variants?.find(v => v.market != null);
  return `<div class="li" data-key="${esc(c.key)}">
    <img class="thumb" loading="lazy" src="${esc(c.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(c.name)}</div>
      <div class="s">${esc(c.set || '')} · #${esc(c.number || '')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</div></div>
    <div class="v">${p ? money(p.market) : '<span class="muted">—</span>'}<small>${c.game === 'pokemon' ? 'Pokémon' : 'MTG'}</small></div>
  </div>`;
}

export function openSearch({ game = 'all', initial = '', title = 'Add a card', onPick } = {}) {
  let results = [];
  const m = modal(`<h3>${esc(title)} <button class="btn sm" data-close>Close</button></h3>
    <div class="seg" id="s-game" style="margin-bottom:10px">
      ${['all', 'pokemon', 'mtg'].map(g => `<button data-g="${g}" class="${g === game ? 'on' : ''}">${{ all: 'All', pokemon: 'Pokémon', mtg: 'MTG' }[g]}</button>`).join('')}
    </div>
    <div class="search">${searchIcon}<input class="input" id="s-q" placeholder="Name, or name + number (e.g. Charizard ex 199)" autocomplete="off" value="${esc(initial)}"></div>
    <p class="small muted" style="margin:8px 2px">MTG also accepts Scryfall syntax, like <code>e:mkm r:mythic</code>.</p>
    <div class="list" id="s-res"></div>`);
  const input = m.el.querySelector('#s-q');
  const out = m.el.querySelector('#s-res');
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) { out.innerHTML = ''; return; }
    out.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
    try {
      results = await searchCards(q, game);
      if (input.value.trim() !== q) return;
      out.innerHTML = results.length ? results.map(resultRow).join('') : '<div class="empty"><b>No matches</b>Check the spelling, or try fewer words.</div>';
    } catch (e) {
      out.innerHTML = `<div class="empty"><b>Search failed</b>${esc(e.message)}</div>`;
    }
  }, 380);
  input.addEventListener('input', run);
  m.el.querySelector('#s-game').addEventListener('click', e => {
    const b = e.target.closest('button[data-g]');
    if (!b) return;
    game = b.dataset.g;
    m.el.querySelectorAll('#s-game button').forEach(x => x.classList.toggle('on', x === b));
    run();
  });
  out.addEventListener('click', e => {
    const row = e.target.closest('[data-key]');
    if (!row) return;
    const c = results.find(r => r.key === row.dataset.key);
    m.close();
    (onPick || (card => openAddSheet(card)))(c);
  });
  setTimeout(() => input.focus(), 50);
  if (initial) run();
  return m;
}

function itemForm(c, it = {}) {
  const variants = c.variants?.length ? c.variants : [{ finish: it.finish || 'normal', label: finishLabel(c.game, it.finish || 'normal'), market: null }];
  const finish = it.finish || variants.find(v => v.market != null)?.finish || variants[0].finish;
  return `
    <div class="row" style="align-items:flex-start;gap:14px">
      <img src="${esc(c.image || it.image || '')}" alt="" style="width:110px;border-radius:8px">
      <div class="grow">
        <div style="font-weight:800;font-size:16px">${esc(c.name)}</div>
        <div class="small muted">${esc(c.set || '')} · #${esc(c.number || '')}</div>
        <div style="margin-top:6px">${gameChip(c.game)}</div>
        <div style="margin-top:10px;font-size:22px;font-weight:800" id="f-price">${money(priceFor(c, finish))}</div>
        <div class="small muted">market price for selected finish</div>
      </div>
    </div>
    <div class="two">
      <label class="field"><span>Finish</span><select class="input" id="f-finish">
        ${variants.map(v => `<option value="${esc(v.finish)}" ${v.finish === finish ? 'selected' : ''}>${esc(v.label || finishLabel(c.game, v.finish))}${v.market != null ? ' — ' + money(v.market) : ''}</option>`).join('')}
      </select></label>
      <label class="field"><span>Quantity</span><input class="input" id="f-qty" type="number" min="1" inputmode="numeric" value="${it.qty || 1}"></label>
      <label class="field"><span>Condition</span><select class="input" id="f-cond">${CONDITIONS.map(x => `<option ${x === (it.condition || 'NM') ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="field"><span>Graded</span><select class="input" id="f-grade">${GRADES.map(g => `<option value="${g}" ${g === (it.grade || '') ? 'selected' : ''}>${g || 'Raw (ungraded)'}</option>`).join('')}</select></label>
      <label class="field"><span>Price paid (each)</span><input class="input" id="f-paid" type="number" step="0.01" inputmode="decimal" placeholder="optional" value="${it.paid ?? ''}"></label>
      <label class="field"><span>My value (each)</span><input class="input" id="f-value" type="number" step="0.01" inputmode="decimal" placeholder="use market" value="${it.value ?? ''}"></label>
    </div>
    <p class="small muted" id="f-grade-note" style="margin:-4px 2px 6px">Market prices are for raw cards. For a graded slab, enter its value from recent sold listings.</p>
    <label class="field"><span>Binder / collection</span><input class="input" id="f-binder" list="binder-list" placeholder="e.g. Trade binder, 151 master set" value="${esc(it.binder || '')}">
      <datalist id="binder-list">${binders().map(b => `<option value="${esc(b)}">`).join('')}</datalist></label>
    <label class="field"><span>Notes</span><input class="input" id="f-notes" value="${esc(it.notes || '')}"></label>`;
}

function readForm(el) {
  const v = id => el.querySelector(id).value;
  const numOrNull = s => (s === '' ? null : Number(s));
  return {
    finish: v('#f-finish'), qty: Math.max(1, parseInt(v('#f-qty'), 10) || 1), condition: v('#f-cond'),
    grade: v('#f-grade'), paid: numOrNull(v('#f-paid')), value: numOrNull(v('#f-value')),
    binder: v('#f-binder').trim(), notes: v('#f-notes').trim(),
  };
}

function wireForm(el, c) {
  const upd = () => {
    const f = el.querySelector('#f-finish').value;
    el.querySelector('#f-price').textContent = money(priceFor(c, f));
    el.querySelector('#f-grade-note').style.display = el.querySelector('#f-grade').value ? '' : 'none';
  };
  el.querySelector('#f-finish').addEventListener('change', upd);
  el.querySelector('#f-grade').addEventListener('change', upd);
  upd();
}

export function openAddSheet(c, { onDone, defaults = {} } = {}) {
  const m = modal(`<h3>Add to collection <button class="btn sm" data-close>Cancel</button></h3>
    ${itemForm(c, defaults)}
    <button class="btn primary block" id="f-save" style="margin-top:8px">Add card</button>`);
  wireForm(m.el, c);
  m.el.querySelector('#f-save').addEventListener('click', () => {
    addItem(c, readForm(m.el));
    toast(`Added ${c.name}`);
    m.close();
    onDone?.(c);
  });
  return m;
}

export function openEditItem(item) {
  const c = cachedCard(item.key) || { ...item, key: item.key, game: item.game, variants: [] };
  const m = modal(`<h3>Edit card <button class="btn sm" data-close>Cancel</button></h3>
    ${itemForm(c, item)}
    <div class="row" style="margin-top:8px"><button class="btn danger" id="f-del">Remove</button><span class="spacer"></span><button class="btn primary" id="f-save">Save</button></div>`);
  wireForm(m.el, c);
  m.el.querySelector('#f-save').addEventListener('click', () => {
    putRecord('item', { ...item, ...readForm(m.el) }, item.id);
    toast('Saved');
    m.close();
  });
  m.el.querySelector('#f-del').addEventListener('click', async () => {
    m.close();
    if (await confirmBox(`Remove ${item.name} from your collection?`, 'Remove')) { deleteRecord(item.id); toast('Removed'); }
  });
}

export { cacheCard };
