// Shared sheets: search for a card, add it to the collection, edit an owned item.
import { flyToCollection } from '../motion.js';
import { esc, money, modal, toast, debounce, searchIcon, gameChip, confirmBox } from '../ui.js';
import { addItem, putRecord, deleteRecord, restoreRecord, items, priceFor, condPrice, cacheCard, card as cachedCard, defaultFinish, state, save } from '../store.js';
import { searchCards, finishLabel } from '../api/cards.js';

const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];
export const LANGS = [['', 'English'], ['ja', 'Japanese'], ['zh', 'Chinese'], ['ko', 'Korean'], ['de', 'German'], ['fr', 'French'], ['it', 'Italian'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['ru', 'Russian']];
const GRADES = ['', 'PSA 10', 'PSA 9', 'PSA 8', 'PSA 7', 'BGS 10', 'BGS 9.5', 'BGS 9', 'CGC 10', 'CGC 9.5', 'CGC 9', 'TAG 10', 'SGC 10', 'Other'];

export const binders = () => [...new Set(items().map(i => i.binder).filter(Boolean))].sort();

const ownedQty = key => items().filter(i => i.key === key).reduce((n, i) => n + (i.qty || 1), 0);

export function resultRow(c, { quick = false } = {}) {
  const p = priceFor(c, defaultFinish(c));
  const own = ownedQty(c.key);
  return `<div class="li" data-key="${esc(c.key)}">
    <img class="thumb" loading="lazy" src="${esc(c.image || '')}" alt="">
    <div class="grow"><div class="t">${esc(c.name)}${own ? ` <span class="owned-badge">You have ${own}</span>` : ''}</div>
      <div class="s">${esc(c.set || '')} · #${esc(c.number || '')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</div></div>
    <div class="v">${p != null ? money(p) : '<span class="muted">—</span>'}<small>${c.game === 'pokemon' ? 'Pokémon' : 'MTG'}</small></div>
    ${quick ? `<button class="qa" data-qa="${esc(c.key)}" aria-label="Add ${esc(c.name)} now">+</button>` : ''}
  </div>`;
}

// One tap: add 1 copy with the usual finish and your last-used condition/binder. Undo puts things back.
export function quickAdd(c, from) {
  const last = state.settings.lastAdd || {};
  const before = items().find(i => i.key === c.key && i.finish === defaultFinish(c) && (i.condition || 'NM') === (last.condition || 'NM') && !i.grade && (i.binder || '') === (last.binder || ''));
  const prev = before ? { ...before } : null;
  const rec = addItem(c, { qty: 1, condition: last.condition || 'NM', binder: last.binder || '' });
  navigator.vibrate?.(15);
  flyToCollection((from || document.activeElement)?.closest?.('.li, .tile, .mv')?.querySelector('img'));
  toast(`Added ${c.name}`, { action: { label: 'Undo', run: () => (prev ? putRecord('item', prev, prev.id) : deleteRecord(rec.id)) } });
}

// The one place to start adding cards: camera, search, or another app's export.
export function openAddMenu() {
  const ic = d => `<span class="ic"><svg viewBox="0 0 24 24">${d}</svg></span>`;
  const m = modal(`<h3>Add cards <button class="btn sm" data-close>Close</button></h3>
    <div class="start">
      <a class="first" href="#/scan" data-close>${ic('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><rect x="9" y="7.5" width="6" height="9"/>')}<span><b>Scan with camera</b><small>One card, or a whole pile in a row.</small></span><span class="chev">›</span></a>
      <button id="am-search">${ic('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>')}<span><b>Search by name</b><small>Find any card and tap + to add it.</small></span><span class="chev">›</span></button>
      <button id="am-import">${ic('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>')}<span><b>Import from another app</b><small>Collectr, TCGplayer, ManaBox, Moxfield, or a pasted list.</small></span><span class="chev">›</span></button>
    </div>`);
  m.el.querySelector('#am-search').onclick = () => { m.close(); setTimeout(() => openSearch(), 200); };
  m.el.querySelector('#am-import').onclick = async () => { m.close(); (await import('./import.js')).openImport(); };
  return m;
}

export function openSearch({ game = 'all', initial = '', title = 'Add a card', onPick } = {}) {
  let results = [];
  const m = modal(`<h3>${esc(title)} <button class="btn sm" data-close>Close</button></h3>
    <div class="seg" id="s-game" style="margin-bottom:10px">
      ${['all', 'pokemon', 'mtg'].map(g => `<button data-g="${g}" class="${g === game ? 'on' : ''}">${{ all: 'All', pokemon: 'Pokémon', mtg: 'MTG' }[g]}</button>`).join('')}
    </div>
    <div class="search">${searchIcon}<input class="input" type="search" id="s-q" placeholder="Card name, e.g. Charizard ex 199" autocomplete="off" enterkeyhint="search" value="${esc(initial)}" aria-label="Search all cards"></div>
    ${onPick ? '' : '<p class="small muted" style="margin:8px 2px 0">Tap <b>+</b> to add one copy instantly, or tap the card to choose finish, condition and quantity.</p>'}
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
      out.innerHTML = results.length ? results.map(c => resultRow(c, { quick: !onPick })).join('') : '<div class="empty"><b>No matches</b>Check the spelling, or try fewer words. Adding the card number helps (e.g. "Pikachu 25").</div>';
    } catch (e) {
      out.innerHTML = `<div class="empty"><b>Search isn't working right now</b>Check your connection and try again.</div>`;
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
    const qa = e.target.closest('[data-qa]');
    if (qa) {
      e.stopPropagation();
      const c = results.find(r => r.key === qa.dataset.qa);
      quickAdd(c, qa);
      qa.classList.add('done'); qa.textContent = '✓';
      const t = qa.closest('.li').querySelector('.t');
      const own = ownedQty(c.key);
      t.innerHTML = `${esc(c.name)} <span class="owned-badge">You have ${own}</span>`;
      return;
    }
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

const COND_NAMES = { NM: 'Near Mint', LP: 'Lightly Played', MP: 'Moderately Played', HP: 'Heavily Played', DMG: 'Damaged' };

function itemForm(c, it = {}) {
  const variants = c.variants?.length ? c.variants : [{ finish: it.finish || 'normal', label: finishLabel(c.game, it.finish || 'normal'), market: null }];
  const finish = it.finish || defaultFinish(c) || variants[0].finish;
  const cond = it.condition || 'NM';
  const extra = !!(it.grade || it.paid != null || it.value != null || it.notes || (it.id && it.binder) || it.lang || it.signed || it.altered);
  return `
    <div class="row" style="align-items:center;gap:14px">
      <img src="${esc(c.image || it.image || '')}" alt="" style="width:84px;border-radius:6px">
      <div class="grow">
        <div style="font-weight:600;font-size:17px">${esc(c.name)}</div>
        <div class="small muted">${esc(c.set || '')} · #${esc(c.number || '')}</div>
        <div class="mono" style="margin-top:8px;font-size:22px;font-weight:600" id="f-price">${money(condPrice(priceFor(c, finish), cond))}</div>
        <div class="small muted" id="f-price-note">Market price${variants.length > 1 ? ' for this finish' : ''}</div>
      </div>
    </div>
    <input type="hidden" id="f-finish" value="${esc(finish)}">
    ${variants.length > 1 ? `<div class="field"><span>Finish</span><div class="pills" id="f-finish-pills" role="radiogroup" aria-label="Finish">
      ${variants.map(v => `<button type="button" role="radio" aria-checked="${v.finish === finish}" class="${v.finish === finish ? 'on' : ''}" data-f="${esc(v.finish)}">${esc(v.label || finishLabel(c.game, v.finish))}${v.market != null ? `<small>${money(v.market)}</small>` : ''}</button>`).join('')}
    </div></div>` : ''}
    <div class="two">
      <div class="field"><span>Quantity</span><div class="stepper"><button type="button" id="f-minus" aria-label="One less">−</button><input class="input mono" id="f-qty" type="number" min="1" inputmode="numeric" value="${it.qty || 1}" aria-label="Quantity"><button type="button" id="f-plus" aria-label="One more">+</button></div></div>
      <div class="field"><span>Condition</span><input type="hidden" id="f-cond" value="${cond}"><div class="pills tight" id="f-cond-pills" role="radiogroup" aria-label="Condition">
        ${CONDITIONS.map(x => `<button type="button" role="radio" aria-checked="${x === cond}" class="${x === cond ? 'on' : ''}" data-c="${x}" title="${COND_NAMES[x]}">${x}</button>`).join('')}</div></div>
    </div>
    <label class="switch-row trade-row"><span><b>For trade</b><small>Shows on your trade list for friends</small></span><input type="checkbox" id="f-trade" ${it.trade ? 'checked' : ''}><i aria-hidden="true"></i></label>
    <details class="more" ${extra ? 'open' : ''}><summary>More details <span class="muted">grade, language, price paid, binder, notes</span></summary>
      <div class="two">
        <label class="field"><span>Graded</span><select class="input" id="f-grade">${GRADES.map(g => `<option value="${g}" ${g === (it.grade || '') ? 'selected' : ''}>${g || 'Raw (ungraded)'}</option>`).join('')}</select></label>
        <label class="field"><span>Price paid (each)</span><input class="input" id="f-paid" type="number" step="0.01" inputmode="decimal" placeholder="Optional" value="${it.paid ?? ''}"></label>
      </div>
      <label class="field" id="f-value-f"><span>Its value (each)</span><input class="input" id="f-value" type="number" step="0.01" inputmode="decimal" placeholder="Leave blank to use market price" value="${it.value ?? ''}"></label>
      <p class="small muted" id="f-grade-note" style="margin:-4px 2px 8px">Market prices are for raw cards, so enter what this slab sells for.</p>
      <label class="field"><span>Binder</span><input class="input" id="f-binder" list="binder-list" placeholder="e.g. Trade binder" value="${esc(it.binder ?? (it.id ? '' : (state.settings.lastAdd?.binder || '')))}">
        <datalist id="binder-list">${binders().map(b => `<option value="${esc(b)}">`).join('')}</datalist></label>
      <div class="two">
        <label class="field"><span>Language</span><select class="input" id="f-lang">${LANGS.map(([k, l]) => `<option value="${k}" ${k === (it.lang || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="field"><span>Special</span><div class="pills tight" id="f-special">
          <button type="button" data-s="signed" aria-pressed="${!!it.signed}" class="${it.signed ? 'on' : ''}">Signed</button>
          <button type="button" data-s="altered" aria-pressed="${!!it.altered}" class="${it.altered ? 'on' : ''}">Altered</button></div></div>
      </div>
      <label class="field"><span>Notes</span><input class="input" id="f-notes" value="${esc(it.notes || '')}"></label>
    </details>`;
}

function readForm(el) {
  const v = id => el.querySelector(id).value;
  const numOrNull = s => (s === '' ? null : Number(s));
  return {
    finish: v('#f-finish'), qty: Math.max(1, parseInt(v('#f-qty'), 10) || 1), condition: v('#f-cond'),
    grade: v('#f-grade'), paid: numOrNull(v('#f-paid')), value: numOrNull(v('#f-value')),
    binder: v('#f-binder').trim(), notes: v('#f-notes').trim(),
    trade: el.querySelector('#f-trade').checked, lang: v('#f-lang'),
    signed: el.querySelector('[data-s="signed"]').classList.contains('on'), altered: el.querySelector('[data-s="altered"]').classList.contains('on'),
  };
}

function wireForm(el, c) {
  const upd = () => {
    const f = el.querySelector('#f-finish').value;
    const cond = el.querySelector('#f-cond').value || 'NM';
    const graded = !!el.querySelector('#f-grade').value;
    const nm = priceFor(c, f);
    el.querySelector('#f-price').textContent = money(graded ? nm : condPrice(nm, cond));
    el.querySelector('#f-price-note').textContent = graded || cond === 'NM' || nm == null
      ? `Market price${c.variants?.length > 1 ? ' for this finish' : ''}${graded ? ' (raw, near mint)' : ''}`
      : `Est. for ${COND_NAMES[cond]} · ${money(nm)} near mint`;
    el.querySelector('#f-grade-note').style.display = el.querySelector('#f-grade').value ? '' : 'none';
  };
  const pills = (box, input, attr) => box?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    el.querySelector(input).value = b.dataset[attr];
    box.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    upd();
  });
  el.querySelector('#f-special')?.addEventListener('click', e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  });
  pills(el.querySelector('#f-finish-pills'), '#f-finish', 'f');
  pills(el.querySelector('#f-cond-pills'), '#f-cond', 'c');
  const q = el.querySelector('#f-qty');
  el.querySelector('#f-minus').onclick = () => { q.value = Math.max(1, (parseInt(q.value, 10) || 1) - 1); };
  el.querySelector('#f-plus').onclick = () => { q.value = (parseInt(q.value, 10) || 1) + 1; };
  el.querySelector('#f-grade').addEventListener('change', upd);
  upd();
}

export function openAddSheet(c, { onDone, defaults = {} } = {}) {
  const m = modal(`<h3>Add to collection <button class="btn sm" data-close>Cancel</button></h3>
    ${itemForm(c, defaults)}
    <button class="btn primary block" id="f-save" style="margin-top:12px">Add to collection</button>`);
  wireForm(m.el, c);
  m.el.querySelector('#f-save').addEventListener('click', () => {
    const f = readForm(m.el);
    state.settings.lastAdd = { condition: f.condition, binder: f.binder }; save();
    const rec = addItem(c, f);
    toast(`Added ${f.qty > 1 ? f.qty + '× ' : ''}${c.name}`, { action: { label: 'View', run: () => { location.hash = '#/card/' + encodeURIComponent(c.key); } } });
    void rec;
    flyToCollection(m.el.querySelector('img'));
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
    deleteRecord(item.id);
    toast(`Removed ${item.name}`, { action: { label: 'Undo', run: () => restoreRecord(item.id) } });
  });
}

export { cacheCard };
