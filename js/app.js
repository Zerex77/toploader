// Toploader app entry: routing, tab bar, sync indicator, background price refresh.
import { handleAuthLinks } from './authlink.js'; // first: takes account-email links out of the URL before routing
import { $, $$, toast, esc, pullToRefresh, applyTheme } from './ui.js';
import { on, initSync, sync, state, init, save } from './store.js';
import { needsRefresh, refreshPrices } from './api/cards.js';
import { onAuthChange, supaEnabled } from './supa.js';
import { startSync } from './store.js';
import { startImageFix } from './imgfix.js';
import { checkRequests, updateBadge, loadMe } from './social.js';
import { openAccount } from './views/account.js';
import { NATIVE, activeGame, setActiveGame, gameName } from './config.js';
import { riseIn } from './motion.js';

if (NATIVE) document.documentElement.classList.add('native');
// One game at a time: the side switch replaces the game pickers inside screens.
document.documentElement.classList.add('single-game');
document.documentElement.dataset.mode = activeGame();

// Switching sides: everything re-renders for the other game, with a quick crossfade.
const modeSwitch = document.querySelector('.mode-switch');
const DECKS_TAB = { href: '#/decks', label: 'Decks', icon: '<rect x="6" y="3" width="12" height="16" rx="1.5"/><path d="M3 7v12a2 2 0 0 0 2 2h10"/>' };
const SETS_TAB = { href: '#/sets', label: 'Sets', icon: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><path d="M14 16.5h5M16.5 14v5"/>' };
const drawSwitch = () => {
  modeSwitch?.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === activeGame())));
  // Pokémon is about collecting: its 4th tab is Sets instead of Decks.
  const t = activeGame() === 'pokemon' ? SETS_TAB : DECKS_TAB;
  const a = document.querySelector('.tabbar a[data-tab="decks"]');
  if (a) { a.setAttribute('href', t.href); a.querySelector('span').textContent = t.label; a.querySelector('svg').innerHTML = t.icon; }
};
drawSwitch();
modeSwitch?.addEventListener('click', e => {
  const b = e.target.closest('[data-mode]');
  if (!b || b.dataset.mode === activeGame()) return;
  setActiveGame(b.dataset.mode);
  drawSwitch();
  navigator.vibrate?.(10);
  const view = document.querySelector('#view');
  view.classList.add('mode-swap');
  const name = (location.hash.replace(/^#\/?/, '') || 'home').split('/')[0];
  setTimeout(() => {
    view.classList.remove('mode-swap');
    if (['home', 'collection', 'decks', 'news', 'scan', 'wishlist', 'sets', 'sealed'].includes(name)) route();
    else location.hash = '#/home';
  }, 160);
});

const routes = {
  home: () => import('./views/home.js'),
  collection: () => import('./views/collection.js'),
  card: () => import('./views/card.js'),
  scan: () => import('./views/scan.js'),
  decks: () => import('./views/decks.js'),
  deck: () => import('./views/deck.js'),
  build: () => import('./views/build.js'),
  news: () => import('./views/news.js'),
  wishlist: () => import('./views/wishlist.js'),
  sealed: () => import('./views/sealed.js'),
  sets: () => import('./views/sets.js'),
  set: () => import('./views/set.js'),
  shared: () => import('./views/shared.js'),
  friends: () => import('./views/friends.js'),
  friend: () => import('./views/friend.js'),
};

let current = null; // {name, mod}
let detachPull = () => {};
let navDepth = 0;
// Remember where you were on each screen so Back returns to the same spot.
const scrollMemory = new Map();
const stack = [];
let lastHash = location.hash;

// How deep each screen is: tabs at 0, a card or deck at 1, the deck builder at 2.
const DEPTH = { card: 1, deck: 1, set: 1, shared: 1, friend: 1, build: 2 };
let routeSeq = 0;
let lastDepth = 0, lastShown = '', heroEl = null, noVT = false;
const visibleEl = el => { const r = el.getBoundingClientRect(); return r.width > 4 && r.bottom > 0 && r.top < innerHeight; };
// Tapping a card picture that links to its page: that picture flies up into the page's big card.
// Done by hand (not the View Transitions API): on iOS that API drew the old and new screens on top
// of each other mid-slide, which looked broken.
let heroFrom = null;
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[href^="#/card/"]');
  if (!a) return;
  const img = a.querySelector('img');
  if (!img || !visibleEl(img) || img.closest('#d-art') || reduced()) { heroFrom = null; return; }
  heroFrom = { rect: img.getBoundingClientRect(), src: img.currentSrc || img.src, href: a.getAttribute('href'), t: Date.now() };
}, true);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function flyHero(view) {
  const from = heroFrom; heroFrom = null;
  if (!from || Date.now() - from.t > 3000 || location.hash !== from.href) return false;
  const target = view.querySelector('#d-art img');
  if (!target) return false;
  // Hold the big card's shape even before its picture loads, so it can't change size mid-flight.
  const ar = from.rect.width / from.rect.height;
  target.style.aspectRatio = ar > .6 && ar < .8 ? String(ar) : '488 / 680';
  // Measure where the card will finally sit, with the screen's own entrance motion paused.
  view.classList.add('measuring');
  const to = target.getBoundingClientRect();
  view.classList.remove('measuring');
  if (to.width < 10 || to.height < 10) return false;
  const ghost = document.createElement('img');
  ghost.src = from.src; ghost.alt = ''; ghost.className = 'hero-ghost';
  Object.assign(ghost.style, { left: to.left + 'px', top: to.top + 'px', width: to.width + 'px', height: to.height + 'px' });
  const sx = from.rect.width / to.width, sy = from.rect.height / to.height;
  const dx = from.rect.left - to.left, dy = from.rect.top - to.top;
  document.body.appendChild(ghost);
  target.style.visibility = 'hidden';
  const anim = ghost.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: '6px' },
    { transform: 'none', borderRadius: getComputedStyle(target).borderRadius || '14px' },
  ], { duration: 420, easing: 'cubic-bezier(.2, .85, .25, 1)' });
  const done = () => { target.style.visibility = ''; ghost.remove(); };
  anim.onfinish = done; anim.oncancel = done;
  setTimeout(done, 900);
  return true;
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'home';
  // Supabase auth links come back as #access_token=… — let supabase-js consume them.
  if (hash.startsWith('access_token') || hash.startsWith('error')) return;
  const [name, ...rest] = hash.split('/');
  const param = rest.map(decodeURIComponent).join('/');
  const load = routes[name] || routes.home;
  scrollMemory.set(lastHash, scrollY);
  const isBack = stack.length > 1 && stack[stack.length - 2] === location.hash;
  if (isBack) stack.pop(); else stack.push(location.hash);
  lastHash = location.hash;
  try { localStorage.setItem('toploader:last', JSON.stringify({ h: location.hash, t: Date.now() })); } catch { /* private mode */ }
  current?.mod?.leave?.();
  detachPull();
  // Sheets belong to the screen that opened them.
  $('#modal-root').replaceChildren();
  document.body.classList.remove('sheet-open');
  const tab = { card: 'collection', deck: 'decks', build: 'decks', shared: 'decks', wishlist: 'collection', sealed: 'collection', sets: activeGame() === 'pokemon' ? 'decks' : 'collection', set: activeGame() === 'pokemon' ? 'decks' : 'collection' }[name] || name;
  $$('.tabbar a').forEach(a => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const view = $('#view');
  // Which way the page moves: deeper screens slide in from the right, going back slides them away.
  const depth = DEPTH[name] ?? 0;
  const dir = isBack || depth < lastDepth ? 'back' : depth > lastDepth ? 'forward' : 'swap';
  lastDepth = depth;
  const prevHash = lastShown; lastShown = location.hash;
  const seq = ++routeSeq;
  const paint = async () => {
    const mod = await load();
    // A newer navigation started while this screen was loading: let that one draw instead.
    if (seq !== routeSeq) return;
    current = { name, mod };
    view.innerHTML = '';
    view.classList.remove('enter');
    await mod.render(view, param);
    void view.offsetWidth;
    view.classList.add('entering');
    clearTimeout(route.t); route.t = setTimeout(() => view.classList.remove('entering'), 1200);
    const hero = name === 'card' && heroFrom && location.hash === heroFrom.href;
    view.dataset.dir = hero ? 'hero' : dir;
    view.classList.add('enter');
    riseIn(view);
    view.focus({ preventScroll: true });
    const y = isBack ? scrollMemory.get(location.hash) || 0 : 0;
    window.scrollTo(0, y);
    if (y) requestAnimationFrame(() => window.scrollTo(0, y));
    if (hero && !flyHero(view)) view.dataset.dir = dir;
    document.title = (view.querySelector('h1')?.textContent?.trim() || 'Toploader') + (name === 'home' ? '' : ' · Toploader');
    if (mod.onPull) detachPull = pullToRefresh(view, () => mod.onPull());
  };
  try {
    await paint();
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="empty err"><b>This screen didn't load</b>${esc(e.message || '')}<br><button class="btn sm" id="r-retry" style="margin-top:12px">Try again</button></div>`;
    view.querySelector('#r-retry').onclick = route;
  }
}

// Back buttons: go back in history when we came from inside the app, else to the fallback link.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-back]');
  if (b && stack.length > 1) { e.preventDefault(); history.back(); }
});

// Keyboard: "/" jumps to search, "s" opens the scanner (when not typing).
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.body.classList.contains('sheet-open')) return;
  if (e.key === '/') { const f = $('#view input[type=search], #view .search input'); if (f) { e.preventDefault(); f.focus(); } }
  if (e.key === 's' && current?.name !== 'scan') location.hash = '#/scan';
});

// Images fade in when loaded; broken ones get a quiet placeholder.
document.addEventListener('load', e => { if (e.target.tagName === 'IMG') e.target.classList.add('loaded'); }, true);
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.classList.add('broken'); }, true);

// Offline banner.
function netBanner() {
  const off = navigator.onLine === false;
  document.body.classList.toggle('offline', off);
  $('#net').hidden = !off;
}
addEventListener('online', () => { netBanner(); toast('Back online'); });
addEventListener('offline', netBanner);

// Unexpected errors: log them, tell the user once in a while (not for network hiccups).
let lastErr = 0;
function reportError(err) {
  const msg = String(err?.message || err || '');
  if (/fetch|network|load failed|aborted|NetworkError/i.test(msg)) return;
  console.error(err);
  if (Date.now() - lastErr > 30000) { lastErr = Date.now(); toast('Something went wrong. If it keeps happening, reload the app.', 4000); }
}
addEventListener('error', e => reportError(e.error || e.message));
addEventListener('unhandledrejection', e => reportError(e.reason));

// Re-render the current view when data changes (debounced; views can opt out).
let rerenderTimer;
on(what => {
  if (what === 'sync') return updateSyncDot();
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => { if (current?.mod?.refresh) current.mod.refresh(); }, 120);
});

// Sync status lives on the account button: green = synced, pulsing = syncing, red = problem.
function updateSyncDot() {
  const btn = $('#account-btn');
  const st = sync.user ? ({ ok: 'ok', busy: 'busy', err: 'err' }[sync.status] || 'ok') : 'local';
  btn.dataset.sync = st;
  const label = sync.user ? `Account, ${sync.error ? 'sync problem' : st === 'busy' ? 'syncing' : 'synced'}` : 'Account, not signed in';
  btn.setAttribute('aria-label', label);
  btn.title = sync.user ? `Signed in as ${sync.user.email}${sync.error ? ' — ' + sync.error : ''}` : 'Sign in to sync across devices';
}

let resumed = false;
async function boot() {
  startImageFix();
  await init();
  // The title screen starts as soon as your collection is loaded; the first screen renders underneath.
  import('./splash.js').then(m => m.runSplash()).catch(() => document.getElementById('splash')?.remove());
  for (const k of ['game', 'homeGame']) if (state.settings[k] && state.settings[k] !== 'all') state.settings[k] = 'all';
  let savedTheme = null; try { savedTheme = localStorage.getItem('toploader:theme'); } catch {}
  applyTheme(state.settings.theme || savedTheme || 'system');
  // v3.29: value took a back seat. Old default sort (by value) becomes "recently added", once.
  if (!state.settings.quietMigrated) { if (state.settings.sort === 'value') state.settings.sort = 'recent'; if (state.settings.bld) state.settings.bld.prices = false; state.settings.quietMigrated = true; save(); }
  document.body.classList.toggle('quiet-prices', state.settings.prices !== true);
  netBanner();
  window.toploader = { state, save }; // handy for debugging from the console
  window.addEventListener('hashchange', route);
  $('#account-btn').addEventListener('click', openAccount);
  $('#friends-btn').addEventListener('click', () => { location.hash = '#/friends'; });
  updateSyncDot();
  updateBadge();
  // Opened fresh while you were in the middle of building a deck (the phone closed the app to save
  // memory, say): go straight back to it.
  try {
    const last = JSON.parse(localStorage.getItem('toploader:last') || 'null');
    if ((!location.hash || location.hash === '#/home' || location.hash === '#/') && last?.h?.startsWith('#/build/') && Date.now() - last.t < 30 * 60 * 1000) {
      history.replaceState(null, '', '#/decks');
      stack.push('#/decks');
      location.hash = last.h;
      resumed = true;
    }
  } catch { /* fine */ }
  if (!resumed) await route();
  handleAuthLinks();
  initSync().then(updateSyncDot);
  onAuthChange(user => {
    if (!user && state.settings.profile) { state.settings.profile = null; state.settings.friendReqs = 0; save(); updateBadge(); }
    if ((user?.id || null) !== (sync.user?.id || null)) startSync(user).then(updateSyncDot).then(() => user && loadMe().then(checkRequests).catch(() => {}));
  });
  checkRequests();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkRequests(); });
  if (needsRefresh() && Object.keys(state.records).length) {
    refreshPrices().then(n => n && toast(`Prices updated for ${n} cards`)).catch(() => {});
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => reg.update()).catch(() => {});
    // A new version took over: offer a reload instead of yanking the page out from under the user.
    const hadController = !!navigator.serviceWorker.controller;
    let offered = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || offered) return;
      offered = true;
      if (current?.name === 'scan' || document.body.classList.contains('sheet-open')) {
        toast('Update ready', { action: { label: 'Reload', run: () => location.reload() }, ms: Infinity });
      } else toast('Toploader was updated', { action: { label: 'Reload', run: () => location.reload() }, ms: 12000 });
    });
  }
}

boot();
