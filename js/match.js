// Picture matching: compare the scanned card with candidate card images to pick the exact printing.
// Works on colour layout, so it tells apart printings of the same card (different art, borders, eras)
// even when the printed number is unreadable (glare, wear).

const W = 18, H = 25;
const cache = new Map();

function descriptorFromDrawable(src, sw, sh) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  // Ignore the outer 5% (sleeve edges, background, rounded corners).
  g.drawImage(src, sw * 0.05, sh * 0.04, sw * 0.9, sh * 0.92, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const n = W * H;
  const v = new Float32Array(n * 3);
  for (let ch = 0; ch < 3; ch++) {
    let sum = 0, sq = 0;
    for (let i = 0; i < n; i++) sum += d[i * 4 + ch];
    const mean = sum / n;
    for (let i = 0; i < n; i++) sq += (d[i * 4 + ch] - mean) ** 2;
    const sd = Math.sqrt(sq / n) || 1;
    for (let i = 0; i < n; i++) v[ch * n + i] = (d[i * 4 + ch] - mean) / sd;
  }
  return v;
}

export const describeCanvas = canvas => descriptorFromDrawable(canvas, canvas.width, canvas.height);

export function describeUrl(url) {
  if (!cache.has(url)) {
    cache.set(url, new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      const t = setTimeout(() => resolve(null), 6000);
      img.onload = () => { clearTimeout(t); try { resolve(descriptorFromDrawable(img, img.naturalWidth, img.naturalHeight)); } catch { resolve(null); } };
      img.onerror = () => { clearTimeout(t); resolve(null); };
      img.src = url;
    }));
  }
  return cache.get(url);
}

// Pearson correlation between two descriptors (−1…1, higher = more alike).
export function similarity(a, b) {
  if (!a || !b) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s / a.length;
}

// Score many reference images against the scan; returns [{item, score}] best first.
export async function rankByImage(scanCanvas, items, urlOf, concurrency = 10) {
  const probe = describeCanvas(scanCanvas);
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const it = items[i++];
      const d = await describeUrl(urlOf(it));
      out.push({ item: it, score: similarity(probe, d) });
    }
  }));
  return out.sort((a, b) => b.score - a.score);
}
