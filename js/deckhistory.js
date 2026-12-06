// Deck changelog: what was added and cut, and when. Quick edits close together become one entry.
import { esc, timeAgo } from './ui.js';

const MERGE_MS = 15 * 60 * 1000;
const KEEP = 80;

const counts = d => {
  const m = new Map();
  for (const c of d?.cards || []) {
    if (c.board === 'maybe' || c.board === 'side') continue;
    m.set(c.name, (m.get(c.name) || 0) + (c.qty || 1));
  }
  return m;
};

// Returns `next` with its history updated against `prev` (the saved version before this edit).
export function withHistory(prev, next) {
  if (!prev) return next;
  const a = counts(prev), b = counts(next);
  const delta = {};
  for (const [n, q] of b) if (q !== (a.get(n) || 0)) delta[n] = q - (a.get(n) || 0);
  for (const [n, q] of a) if (!b.has(n)) delta[n] = -q;
  const hist = [...(prev.history || [])];
  if (!Object.keys(delta).length) return { ...next, history: hist };
  const now = Date.now();
  const last = hist[0];
  if (last && now - Date.parse(last.at) < MERGE_MS) {
    const d = { ...last.d };
    for (const [n, v] of Object.entries(delta)) { d[n] = (d[n] || 0) + v; if (!d[n]) delete d[n]; }
    if (Object.keys(d).length) hist[0] = { at: new Date(now).toISOString(), d }; else hist.shift();
  } else {
    hist.unshift({ at: new Date(now).toISOString(), d: delta });
  }
  return { ...next, history: hist.slice(0, KEEP) };
}

export function historyHtml(d) {
  const h = d.history || [];
  if (!h.length) return '';
  const fmt = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<details class="more deck-history"><summary>Deck history <span class="muted">${h.length} ${h.length === 1 ? 'change' : 'changes'} · last ${esc(timeAgo(h[0].at))}</span></summary>
    ${h.map(e => {
      const adds = Object.entries(e.d).filter(([, v]) => v > 0), cuts = Object.entries(e.d).filter(([, v]) => v < 0);
      return `<div class="hist-entry"><div class="hist-when">${esc(fmt(e.at))}<span class="mono">${adds.length ? `<b class="up">+${adds.reduce((s, [, v]) => s + v, 0)}</b>` : ''}${cuts.length ? ` <b class="down">−${-cuts.reduce((s, [, v]) => s + v, 0)}</b>` : ''}</span></div>
        ${adds.map(([n, v]) => `<div class="hist-line add">+ ${v > 1 ? v + ' ' : ''}${esc(n)}</div>`).join('')}
        ${cuts.map(([n, v]) => `<div class="hist-line cut">− ${-v > 1 ? -v + ' ' : ''}${esc(n)}</div>`).join('')}</div>`;
    }).join('')}</details>`;
}
