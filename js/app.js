// Toploader app entry: routing, tab bar, sync indicator, background price refresh.
import { $, $$, toast } from './ui.js';
import { on, initSync, sync, state, init, save } from './store.js';
import { needsRefresh, refreshPrices } from './api/cards.js';
import { onAuthChange, supaEnabled } from './supa.js';
import { startSync } from './store.js';
import { openAccount } from './views/account.js';

const routes = {
  home: () => import('./views/home.js'),
  collection: () => import('./views/collection.js'),
  card: () => import('./views/card.js'),
  scan: () => import('./views/scan.js'),
  decks: () => import('./views/decks.js'),
  deck: () => import('./views/deck.js'),
  news: () => import('./views/news.js'),
  wishlist: () => import('./views/wishlist.js'),
  sets: () => import('./views/sets.js'),
  set: () => import('./views/set.js'),
};

let current = null; // {name, mod}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'home';
  // Supabase auth links come back as #access_token=… — let supabase-js consume them.
  if (hash.startsWith('access_token') || hash.startsWith('error')) return;
  const [name, ...rest] = hash.split('/');
  const param = rest.map(decodeURIComponent).join('/');
  const load = routes[name] || routes.home;
  current?.mod?.leave?.();
  const tab = { card: 'collection', deck: 'decks', wishlist: 'collection', sets: 'collection', set: 'collection' }[name] || name;
  $$('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  const view = $('#view');
  try {
    const mod = await load();
    current = { name, mod };
    view.innerHTML = '';
    await mod.render(view, param);
    view.focus({ preventScroll: true });
    if (!rest.length) window.scrollTo(0, 0);
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="empty"><b>Something went wrong</b>${e.message}</div>`;
  }
}

// Re-render the current view when data changes (debounced; views can opt out).
let rerenderTimer;
on(what => {
  if (what === 'sync') return updateSyncDot();
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => { if (current?.mod?.refresh) current.mod.refresh(); }, 120);
});

function updateSyncDot() {
  const dot = $('#sync-dot');
  dot.className = 'sync-dot ' + ({ ok: 'ok', busy: 'busy', err: 'err' }[sync.status] || '');
  dot.title = sync.user ? `Synced as ${sync.user.email}${sync.error ? ' — ' + sync.error : ''}` : (supaEnabled() ? 'Not signed in — saved on this device only' : 'Local mode — saved on this device');
}

async function boot() {
  await init();
  window.toploader = { state, save }; // handy for debugging from the console
  window.addEventListener('hashchange', route);
  $('#account-btn').addEventListener('click', openAccount);
  updateSyncDot();
  await route();
  initSync().then(updateSyncDot);
  onAuthChange(user => { if ((user?.id || null) !== (sync.user?.id || null)) startSync(user).then(updateSyncDot); });
  if (needsRefresh() && Object.keys(state.records).length) {
    refreshPrices().then(n => n && toast(`Prices updated for ${n} cards`)).catch(() => {});
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => reg.update()).catch(() => {});
    // When a new version takes over, reload once so the new code runs.
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  }
}

boot();
