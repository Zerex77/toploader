// Card art that always shows up.
//
// Many pictures in the app point at Scryfall's "image by name" link
// (api.scryfall.com/cards/named?format=image&exact=…). Scryfall rate-limits those, so a screen
// asking for a dozen at once gets some refused and the art goes missing. This swaps every such
// link, wherever it appears, for the direct picture: names are looked up 75 at a time through
// /cards/collection and remembered on the phone. Any picture that still fails gets one retry, then
// a tidy placeholder instead of a broken-image icon.
const KEY = 'toploader:imgs';
let cache = {};
try { cache = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { cache = {}; }
let saveT = null;
const persist = () => { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* full */ } }, 800); };

const NAMED = /^https:\/\/api\.scryfall\.com\/cards\/named\?/;
const parse = src => {
  try {
    const u = new URL(src);
    const name = u.searchParams.get('exact') || u.searchParams.get('fuzzy');
    const version = u.searchParams.get('version') || 'large';
    return name ? { name, version } : null;
  } catch { return null; }
};
const pick = (uris, version) => uris?.[version] || uris?.normal || uris?.large || uris?.small || null;

const waiting = new Map(); // lower-case name -> Set(img)
let timer = null;
function queue(img, name, version) {
  const k = name.toLowerCase();
  if (!waiting.has(k)) waiting.set(k, new Set());
  waiting.get(k).add(img);
  img.dataset.imgv = version;
  clearTimeout(timer);
  timer = setTimeout(flush, 120);
}
async function flush() {
  const names = [...waiting.keys()];
  for (let i = 0; i < names.length; i += 75) {
    const batch = names.slice(i, i + 75);
    let found = [];
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ identifiers: batch.map(n => ({ name: n.split(' // ')[0] })) }),
      });
      if (res.ok) found = (await res.json()).data || [];
    } catch { /* offline: placeholders below */ }
    for (const c of found) {
      const uris = c.image_uris || c.card_faces?.[0]?.image_uris;
      if (!uris) continue;
      const k = c.name.toLowerCase();
      const front = c.name.split(' // ')[0].toLowerCase();
      const entry = { small: uris.small, normal: uris.normal, large: uris.large, art_crop: uris.art_crop };
      cache[k] = cache[front] = entry;
    }
    for (const n of batch) {
      const imgs = waiting.get(n) || new Set();
      waiting.delete(n);
      const e = cache[n] || cache[n.split(' // ')[0]];
      for (const img of imgs) {
        if (!img.isConnected) continue;
        if (e) setSrc(img, pick(e, img.dataset.imgv));
        else broken(img);
      }
    }
    persist();
    if (i + 75 < names.length) await new Promise(r => setTimeout(r, 110)); // Scryfall asks for ~10 requests a second
  }
}
const setSrc = (img, url) => { if (!url) return broken(img); img.dataset.fixed = '1'; img.src = url; };

function fix(img) {
  if (img.dataset.fixed) return;
  const src = img.getAttribute('src') || '';
  if (!NAMED.test(src)) return;
  const p = parse(src);
  if (!p) return;
  const e = cache[p.name.toLowerCase()];
  if (e) return setSrc(img, pick(e, p.version));
  // Don't let the browser hit the rate-limited link while we look it up.
  img.dataset.fixed = '1';
  img.removeAttribute('src');
  img.classList.add('img-wait');
  queue(img, p.name, p.version);
}

// A picture that failed: try once more in a moment, then show a placeholder.
function broken(img) {
  img.classList.remove('img-wait');
  img.classList.add('img-broken');
  const host = img.parentElement;
  if (host && !host.querySelector(':scope > .img-ph')) {
    const ph = document.createElement('span');
    ph.className = 'img-ph';
    ph.textContent = img.alt || img.closest('[data-name]')?.dataset.name || img.closest('[data-n]')?.dataset.n || '';
    host.appendChild(ph);
  }
}
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.getAttribute('src')) return;
  if (!img.dataset.retried) {
    img.dataset.retried = '1';
    const src = img.src;
    setTimeout(() => { if (img.isConnected) img.src = src + (src.includes('?') ? '&' : '?') + 'r=1'; }, 1200);
    return;
  }
  broken(img);
}, true);
document.addEventListener('load', e => {
  const img = e.target;
  if (img instanceof HTMLImageElement) { img.classList.remove('img-wait', 'img-broken'); img.parentElement?.querySelector(':scope > .img-ph')?.remove(); }
}, true);

export function startImageFix() {
  const scan = root => {
    if (root.tagName === 'IMG') fix(root);
    root.querySelectorAll?.('img[src^="https://api.scryfall.com/cards/named"]').forEach(fix);
  };
  scan(document.body);
  new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'attributes') { if (m.target.tagName === 'IMG') { delete m.target.dataset.fixed; fix(m.target); } continue; }
      for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
}
