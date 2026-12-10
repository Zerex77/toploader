// Sealed product: booster boxes, ETBs, bundles, Commander precons. Values are yours to set
// (there's no free sealed price feed), with a quick link to check the going rate.
import { esc, money, modal, toast } from '../ui.js';
import { records, putRecord, deleteRecord, restoreRecord, state } from '../store.js';
import { binderNav } from './binder-nav.js';
import { gameOn } from '../config.js';

const TYPES = {
  mtg: ['Play booster box', 'Collector booster box', 'Bundle', 'Commander deck', 'Secret Lair', 'Booster pack', 'Prerelease kit', 'Other'],
  pokemon: ['Booster box', 'Elite Trainer Box', 'Booster bundle', 'Collection box', 'Tin', 'Booster pack', 'Blister', 'Other'],
};
export const sealedList = () => records('sealed').map(r => r.data).filter(x => gameOn(x.game));
export const sealedValue = () => sealedList().reduce((t, x) => t + (x.value ?? x.paid ?? 0) * (x.qty || 1), 0);

let root;
export function render(el) { root = el; draw(); }
export function refresh() { if (root?.isConnected) draw(); }

function draw() {
  const list = sealedList().sort((a, b) => ((b.value ?? 0) * (b.qty || 1)) - ((a.value ?? 0) * (a.qty || 1)));
  const value = list.reduce((t, x) => t + (x.value ?? x.paid ?? 0) * (x.qty || 1), 0);
  const cost = list.reduce((t, x) => t + (x.paid ?? 0) * (x.qty || 1), 0);
  const count = list.reduce((t, x) => t + (x.qty || 1), 0);
  root.innerHTML = `
    ${binderNav('sealed')}
    <header class="pg-head"><div><div class="pg-k">Boxes, packs and bundles</div><h1>Sealed</h1></div><div class="pg-acts"><button class="pg-ic primary" id="se-add" aria-label="Add sealed product"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button></div></header>
    <p class="sub">${count ? `${count} item${count === 1 ? '' : 's'} · ${money(value)}${cost ? ` · <span class="${value >= cost ? 'up' : 'down'}">${value >= cost ? '+' : '−'}${money(Math.abs(value - cost))} vs paid</span>` : ''}` : ''}</p>
    ${list.length ? `<div class="list">${list.map(x => `<button class="li se-row" data-id="${esc(x.id)}">
        <span class="se-ico ${x.game}" aria-hidden="true">${x.game === 'pokemon' ? 'PKM' : 'MTG'}</span>
        <div class="grow"><div class="t">${esc(x.name)}${x.qty > 1 ? ` <span class="muted">×${x.qty}</span>` : ''}</div>
          <div class="s">${esc(x.type || '')}${x.set ? ` · ${esc(x.set)}` : ''}${x.paid != null ? ` · paid ${money(x.paid)}` : ''}</div></div>
        <div class="v">${x.value != null ? money(x.value) : '<span class="muted small">No value</span>'}${x.qty > 1 && x.value != null ? `<small class="muted">${money(x.value * x.qty)} total</small>` : ''}</div></button>`).join('')}</div>
      <p class="small muted" style="margin-top:10px">Sealed values are what you enter. Tap an item to update it; “Check price” opens TCGplayer to see what it's going for.</p>`
    : '<div class="empty"><b>No sealed product yet</b>Track booster boxes, ETBs, bundles and precons you keep sealed, with what you paid and what they’re worth now.</div>'}`;
  root.querySelector('#se-add').onclick = () => openSealed();
  root.querySelectorAll('.se-row').forEach(r => r.onclick = () => openSealed(sealedList().find(x => x.id === r.dataset.id)));
}

const tcgSearch = (x) => `https://www.tcgplayer.com/search/${x.game === 'pokemon' ? 'pokemon' : 'magic'}/product?productLineName=${x.game === 'pokemon' ? 'pokemon' : 'magic'}&q=${encodeURIComponent(x.name || '')}&view=grid&ProductTypeName=Sealed+Products`;

function openSealed(it = null) {
  const game0 = it?.game || (state.settings.game === 'pokemon' || !gameOn('mtg') ? 'pokemon' : 'mtg');
  const m = modal(`<h3>${it ? 'Edit sealed' : 'Add sealed product'} <button class="btn sm" data-close>Cancel</button></h3>
    <form id="se-form">
      ${gameOn('mtg') && gameOn('pokemon') ? `<div class="field"><span>Game</span><div class="seg" id="se-game"><button type="button" data-g="mtg" class="${game0 === 'mtg' ? 'on' : ''}">Magic</button><button type="button" data-g="pokemon" class="${game0 === 'pokemon' ? 'on' : ''}">Pokémon</button></div></div>` : ''}
      <label class="field"><span>Name</span><input class="input" id="se-name" required maxlength="80" placeholder="e.g. Foundations Collector Booster Box" value="${esc(it?.name || '')}"></label>
      <div class="two">
        <label class="field"><span>Type</span><select class="input" id="se-type"></select></label>
        <label class="field"><span>Set</span><input class="input" id="se-set" maxlength="40" placeholder="Optional" value="${esc(it?.set || '')}"></label>
      </div>
      <div class="two">
        <label class="field"><span>Quantity</span><input class="input mono" id="se-qty" type="number" min="1" inputmode="numeric" value="${it?.qty || 1}"></label>
        <label class="field"><span>Paid (each)</span><input class="input" id="se-paid" type="number" step="0.01" inputmode="decimal" placeholder="Optional" value="${it?.paid ?? ''}"></label>
      </div>
      <label class="field"><span>Worth now (each)</span><input class="input" id="se-value" type="number" step="0.01" inputmode="decimal" placeholder="What it sells for" value="${it?.value ?? ''}"></label>
      <a class="small" id="se-check" target="_blank" rel="noopener" href="#">Check price on TCGplayer ↗</a>
      <label class="field" style="margin-top:10px"><span>Notes</span><input class="input" id="se-notes" maxlength="200" value="${esc(it?.notes || '')}"></label>
      <button class="btn primary block" style="margin-top:8px">${it ? 'Save' : 'Add'}</button>
      ${it ? '<button type="button" class="btn block danger-text" id="se-del" style="margin-top:8px">Delete</button>' : ''}
    </form>`);
  let game = game0;
  const typeSel = m.el.querySelector('#se-type');
  const fillTypes = () => { typeSel.innerHTML = TYPES[game].map(t => `<option ${t === it?.type ? 'selected' : ''}>${t}</option>`).join(''); };
  fillTypes();
  const check = m.el.querySelector('#se-check');
  const upd = () => { check.href = tcgSearch({ game, name: m.el.querySelector('#se-name').value }); };
  upd();
  m.el.querySelector('#se-name').addEventListener('input', upd);
  m.el.querySelector('#se-game')?.addEventListener('click', e => {
    const b = e.target.closest('[data-g]'); if (!b) return;
    game = b.dataset.g;
    m.el.querySelectorAll('#se-game button').forEach(x => x.classList.toggle('on', x === b));
    fillTypes(); upd();
  });
  const num = id => { const v = m.el.querySelector(id).value; return v === '' ? null : Number(v); };
  m.el.querySelector('#se-form').addEventListener('submit', e => {
    e.preventDefault();
    const data = {
      ...(it || { addedAt: new Date().toISOString() }), game, name: m.el.querySelector('#se-name').value.trim(),
      type: typeSel.value, set: m.el.querySelector('#se-set').value.trim(), qty: Math.max(1, parseInt(m.el.querySelector('#se-qty').value, 10) || 1),
      paid: num('#se-paid'), value: num('#se-value'), notes: m.el.querySelector('#se-notes').value.trim(), valuedAt: new Date().toISOString(),
    };
    if (!data.name) return;
    putRecord('sealed', data, it?.id);
    m.close(); toast(it ? 'Saved' : `Added ${data.name}`); draw();
  });
  m.el.querySelector('#se-del')?.addEventListener('click', () => {
    m.close(); deleteRecord(it.id); draw();
    toast(`Deleted ${it.name}`, { action: { label: 'Undo', run: () => { restoreRecord(it.id); draw(); } } });
  });
}
