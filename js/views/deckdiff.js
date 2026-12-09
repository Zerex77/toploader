// "What changed" between a deck and a new version of its list (from Moxfield, or from scanning the
// real deck), with one tap to apply. Cards are compared by name, ignoring printing.
import { esc, modal, toast } from '../ui.js';
import { norm, isBasic } from '../decklist.js';

// cards: deck card lines. Returns Map(normName -> { name, qty }) for the boards that count.
function tally(cards, boards) {
  const m = new Map();
  for (const c of cards) {
    if (!boards.includes(c.board || 'main')) continue;
    const k = norm(c.name), e = m.get(k) || { name: c.name, qty: 0 };
    e.qty += c.qty; m.set(k, e);
  }
  return m;
}

export function diffDecks(before, after, { boards = ['main', 'commander'], skipBasics = false } = {}) {
  const a = tally(before, boards), b = tally(after, boards);
  const added = [], removed = [];
  let same = 0;
  for (const [k, e] of b) {
    if (skipBasics && isBasic(e.name)) continue;
    const was = a.get(k)?.qty || 0;
    if (e.qty > was) added.push({ name: e.name, n: e.qty - was });
    same += Math.min(was, e.qty);
  }
  for (const [k, e] of a) {
    if (skipBasics && isBasic(e.name)) continue;
    const now = b.get(k)?.qty || 0;
    if (e.qty > now) removed.push({ name: e.name, n: e.qty - now });
  }
  const sort = l => l.sort((x, y) => x.name.localeCompare(y.name));
  return { added: sort(added), removed: sort(removed), same };
}

// Show the changes and apply them. opts: { title, note, applyLabel, onApply(), extra (html) }
export function showDeckDiff(diff, { title, note = '', applyLabel = 'Update deck', onApply }) {
  const none = !diff.added.length && !diff.removed.length;
  const list = (l, sign, cls) => l.map(x => `<div class="li dd-row ${cls}"><span class="dd-sign">${sign}</span><div class="grow t">${x.n > 1 ? `<span class="mono">${x.n}×</span> ` : ''}${esc(x.name)}</div></div>`).join('');
  const m = modal(`<h3>${esc(title)} <button class="btn sm" data-close>${none ? 'Done' : 'Cancel'}</button></h3>
    ${note ? `<p class="small muted" style="margin-top:0">${note}</p>` : ''}
    ${none ? `<p class="ok-text"><b>No changes.</b> The deck already matches (${diff.same} cards).</p>` : `
      <p class="small" style="margin:0 0 8px">${diff.same} cards match${diff.added.length ? ` · <b class="up">+${diff.added.reduce((t, x) => t + x.n, 0)}</b> added` : ''}${diff.removed.length ? ` · <b class="down">−${diff.removed.reduce((t, x) => t + x.n, 0)}</b> removed` : ''}</p>
      ${diff.added.length ? `<h4 class="dc-h">Added</h4><div class="list">${list(diff.added, '+', 'add')}</div>` : ''}
      ${diff.removed.length ? `<h4 class="dc-h">Removed</h4><div class="list">${list(diff.removed, '−', 'rm')}</div>` : ''}
      <button class="btn primary block" id="dd-apply" style="margin-top:12px">${esc(applyLabel)}</button>
      <p class="small muted" style="margin-top:8px">You can undo this, and it shows in the deck's history.</p>`}`);
  m.el.querySelector('#dd-apply')?.addEventListener('click', () => { m.close(); onApply(); });
  return m;
}
