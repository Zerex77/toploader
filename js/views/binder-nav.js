// Sub-navigation shared by the Binder screens.
import { wants, priceAlerts } from '../store.js';

export function binderNav(active) {
  const n = wants().length, a = priceAlerts().length;
  const tab = (id, href, label) => `<a href="${href}" class="${id === active ? 'on' : ''}">${label}</a>`;
  return `<nav class="subnav">${tab('cards', '#/collection', 'Cards')}${tab('sets', '#/sets', 'Sets')}${tab('wishlist', '#/wishlist', `Wishlist${n ? ` <span class="count${a ? ' hot' : ''}">${a || n}</span>` : ''}`)}</nav>`;
}
