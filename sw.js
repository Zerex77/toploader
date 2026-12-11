// Offline shell cache. Bump VERSION after deploying changes so phones pick them up.
const VERSION = 'toploader-v67';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/motion.js', 'js/boxview.js', 'js/preview.js', 'js/swipe.js', 'js/share.js', 'js/authlink.js', 'js/social.js', 'js/community.js', 'js/deckhistory.js', 'js/views/deckcard.js', 'js/views/todeck.js', 'js/views/remove.js', 'js/views/build.js', 'js/coach.js', 'js/mana.js', 'js/splash.js', 'js/showcase.js', 'js/bracketplan.js', 'js/finisher.js', 'js/imgfix.js', 'js/packs.js', 'js/views/lands.js', 'js/views/sealed.js', 'js/views/deckdiff.js', 'js/deckops.js', 'js/views/playtest.js', 'js/views/friends.js', 'js/views/friend.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/config.js', 'js/ui.js', 'js/store.js', 'js/supa.js', 'js/scanner.js', 'js/decklist.js',
  'js/api/cards.js', 'js/api/pokemon.js', 'js/api/mtg.js', 'js/api/feeds.js',
  'js/views/home.js', 'js/views/collection.js', 'js/views/card.js', 'js/views/scan.js', 'js/views/add.js',
  'js/views/decks.js', 'js/views/deck.js', 'js/views/news.js', 'js/views/account.js', 'js/match.js', 'js/scanstate.js', 'js/importer.js', 'js/views/import.js', 'js/power.js', 'js/sets.js', 'js/views/want.js', 'js/views/wishlist.js', 'js/views/binder-nav.js', 'js/views/sets.js', 'js/views/set.js', 'js/views/usearch.js', 'js/detect.js', 'js/cardhash.js', 'js/cardindex.js', 'privacy.html'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// App files: network first (fresh deploys), cache fallback when offline. APIs are never cached here.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // cache: 'no-cache' revalidates with GitHub every time, so new deploys show up immediately.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(res => {
    const copy = res.clone();
    caches.open(VERSION).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});
