// Find a trading card inside a camera image, so scanning doesn't depend on lining the card up
// perfectly (and works through toploaders and sleeves).
//
// How: shrink the capture area, find strong straight edges (rows/columns), and score every
// rectangle with card proportions (63×88) by how much its inside edge looks like a card border:
// a solid band of color that clearly differs from what's just outside it. Plastic toploader
// edges have similar color on both sides, so they lose to the real card edge. A few small
// rotations are tried so tilted cards are straightened.

const ASPECT = 63 / 88;
const ANGLES_FULL = [0, -2, 2, -4, 4, -6, 6];

// region: {x, y, w, h} in source pixels. Returns {score, angle, rect: {x,y,w,h} in source px} or null.
export function findCard(source, region, { width = 200, angles = ANGLES_FULL, prefer = null } = {}) {
  const s = width / region.w;
  const W = width, H = Math.round(region.h * s);
  const base = document.createElement('canvas');
  base.width = W; base.height = H;
  const bg = base.getContext('2d', { willReadFrequently: true });
  bg.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, W, H);
  const fill = borderColor(bg.getImageData(0, 0, W, H).data, W, H);
  const work = document.createElement('canvas');
  work.width = W; work.height = H;
  const wg = work.getContext('2d', { willReadFrequently: true });
  let best = null;
  for (const ang of angles) {
    let data;
    if (!ang) data = bg.getImageData(0, 0, W, H).data;
    else {
      wg.setTransform(1, 0, 0, 1, 0, 0);
      wg.fillStyle = `rgb(${fill.join(',')})`;
      wg.fillRect(0, 0, W, H);
      wg.translate(W / 2, H / 2);
      wg.rotate(-ang * Math.PI / 180);
      wg.drawImage(base, -W / 2, -H / 2);
      data = wg.getImageData(0, 0, W, H).data;
    }
    const pref = prefer ? { L: (prefer.x - region.x) * s, T: (prefer.y - region.y) * s, R: (prefer.x + prefer.w - region.x) * s, B: (prefer.y + prefer.h - region.y) * s } : null;
    const d = detectRect(data, W, H, 12, pref);
    if (d && (!best || d.score > best.score + 0.03)) best = { ...d, angle: ang };
  }
  if (!best) return null;
  const r = best.rect;
  return { score: best.score, angle: best.angle, fill, rect: { x: r.L / s, y: r.T / s, w: (r.R - r.L) / s, h: (r.B - r.T) / s }, region };
}

// Several likely card rectangles (best first), for picking by which one matches a real card.
// Same return shape as findCard, as a list.
export function findCards(source, region, { width = 200, angles = ANGLES_FULL, keep = 5 } = {}) {
  const s = width / region.w;
  const W = width, H = Math.round(region.h * s);
  const base = document.createElement('canvas');
  base.width = W; base.height = H;
  const bg = base.getContext('2d', { willReadFrequently: true });
  bg.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, W, H);
  const fill = borderColor(bg.getImageData(0, 0, W, H).data, W, H);
  const work = document.createElement('canvas');
  work.width = W; work.height = H;
  const wg = work.getContext('2d', { willReadFrequently: true });
  const all = [];
  for (const ang of angles) {
    let data;
    if (!ang) data = bg.getImageData(0, 0, W, H).data;
    else {
      wg.setTransform(1, 0, 0, 1, 0, 0);
      wg.fillStyle = `rgb(${fill.join(',')})`;
      wg.fillRect(0, 0, W, H);
      wg.translate(W / 2, H / 2);
      wg.rotate(-ang * Math.PI / 180);
      wg.drawImage(base, -W / 2, -H / 2);
      data = wg.getImageData(0, 0, W, H).data;
    }
    for (const d of detectRect(data, W, H, 12, null, keep) || []) all.push({ ...d, angle: ang });
  }
  all.sort((p, q) => q.score - p.score);
  return all.slice(0, keep * 2).map(b => ({ score: b.score, angle: b.angle, fill, region, rect: { x: b.rect.L / s, y: b.rect.T / s, w: (b.rect.R - b.rect.L) / s, h: (b.rect.B - b.rect.T) / s } }));
}

// Straightened picture of the detected card (630×880 unless a size is given).
export function extractCard(source, det, out = document.createElement('canvas'), OW = 630, OH = 880) {
  const { region, angle, rect, fill } = det;
  out.width = OW; out.height = OH;
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.fillStyle = `rgb(${fill.join(',')})`;
  g.fillRect(0, 0, OW, OH);
  // Map: rotate the region about its center, then take `rect` (region coordinates) to the output.
  const sx = OW / rect.w, sy = OH / rect.h;
  g.setTransform(sx, 0, 0, sy, -rect.x * sx, -rect.y * sy);
  g.translate(region.w / 2, region.h / 2);
  g.rotate(-angle * Math.PI / 180);
  g.drawImage(source, region.x, region.y, region.w, region.h, -region.w / 2, -region.h / 2, region.w, region.h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return out;
}

function borderColor(d, W, H) {
  const rs = [], gs = [], bs = [];
  const push = i => { rs.push(d[i]); gs.push(d[i + 1]); bs.push(d[i + 2]); };
  for (let x = 0; x < W; x += 2) { push(x * 4); push(((H - 1) * W + x) * 4); }
  for (let y = 0; y < H; y += 2) { push(y * W * 4); push((y * W + W - 1) * 4); }
  const med = a => a.sort((p, q) => p - q)[a.length >> 1];
  return [med(rs), med(gs), med(bs)];
}

function detectRect(d, W, H, n = 12, pref = null, keep = 1) {
  const N = W * H;
  const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N);
  for (let i = 0; i < N; i++) { R[i] = d[i * 4]; G[i] = d[i * 4 + 1]; B[i] = d[i * 4 + 2]; }
  // Color gradients.
  const gx = new Float32Array(N), gy = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    gx[i] = (Math.abs(R[i + 1] - R[i - 1]) + Math.abs(G[i + 1] - G[i - 1]) + Math.abs(B[i + 1] - B[i - 1])) / 3;
  }
  for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    gy[i] = (Math.abs(R[i + W] - R[i - W]) + Math.abs(G[i + W] - G[i - W]) + Math.abs(B[i + W] - B[i - W])) / 3;
  }
  const mx = new Float32Array(N);
  for (let i = 0; i < N; i++) mx[i] = Math.max(gx[i], gy[i]);
  const thr = percentile(mx, 0.75);
  const col = new Float32Array(W), row = new Float32Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (gx[i] > thr) col[x] += gx[i];
    if (gy[i] > thr) row[y] += gy[i];
  }
  const cp = peaks(smooth(col), n), rp = peaks(smooth(row), n);
  // Integral images (per channel sum and sum of squares) for fast strip statistics.
  const S = W + 1;
  const I = [new Float64Array(S * (H + 1)), new Float64Array(S * (H + 1)), new Float64Array(S * (H + 1))];
  const I2 = [new Float64Array(S * (H + 1)), new Float64Array(S * (H + 1)), new Float64Array(S * (H + 1))];
  const ch = [R, G, B];
  for (let c = 0; c < 3; c++) {
    const A = ch[c], T = I[c], T2 = I2[c];
    for (let y = 0; y < H; y++) {
      let rs = 0, rs2 = 0;
      for (let x = 0; x < W; x++) {
        const v = A[y * W + x]; rs += v; rs2 += v * v;
        T[(y + 1) * S + x + 1] = T[y * S + x + 1] + rs;
        T2[(y + 1) * S + x + 1] = T2[y * S + x + 1] + rs2;
      }
    }
  }
  const stats = (x0, y0, x1, y1) => {
    x0 = Math.max(0, Math.round(x0)); x1 = Math.min(W, Math.round(x1));
    y0 = Math.max(0, Math.round(y0)); y1 = Math.min(H, Math.round(y1));
    if (x1 - x0 < 1 || y1 - y0 < 1) return null;
    const cnt = (x1 - x0) * (y1 - y0);
    const m = [0, 0, 0]; let sd = 0;
    for (let c = 0; c < 3; c++) {
      const T = I[c], T2 = I2[c];
      const s1 = T[y1 * S + x1] - T[y0 * S + x1] - T[y1 * S + x0] + T[y0 * S + x0];
      const s2 = T2[y1 * S + x1] - T2[y0 * S + x1] - T2[y1 * S + x0] + T2[y0 * S + x0];
      m[c] = s1 / cnt;
      sd += Math.sqrt(Math.max(0, s2 / cnt - m[c] * m[c]));
    }
    return { m, sd: sd / 3 };
  };
  const margin = Math.max(2, W * 0.02);
  let best = null;
  const top = [], outer = [];
  for (let a = 0; a < cp.length; a++) for (let b = a + 1; b < cp.length; b++) {
    const L = cp[a], Rr = cp[b], cw = Rr - L;
    if (cw < W * 0.3 || L < margin || Rr > W - margin) continue;
    for (let c = 0; c < rp.length; c++) for (let e = c + 1; e < rp.length; e++) {
      const T = rp[c], Bb = rp[e], chh = Bb - T;
      if (chh < H * 0.3 || T < margin || Bb > H - margin) continue;
      const asp = cw / chh;
      if (asp < 0.62 || asp > 0.82) continue;
      const bw = Math.max(2, Math.round(cw * 0.03));
      const sides = [
        [[L + 1, T + bw, L + 1 + bw, Bb - bw], [L - 1 - bw, T + bw, L - 1, Bb - bw]],
        [[Rr - 1 - bw, T + bw, Rr - 1, Bb - bw], [Rr + 1, T + bw, Rr + 1 + bw, Bb - bw]],
        [[L + bw, T + 1, Rr - bw, T + 1 + bw], [L + bw, T - 1 - bw, Rr - bw, T - 1]],
        [[L + bw, Bb - 1 - bw, Rr - bw, Bb - 1], [L + bw, Bb + 1, Rr - bw, Bb + 1 + bw]],
      ];
      let sc = 0;
      for (const [inn, out] of sides) {
        const si = stats(...inn), so = stats(...out);
        if (!si) { sc = -1; break; }
        const con = so ? (Math.abs(si.m[0] - so.m[0]) + Math.abs(si.m[1] - so.m[1]) + Math.abs(si.m[2] - so.m[2])) / 3 : 12;
        sc += Math.min(1, con / 45) * (1 - Math.min(1, si.sd / 45));
      }
      if (sc < 0) continue;
      let score = sc / 4 * 2 + Math.max(0, 1 - Math.abs(asp - ASPECT) / 0.1) * 0.5 + (cw * chh) / (W * H) * 0.2;
      if (pref) {
        // Small nudge toward cards near the on-screen frame (the user is aiming there).
        const ix = Math.max(0, Math.min(Rr, pref.R) - Math.max(L, pref.L)), iy = Math.max(0, Math.min(Bb, pref.B) - Math.max(T, pref.T));
        score += 0.25 * (ix * iy) / (cw * chh);
      }
      if (!best || score > best.score) best = { score, rect: { L, T, R: Rr, B: Bb } };
      if (asp > ASPECT - 0.035 && asp < ASPECT + 0.035) outer.push({ score, L, T, R: Rr, B: Bb });
      if (keep > 1) {
        top.push({ score, rect: { L, T, R: Rr, B: Bb } });
        if (top.length > keep * 4) { top.sort((p, q) => q.score - p.score); top.length = keep * 2; }
      }
    }
  }
  if (keep > 1) {
    // Distinct rectangles only (not the same one shifted by a pixel).
    top.sort((p, q) => q.score - p.score);
    const out = [];
    for (const c of top) {
      if (out.some(o => Math.abs(o.rect.L - c.rect.L) + Math.abs(o.rect.R - c.rect.R) + Math.abs(o.rect.T - c.rect.T) + Math.abs(o.rect.B - c.rect.B) < W * 0.06)) continue;
      out.push(c);
      if (out.length >= keep) break;
    }
    return out;
  }
  // The art box and text box are card-ish rectangles inside the card and can score about as well as
  // the card's own edge. If a card-shaped rectangle wraps the winner and scores nearly as well, it's
  // the real card: take the biggest such one.
  if (best) {
    const b = best.rect, tol = W * 0.015, area = (b.R - b.L) * (b.B - b.T);
    let pick = null;
    for (const o of outer) {
      if (o.score < best.score - 0.15) continue;
      if (o.L > b.L + tol || o.T > b.T + tol || o.R < b.R - tol || o.B < b.B - tol) continue;
      const a = (o.R - o.L) * (o.B - o.T);
      if (a < area * 1.15) continue;
      if (!pick || a > pick.a) pick = { a, o };
    }
    if (pick) best = { score: Math.max(best.score, pick.o.score), rect: { L: pick.o.L, T: pick.o.T, R: pick.o.R, B: pick.o.B } };
  }
  return best;
}

function smooth(v) {
  const out = new Float32Array(v.length), k = [1, 2, 3, 2, 1];
  for (let i = 0; i < v.length; i++) {
    let s = 0, w = 0;
    for (let j = -2; j <= 2; j++) { const t = i + j; if (t >= 0 && t < v.length) { s += v[t] * k[j + 2]; w += k[j + 2]; } }
    out[i] = s / w;
  }
  return out;
}

function peaks(v, n) {
  const idx = [];
  for (let i = 2; i < v.length - 2; i++) if (v[i] >= v[i - 1] && v[i] >= v[i + 1] && v[i] > 0) idx.push(i);
  idx.sort((a, b) => v[b] - v[a]);
  const out = [];
  for (const i of idx) {
    if (out.every(j => Math.abs(i - j) > 2)) out.push(i);
    if (out.length >= n) break;
  }
  return out.sort((a, b) => a - b);
}

function percentile(arr, p) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
}
