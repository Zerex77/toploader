// Switcher shared by the Collection screens: Cards / Sets / Wishlist / Sealed.
import { wants, priceAlerts } from '../store.js';

export function binderNav(active) {
  const n = wants().length, a = priceAlerts().length;
  const tab = (id, href, label) => `<a href="${href}" class="${id === active ? 'on' : ''}" ${id === active ? 'aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="switcher" aria-label="Collection views">${tab('cards', '#/collection', 'Cards')}${tab('sets', '#/sets', 'Sets')}${tab('wishlist', '#/wishlist', `Wishlist${n ? ` <span class="count${a ? ' hot' : ''}" title="${a ? a + ' at your target price' : n + ' wanted'}">${a || n}</span>` : ''}`)}${tab('sealed', '#/sealed', 'Sealed')}</nav>`;
}
