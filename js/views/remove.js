// Remove copies of a card from your collection: scanned or added by mistake, sold, traded, given away.
// Pick the copy (if you have several entries), how many, and why; optionally take it out of decks too.
import { esc, modal, toast } from '../ui.js';
import { items, putRecord, deleteRecord, restoreRecord, batch, getRecord } from '../store.js';
import { finishLabel } from '../api/cards.js';
import { deckUsage, ownedIndex, norm } from '../decklist.js';
import { saveDeckRecord } from '../deckops.js';

const REASONS = [['mistake', 'Scanned or added by mistake'], ['sold', 'Sold'], ['traded', 'Traded'], ['gone', 'Gave away or lost']];

export function openRemove(c, { onDone } = {}) {
  const mine = items().filter(i => i.key === c.key);
  if (!mine.length) return;
  let pick = mine[0].id, n = 1, reason = 'mistake';
  const m = modal('<div id="rm"></div>');
  const el = m.el.querySelector('#rm');
  const usage = deckUsage(c.game).get(norm(c.name)) || [];
  const draw = () => {
    const it = mine.find(i => i.id === pick);
    const max = it.qty || 1;
    n = Math.min(n, max);
    const ownedAfter = (ownedIndex(c.game).get(norm(c.name)) || 0) - n;
    const need = usage.reduce((t, x) => t + x.qty, 0);
    el.innerHTML = `<h3>Remove ${esc(c.name)} <button class="btn sm" data-close>Cancel</button></h3>
      ${mine.length > 1 ? `<h4 class="dc-h">Which copy</h4><div class="list">${mine.map(i => `<button type="button" class="li rm-copy${i.id === pick ? ' on' : ''}" data-id="${esc(i.id)}">
          <span class="rm-radio" aria-hidden="true"></span><div class="grow"><div class="t">${i.qty > 1 ? `<span class="mono">${i.qty}×</span> ` : ''}${esc(finishLabel(i.game, i.finish))} · ${esc(i.condition || 'NM')}${i.grade ? ' · ' + esc(i.grade) : ''}</div>
          <div class="s">${esc(i.binder || 'No binder')}</div></div></button>`).join('')}</div>` : ''}
      ${max > 1 ? `<div class="ld-target" style="margin-top:12px"><span>How many</span>
        <div class="stepper"><button type="button" data-n="-1" aria-label="One fewer" ${n <= 1 ? 'disabled' : ''}>−</button><span class="mono">${n}</span><button type="button" data-n="1" aria-label="One more" ${n >= max ? 'disabled' : ''}>+</button></div></div>
        <button type="button" class="btn sm ghost" id="rm-all" style="margin-top:6px">All ${max}</button>` : ''}
      <h4 class="dc-h">Why</h4>
      <div class="pills pr-chips cf-row">${REASONS.map(([k, l]) => `<button type="button" data-r="${k}" class="${reason === k ? 'on' : ''}" aria-pressed="${reason === k}">${l}</button>`).join('')}</div>
      ${usage.length ? `<label class="switch-row" style="margin-top:12px"><span><b>Also take it out of ${usage.length === 1 ? esc(usage[0].name) : `${usage.length} decks`}</b>
          <small>${ownedAfter >= need ? 'You’d still have enough copies for your decks.' : `Otherwise it shows as missing in ${esc(usage.map(x => x.name).join(', '))}.`}</small></span>
          <input type="checkbox" id="rm-decks" ${reason !== 'mistake' && ownedAfter < need ? 'checked' : ''}><i aria-hidden="true"></i></label>` : ''}
      <button class="btn danger block" id="rm-go" style="margin-top:14px">Remove ${n > 1 ? `${n} copies` : '1 copy'}</button>`;
  };
  el.addEventListener('click', e => {
    const t = e.target;
    const copy = t.closest('.rm-copy'); if (copy) { pick = copy.dataset.id; n = 1; return draw(); }
    const step = t.closest('[data-n]'); if (step) { n += Number(step.dataset.n); return draw(); }
    if (t.closest('#rm-all')) { n = mine.find(i => i.id === pick).qty || 1; return draw(); }
    const r = t.closest('[data-r]'); if (r) { reason = r.dataset.r; return draw(); }
    if (!t.closest('#rm-go')) return;
    const it = mine.find(i => i.id === pick);
    const fromDecks = !!el.querySelector('#rm-decks')?.checked;
    const before = { ...it };
    const deckBefore = [];
    batch(() => {
      if (n >= (it.qty || 1)) deleteRecord(it.id);
      else putRecord('item', { ...it, qty: it.qty - n }, it.id);
      if (fromDecks) for (const u of usage) {
        const rec = getRecord(u.id); if (!rec) continue;
        deckBefore.push({ id: u.id, data: rec.data });
        let left = n;
        const cards = rec.data.cards.map(x => ({ ...x })).filter(x => {
          if (left <= 0 || norm(x.name) !== norm(c.name) || x.board === 'maybe' || x.board === 'side') return true;
          const k = Math.min(left, x.qty); left -= k; x.qty -= k;
          return x.qty > 0;
        });
        saveDeckRecord(u.id, { ...rec.data, cards });
      }
    });
    m.close();
    const what = { mistake: 'Removed', sold: 'Marked as sold', traded: 'Marked as traded', gone: 'Removed' }[reason];
    toast(`${what}: ${n > 1 ? `${n}× ` : ''}${c.name}${fromDecks ? ' (and from your decks)' : ''}`, { action: { label: 'Undo', run: () => {
      batch(() => {
        if (getRecord(before.id) && !getRecord(before.id).deleted) putRecord('item', before, before.id); else restoreRecord(before.id);
        for (const d of deckBefore) saveDeckRecord(d.id, d.data);
      });
      onDone?.();
    } } });
    onDone?.();
  });
  draw();
  return m;
}
