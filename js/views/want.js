// Wishlist sheet: want a card, set a target price for an alert.
import { esc, money, modal, toast } from '../ui.js';
import { addWant, removeWant, wantFor, priceFor, restoreRecord } from '../store.js';
import { finishLabel } from '../api/cards.js';

import { ownedIndex, deckUsage, norm } from '../decklist.js';

export function openWantSheet(c) {
  const cur = wantFor(c.key);
  const variants = (c.variants || []).filter(v => v.market != null);
  const fin = cur?.finish || '';
  const price = f => (f ? priceFor(c, f) : Math.min(...variants.map(v => v.market)));
  // Already have it? Say so before it goes on the list (any printing counts).
  const ownedAny = ownedIndex(c.game).get(norm(c.name)) || 0;
  const inDecks = ownedAny ? (deckUsage(c.game).get(norm(c.name)) || []) : [];
  const m = modal(`<h3>${cur ? 'On your wishlist' : 'Add to wishlist'} <button class="btn sm" data-close>Cancel</button></h3>
    ${ownedAny ? `<div class="own-warn"><b>You already own ${ownedAny} ${ownedAny === 1 ? 'copy' : 'copies'}</b> of ${esc(c.name)}${inDecks.length ? `, used in ${inDecks.map(x => `<a href="#/deck/${encodeURIComponent(x.id)}" data-close>${esc(x.name)}</a>`).join(', ')}` : ' (not in any deck)'}. Still want another?</div>` : ''}
    <div class="row" style="gap:12px;align-items:center;margin-bottom:12px">
      <img src="${esc(c.image || '')}" alt="" style="width:64px;border-radius:4px">
      <div class="grow"><div style="font-weight:600">${esc(c.name)}</div><div class="small muted">${esc(c.set || '')} · #${esc(c.number || '')}</div>
      <div class="mono" style="margin-top:4px" id="w-now">${variants.length ? money(price(fin)) : '—'}</div></div>
    </div>
    ${variants.length > 1 ? `<label class="field"><span>Finish</span><select class="input" id="w-fin"><option value="">Any (cheapest)</option>${variants.map(v => `<option value="${esc(v.finish)}" ${v.finish === fin ? 'selected' : ''}>${esc(v.label || finishLabel(c.game, v.finish))} · ${money(v.market)}</option>`).join('')}</select></label>` : ''}
    <label class="field"><span>Alert me at or under</span><input class="input mono" id="w-target" inputmode="decimal" placeholder="Optional, e.g. ${variants.length ? (price(fin) * 0.85).toFixed(2) : '10.00'}" value="${cur?.target ?? ''}"></label>
    <div class="row" style="margin-top:6px">${cur ? '<button class="btn danger" id="w-del">Remove</button><span class="spacer"></span>' : ''}<button class="btn primary ${cur ? '' : 'block'}" id="w-save">${cur ? 'Save' : 'Add to wishlist'}</button></div>`);
  const finEl = m.el.querySelector('#w-fin');
  finEl?.addEventListener('change', () => { m.el.querySelector('#w-now').textContent = money(price(finEl.value)); });
  m.el.querySelector('#w-save').onclick = () => {
    const t = parseFloat(m.el.querySelector('#w-target').value.replace(/[^0-9.]/g, ''));
    addWant(c, { finish: finEl ? finEl.value || null : null, target: Number.isFinite(t) && t > 0 ? t : null });
    if (cur && !Number.isFinite(t)) { const w = wantFor(c.key); if (w) addWant(c, { target: null }); }
    toast(cur ? 'Saved' : 'Added to wishlist');
    m.close();
  };
  m.el.querySelector('#w-del')?.addEventListener('click', () => {
    const id = wantFor(c.key)?.id;
    removeWant(c.key); m.close();
    toast('Removed from wishlist', { action: { label: 'Undo', run: () => restoreRecord(id) } });
  });
}
