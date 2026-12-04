// Universal search (Home): your collection first, then every card. Tap to open, + to add.
import { esc, money, debounce } from '../ui.js';
import { items, unitValue } from '../store.js';
import { searchCards } from '../api/cards.js';
import { resultRow, quickAdd } from './add.js';

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4" stroke-linecap="round"/></svg>';

export function searchBox(id = 'us') {
  return `<div class="usearch" role="search">${ICON}<input class="input" type="search" id="${id}-q" placeholder="Search your cards and every card" autocomplete="off" enterkeyhint="search" aria-label="Search your cards and every card"></div>
    <div class="us-results" id="${id}-out" aria-live="polite"></div>`;
}

export function wireSearch(root, id = 'us', { onActive } = {}) {
  const input = root.querySelector(`#${id}-q`), out = root.querySelector(`#${id}-out`);
  let results = [];
  const mine = q => {
    const t = q.toLowerCase();
    const seen = new Set();
    return items().filter(i => !seen.has(i.key) && seen.add(i.key) && `${i.name} ${i.set} ${i.number}`.toLowerCase().includes(t)).slice(0, 5);
  };
  const run = debounce(async () => {
    const q = input.value.trim();
    onActive?.(!!q);
    if (q.length < 2) { out.innerHTML = ''; return; }
    const own = mine(q);
    const ownHtml = own.length ? `<h4>In your collection</h4><div class="list">${own.map(i => `<a class="li" href="#/card/${encodeURIComponent(i.key)}">
      <img class="thumb" loading="lazy" src="${esc(i.image || '')}" alt=""><div class="grow"><div class="t">${esc(i.name)}</div><div class="s">${esc(i.set || '')} · #${esc(i.number || '')}</div></div><div class="v">${money(unitValue(i))}</div></a>`).join('')}</div>` : '';
    out.innerHTML = `${ownHtml}<h4>All cards</h4><div class="list"><div class="skeleton"></div><div class="skeleton"></div></div>`;
    try {
      results = (await searchCards(q, 'all')).slice(0, 12);
      if (input.value.trim() !== q) return;
      out.innerHTML = `${ownHtml}<h4>All cards</h4><div class="list">${results.length ? results.map(c => resultRow(c, { quick: true })).join('') : '<div class="empty"><b>No matches</b>Try fewer words, or add the card number.</div>'}</div>`;
    } catch {
      out.innerHTML = `${ownHtml}<div class="empty"><b>Can't search all cards right now</b>Check your connection.</div>`;
    }
  }, 300);
  input.addEventListener('input', run);
  out.addEventListener('click', async e => {
    const qa = e.target.closest('[data-qa]');
    if (qa) { e.preventDefault(); const c = results.find(r => r.key === qa.dataset.qa); quickAdd(c, qa); qa.classList.add('done'); qa.textContent = '✓'; return; }
    const row = e.target.closest('[data-key]');
    if (row) {
      const c = results.find(r => r.key === row.dataset.key);
      const { cacheCard } = await import('../store.js');
      cacheCard(c);
      location.hash = '#/card/' + encodeURIComponent(c.key);
    }
  });
}
