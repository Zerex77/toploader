// Card picture fingerprints, used to recognise a card from the camera the way TCGplayer does:
// by what it looks like, not by reading its text.
//
// Each card gets two 64-bit perceptual hashes (pHash): one of the whole card and one of the art box.
// A pHash keeps only the coarse brightness pattern (the lowest frequencies of a DCT), so it barely
// changes with blur, lighting, sleeves or a slightly off crop, while different cards differ in
// about half their bits. The same code runs in the browser (camera frames) and in Node (building
// the index from every card image), so both sides compute identical fingerprints.
//
// Plain JavaScript on RGBA pixel arrays, no DOM, so it can be imported anywhere.

const N = 32;            // the region is averaged down to N×N grey pixels
const K = 9;             // DCT coefficients 0..K-1 in each direction
// Which coefficients make up the 64 bits: low frequencies first, skipping the DC term.
const ORDER = [];
for (let s = 1; ORDER.length < 64; s++) for (let u = 0; u <= s; u++) { const v = s - u; if (u < K && v < K && ORDER.length < 64) ORDER.push([u, v]); }
const COS = Array.from({ length: K }, (_, u) => Float64Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))));

// Regions as fractions of the card (left, top, right, bottom). The outer edge is skipped because
// camera crops are a little loose or tight; the art box differs between the two games' layouts.
export const REGIONS = {
  full: [0.05, 0.04, 0.95, 0.96],
  art: { mtg: [0.09, 0.115, 0.91, 0.545], pokemon: [0.09, 0.105, 0.91, 0.47] },
};

// Area-average a region of an RGBA image down to N×N luminance values.
function grey(px, w, h, box) {
  const [l, t, r, b] = box;
  const x0 = l * w, y0 = t * h, cw = (r - l) * w / N, ch = (b - t) * h / N;
  const out = new Float64Array(N * N);
  for (let gy = 0; gy < N; gy++) {
    const ya = y0 + gy * ch, yb = ya + ch;
    for (let gx = 0; gx < N; gx++) {
      const xa = x0 + gx * cw, xb = xa + cw;
      let sum = 0, wsum = 0;
      for (let y = Math.floor(ya); y < Math.ceil(yb); y++) {
        const wy = Math.min(yb, y + 1) - Math.max(ya, y);
        if (wy <= 0 || y < 0 || y >= h) continue;
        for (let x = Math.floor(xa); x < Math.ceil(xb); x++) {
          const wx = Math.min(xb, x + 1) - Math.max(xa, x);
          if (wx <= 0 || x < 0 || x >= w) continue;
          const i = (y * w + x) * 4, wt = wx * wy;
          sum += (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * wt;
          wsum += wt;
        }
      }
      out[gy * N + gx] = wsum ? sum / wsum : 0;
    }
  }
  return out;
}

// 64-bit pHash of one region as two uint32 words.
function phash(px, w, h, box) {
  const g = grey(px, w, h, box);
  // Separable DCT: rows first (N×K), then columns (K×K).
  const rows = new Float64Array(N * K);
  for (let y = 0; y < N; y++) for (let u = 0; u < K; u++) {
    let s = 0; const c = COS[u];
    for (let x = 0; x < N; x++) s += g[y * N + x] * c[x];
    rows[y * K + u] = s;
  }
  const coef = new Float64Array(K * K);
  for (let v = 0; v < K; v++) for (let u = 0; u < K; u++) {
    let s = 0; const c = COS[v];
    for (let y = 0; y < N; y++) s += rows[y * K + u] * c[y];
    coef[v * K + u] = s;
  }
  const vals = ORDER.map(([u, v]) => coef[v * K + u]);
  const med = [...vals].sort((a, b) => a - b)[32];
  let lo = 0, hi = 0;
  for (let i = 0; i < 64; i++) if (vals[i] > med) { if (i < 32) lo |= 1 << i; else hi |= 1 << (i - 32); }
  return [lo >>> 0, hi >>> 0];
}

// Fingerprint of a card picture: [full lo, full hi, art lo, art hi] for the given game's layout.
// px: RGBA pixels of the card only (corner to corner, upright), any size.
export function cardHash(px, w, h, game) {
  return [...phash(px, w, h, REGIONS.full), ...phash(px, w, h, REGIONS.art[game] || REGIONS.art.mtg)];
}

export function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// Nearest cards in an index (Uint32Array, 4 words per card) to a probe fingerprint.
// Returns [{ i, full, art, d }] best first, d = full + art bit differences (0…128).
export function nearest(index, probe, top = 8) {
  const [a, b, c, d] = probe;
  const n = index.length >>> 2;
  const best = [];
  let worst = 129;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const full = popcount(index[j] ^ a) + popcount(index[j + 1] ^ b);
    if (full >= worst) continue;
    const art = popcount(index[j + 2] ^ c) + popcount(index[j + 3] ^ d);
    const dist = full + art;
    if (dist >= worst) continue;
    best.push({ i, full, art, d: dist });
    best.sort((x, y) => x.d - y.d);
    if (best.length > top) best.pop();
    if (best.length === top) worst = best[top - 1].d;
  }
  return best;
}
