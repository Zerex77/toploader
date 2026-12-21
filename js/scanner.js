// Card recognition: crop the card from a camera frame, OCR the name and number bands,
// then look the card up. Runs fully in the browser with Tesseract.js.
import { searchPokemon, identifyPokemon, loadPokemonNames, nameScore } from './api/pokemon.js';
import { rankByImage } from './match.js';
import { findCard, extractCard } from './detect.js';

// A card was found if the best rectangle scores at least this (empty frames score well below).
export const MIN_CARD_SCORE = 1.45;
export { findCard, extractCard };

import { searchMtg, mtgBySetNumber } from './api/mtg.js';

// Two readers so the name and the number are read at the same time.
const workers = { text: null, digits: null };

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the text reader'));
    document.head.appendChild(s);
  });
}

export function getOcr(kind = 'text') {
  if (!workers[kind]) {
    workers[kind] = (async () => {
      await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      const w = await window.Tesseract.createWorker('eng');
      await w.setParameters(kind === 'digits'
        ? { tessedit_pageseg_mode: '11', tessedit_char_whitelist: '0123456789/' }
        : { tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      return w;
    })().catch(e => { workers[kind] = null; throw e; });
  }
  return workers[kind];
}

// Each reader handles one image at a time; queue per reader.
const queues = { text: Promise.resolve(), digits: Promise.resolve() };
function ocr(canvas, { digits = false, psm } = {}) {
  const kind = digits ? 'digits' : 'text';
  const job = queues[kind].then(async () => {
    const w = await getOcr(kind);
    if (!digits) await w.setParameters({ tessedit_pageseg_mode: String(psm || 6) });
    return (await w.recognize(canvas)).data.text || '';
  });
  queues[kind] = job.catch(() => {});
  return job;
}

// How the video is drawn in its box: 'contain' shows the camera's whole picture (the scanner's default),
// 'cover' fills the box by cutting the sides off.
export const fitScale = (video, cw, ch) => (video.dataset.fit === 'cover' ? Math.max : Math.min)(cw / video.videoWidth, ch / video.videoHeight);

// Map the on-screen card frame to video pixels.
export function cropCard(video, container, frame) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = container.clientWidth, ch = container.clientHeight;
  const scale = fitScale(video, cw, ch);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const cr = container.getBoundingClientRect(), fr = frame.getBoundingClientRect();
  const sx = (fr.left - cr.left - ox) / scale, sy = (fr.top - cr.top - oy) / scale;
  const sw = fr.width / scale, sh = fr.height / scale;
  const out = document.createElement('canvas');
  out.width = 630; out.height = 880;
  out.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return out;
}

// Everything the camera shows on screen (video pixels), plus where the frame sits in it.
// The card is searched for in the whole view, so it's found wherever it's held.
export function viewRegion(video, container, frame) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = container.clientWidth, ch = container.clientHeight;
  const scale = fitScale(video, cw, ch);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const x0 = Math.max(0, -ox / scale), y0 = Math.max(0, -oy / scale);
  const region = { x: x0, y: y0, w: Math.min(vw, (cw - ox) / scale) - x0, h: Math.min(vh, (ch - oy) / scale) - y0, scale, ox, oy };
  const cr = container.getBoundingClientRect(), fr = frame.getBoundingClientRect();
  const prefer = { x: (fr.left - cr.left - ox) / scale, y: (fr.top - cr.top - oy) / scale, w: fr.width / scale, h: fr.height / scale };
  return { region, prefer };
}

// The part of the video under the on-screen frame, grown by `pad` on every side (in video pixels).
// The card finder searches this area, so the card doesn't have to sit exactly in the corners.
export function videoRegion(video, container, frame, pad = 0.14) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = container.clientWidth, ch = container.clientHeight;
  const scale = fitScale(video, cw, ch);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const cr = container.getBoundingClientRect(), fr = frame.getBoundingClientRect();
  let x = (fr.left - cr.left - ox) / scale, y = (fr.top - cr.top - oy) / scale;
  let w = fr.width / scale, h = fr.height / scale;
  x -= w * pad; y -= h * pad; w *= 1 + 2 * pad; h *= 1 + 2 * pad;
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  return { x: x0, y: y0, w: Math.min(vw, x + w) - x0, h: Math.min(vh, y + h) - y0, scale, ox, oy };
}

// Find the card in a photo (any framing); fall back to a centered crop.
export async function cropFromFile(file) {
  const img = await createImageBitmap(file);
  const det = findCard(img, { x: 0, y: 0, w: img.width, h: img.height }, { width: 240 });
  if (det && det.score >= MIN_CARD_SCORE) return extractCard(img, det);
  const out = document.createElement('canvas');
  out.width = 630; out.height = 880;
  const target = 63 / 88, ratio = img.width / img.height;
  let sw = img.width, sh = img.height;
  if (ratio > target) sw = img.height * target; else sh = img.width / target;
  out.getContext('2d').drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, 630, 880);
  return out;
}

// Cut a band from the card (fractions of width/height), upscale, grayscale and stretch contrast
// (2nd–98th percentile, which copes with glare better than a fixed curve).
function band(card, x, y, w, h, scale = 2) {
  const c = document.createElement('canvas');
  const sw = card.width * w, sh = card.height * h;
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(card, card.width * x, card.height * y, sw, sh, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const v = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0; d[i] = v; hist[v]++; }
  const total = d.length / 4;
  let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, ((d[i] - lo) / span) * 255)); d[i] = v; sum += v; }
  const invert = sum / total < 110; // light text on dark: flip so text is dark
  for (let i = 0; i < d.length; i += 4) { const v = invert ? 255 - d[i] : d[i]; d[i] = d[i + 1] = d[i + 2] = v; }
  g.putImageData(img, 0, 0);
  return c;
}

const NOISE = /\b(BASIC|STAGE\s*[12I]|STAGE|TRAINER|SUPPORTER|ITEM|EVOLVES|FROM|ENERGY|HP|LV|POK[EÉ]MON|PUT|ON|THE|ex)\b/gi;

// Candidate name lines from the top-band text (numbers, HP and card-type words removed).
export function nameLines(top) {
  return top.split('\n').map(line => {
    let l = line.replace(/\d+/g, ' ').replace(NOISE, ' ').replace(/[^A-Za-zÀ-ÿ' .\-]/g, ' ');
    l = l.split(/\s+/).filter(w => w.length >= 3 || /^(ex|v|gx)$/i.test(w)).join(' ');
    return l.trim();
  }).filter(l => l.length >= 3);
}

export function parsePokemon(top, bottom) {
  let name = top.split('\n').map(l => l.replace(/\bHP\s*\d+.*$/i, '').replace(/\d+/g, '').replace(NOISE, ' ').replace(/[^A-Za-zÀ-ÿ' .\-]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(l => l.length >= 3).sort((a, b) => b.length - a.length)[0] || '';
  // Re-attach common suffixes the noise filter strips.
  if (/\bex\b/.test(top) && !/ ex$/i.test(name)) name += ' ex';
  else if (/\bVMAX\b/.test(top)) name = name.replace(/\s*VMAX$/i, '') + ' VMAX';
  else if (/\bVSTAR\b/.test(top)) name = name.replace(/\s*VSTAR$/i, '') + ' VSTAR';
  const m = bottom.replace(/[oO](?=\d)|(?<=\d)[oO]/g, '0').match(/([A-Z]{0,3}\d{1,3})\s*[\/|]\s*([A-Z]{0,3}\d{2,3})/);
  return { name: name.trim(), number: m ? m[1] : null, setTotal: m && /^\d+$/.test(m[2]) ? Number(m[2]) : null };
}

export function parseMtg(top, bottom) {
  const name = top.split('\n').map(l => l.replace(/[{}0-9@©®™•·|_~=+*#$%^&()[\]<>]/g, ' ').trim().replace(/(\s+[A-Za-z]{1,2})+$/, '').replace(/\s+/g, ' ').trim())
    .filter(l => /[A-Za-z]{3,}/.test(l)).sort((a, b) => b.length - a.length)[0] || '';
  const flat = bottom.replace(/\n/g, ' ');
  const set = (flat.match(/\b([A-Z0-9]{3,4})\s*[•·.\-*]?\s*(EN|JP|DE|FR|IT|ES|PT)\b/) || [])[1] || null;
  const num = (flat.match(/\b(\d{1,4})(?:\s*\/\s*\d{1,4})?\b/) || [])[1] || null;
  return { name, set, number: num ? num.replace(/^0+(?=\d)/, '') : null };
}

// Just the printing line at the bottom left of a modern Magic card ("0214 R" / "KLD • EN"):
// tells apart printings that share the same art (a set release, its promo, a reprint).
export async function readMtgPrinting(card) {
  const b = band(card, 0.02, 0.88, 0.6, 0.1, 3);
  const [b1, b2] = await Promise.all([ocr(b, { psm: 11 }), ocr(b, { digits: true })]);
  const r = parseMtg('', b1 + '\n' + b2);
  return { set: r.set, number: r.number };
}

// Returns {read, raw, candidates}
export async function recognize(card, game) {
  if (game === 'pokemon') {
    loadPokemonNames();
    // The name sits top-left: read it as one line from two slightly different strips (one of them
    // lands on it even if the card was found a little loose or tight). The number is read in parallel.
    const line = findTextLine(card, 0.04, 0.0, 0.66, 0.26);
    const [a, b, num] = await Promise.all([
      ocr(line ? band(card, 0.04, line.y, 0.62, line.h, 3) : band(card, 0.04, 0.05, 0.62, 0.10, 3), { psm: 7 }),
      ocr(line ? band(card, 0.04, 0.05, 0.62, 0.10, 3) : band(card, 0.04, 0.015, 0.62, 0.10, 3), { psm: 7 }),
      readPokeNumber(card),
    ]);
    const top = a + '\n' + b;
    const bottom = num.raw, m = num.m;
    const lines = [...new Set([...nameLines(a), ...nameLines(b)])];
    const read = { name: lines[0] || '', number: m ? m[1] : null, setTotal: m ? Number(m[2]) : null };
    const res = await identifyPokemon({ lines, number: read.number, setTotal: read.setTotal, scanCanvas: card, rankByImage }).catch(e => { console.warn(e); return { candidates: [], confident: false }; });
    if (res.matchedName) read.name = res.matchedName;
    let { candidates, confident } = res;
    // Number read without its slash ("4675" for 46/75): match it against the candidates' number+total.
    if (!read.number && candidates.length > 1) {
      // The "/" is often read as 1 or dropped, and one digit can be off: allow one edit, but only
      // accept it when exactly one of this card's printings fits.
      const digits = (bottom.match(/\d{3,8}/g) || []);
      const fits = c => {
        if (!c.setTotal) return false;
        const pats = [unpad(c.number) + String(c.setTotal), unpad(c.number) + '1' + String(c.setTotal)];
        return digits.some(d => pats.some(p => d.includes(p) || (Math.abs(d.length - p.length) <= 1 && editDistance(d, p) <= 1)));
      };
      const hit = candidates.filter(fits);
      if (hit.length === 1) { candidates = [hit[0], ...candidates.filter(c => c !== hit[0])]; confident = true; read.number = hit[0].number; read.setTotal = hit[0].setTotal; }
    }
    return { read, raw: { top, bottom }, candidates: candidates.slice(0, 24), confident, debug: res.scores };
  }
  const topBand = band(card, 0.04, 0.025, 0.8, 0.1, 2.5);
  const botBand = band(card, 0.02, 0.88, 0.6, 0.1, 3);
  const [top, b1, b2] = await Promise.all([ocr(topBand), ocr(botBand, { psm: 11 }), ocr(botBand, { digits: true })]);
  const bottom = b1 + '\n' + b2;
  const read = parseMtg(top, bottom);
  let candidates = [];
  if (read.set && read.number) {
    const exact = await mtgBySetNumber(read.set, read.number).catch(() => null);
    if (exact) candidates = [exact];
  }
  // Try each line we read as a name until Scryfall's fuzzy match finds the card.
  const lines = [read.name, ...top.split('\n').map(l => l.replace(/[^A-Za-z',\- ]/g, ' ').replace(/\s+/g, ' ').trim())].filter(l => l && l.length >= 3);
  for (const line of [...new Set(lines)].slice(0, 3)) {
    const prints = await searchMtg(line).catch(() => []);
    if (prints.length) {
      if (!read.name || read.name !== prints[0].name) read.name = prints[0].name;
      for (const p of prints) if (!candidates.some(c => c.key === p.key)) candidates.push(p);
      break;
    }
  }
  if (read.set) candidates.sort((a, b) => (b.setCode === read.set) - (a.setCode === read.set) || (b.number === read.number) - (a.number === read.number));
  // Several printings of one MTG card: let the picture decide between them.
  if (candidates.length > 1 && !(read.set && candidates[0].setCode === read.set)) {
    const ranked = await rankByImage(card, candidates.slice(0, 30), c => c.image).catch(() => null);
    if (ranked?.length) candidates = [...ranked.map(r => r.item), ...candidates.slice(30)];
    const conf = ranked && ranked.length > 1 && ranked[0].score >= 0.45 && ranked[0].score - ranked[1].score >= 0.08;
    return { read, raw: { top, bottom }, candidates: candidates.slice(0, 24), confident: !!conf || candidates.length === 1 };
  }
  const confident = candidates.length === 1 || !!(read.set && read.number && candidates[0]?.setCode === read.set && String(candidates[0]?.number) === String(read.number));
  return { read, raw: { top, bottom }, candidates: candidates.slice(0, 24), confident };
}

// Find the first line of dark text, name-sized, inside an area of the card (fractions of width/height).
// Returns {y, h} as fractions with some padding, or null. This keeps the name read accurate even
// when the card was found a little loose or tight.
export function findTextLine(card, x, y, w, h) {
  const c = document.createElement('canvas');
  const W = Math.round(card.width * w), H = Math.round(card.height * h);
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(card, card.width * x, card.height * y, W, H, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0;
  const sorted = Array.from(gray).sort((p, q) => p - q);
  const bgLevel = sorted[Math.floor(sorted.length * 0.6)];
  const dark = Math.min(bgLevel - 55, 130);
  const rows = new Float32Array(H);
  for (let yy = 0; yy < H; yy++) { let n = 0; for (let xx = 0; xx < W; xx++) if (gray[yy * W + xx] < dark) n++; rows[yy] = n / W; }
  const minH = card.height * 0.022, maxH = card.height * 0.075;
  let start = -1, gap = 0;
  for (let yy = 0; yy <= H; yy++) {
    const on = yy < H && rows[yy] > 0.04;
    if (on) { if (start < 0) start = yy; gap = 0; continue; }
    if (start >= 0 && ++gap > 2) {
      const end = yy - gap, hh = end - start + 1;
      if (hh >= minH && hh <= maxH) {
        const pad = hh * 0.45;
        return { y: y + Math.max(0, start - pad) / card.height, h: (hh + 2 * pad) / card.height };
      }
      start = -1; gap = 0;
    }
  }
  return null;
}

// Number: sparse read of each bottom corner (old cards print it bottom-right, new ones bottom-left).
async function readPokeNumber(card) {
  let raw = '', m = null;
  for (const [x, w] of [[0.5, 0.49], [0.01, 0.5]]) {
    const t = await ocr(band(card, x, 0.915, w, 0.08, 4), { digits: true });
    raw += t + '\n';
    m = t.match(/(\d{1,3})\s*\/\s*(\d{2,3})/);
    if (m) break;
  }
  return { raw, m };
}

const unpad = n => String(n ?? '').trim().replace(/^0+(?=\d)/, '').toLowerCase();

function editDistance(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return dp[b.length];
}

// Set lock: the pile is from one set, so the card number alone finds the card (one quick read,
// no lookups). Falls back to the name, matched only against that set's cards.
// entry = cached set {set, cards} from sets.js.
export async function recognizeInSet(card, game, entry) {
  const cards = entry.cards;
  let number = null, raw = '';
  if (game === 'pokemon') {
    const r = await readPokeNumber(card);
    raw = r.raw;
    if (r.m) number = r.m[1];
    else {
      // No "/total" visible (some promos/secret layouts): take any number that exists in this set.
      const nums = (r.raw.match(/\d{1,3}/g) || []).filter(n => cards.some(c => unpad(c.number) === unpad(n)));
      if (nums.length === 1) number = nums[0];
    }
  } else {
    const bot = band(card, 0.02, 0.88, 0.6, 0.1, 3);
    raw = await ocr(bot, { digits: true });
    number = parseMtg('', raw).number;
  }
  let hits = number ? cards.filter(c => unpad(c.number) === unpad(number)) : [];
  let name = hits[0]?.name || '';
  if (!hits.length) {
    const top = await ocr(game === 'pokemon' ? band(card, 0.03, 0.02, 0.94, 0.16, 2) : band(card, 0.04, 0.025, 0.8, 0.1, 2.5), { psm: game === 'pokemon' ? 11 : 6 });
    const lines = game === 'pokemon' ? nameLines(top) : [parseMtg(top, '').name];
    const scored = cards.map(c => ({ c, s: Math.max(0, ...lines.map(l => nameScore(l, c.name))) })).filter(x => x.s >= 0.6).sort((a, b) => b.s - a.s);
    if (scored.length) {
      name = scored[0].c.name;
      hits = scored.filter(x => x.c.name === name).map(x => x.c);
    }
  }
  if (hits.length > 1) {
    // Same name more than once in the set (e.g. regular + full art): the picture decides.
    const ranked = await rankByImage(card, hits, c => c.image).catch(() => null);
    if (ranked?.length) hits = ranked.map(r => r.item);
  }
  return { read: { name, number }, raw: { bottom: raw }, candidates: hits.slice(0, 8), confident: hits.length === 1 || (!!number && hits.length > 0) };
}

/* ---------- auto-scan helpers ---------- */

// Small grayscale thumbnail of the framed card: used to detect a steady, sharp card.
export function frameSample(video, container, frame, w = 63, h = 88) {
  // Straight from the video into a tiny canvas (this runs several times a second).
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = container.clientWidth, ch = container.clientHeight;
  const scale = fitScale(video, cw, ch);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const cr = container.getBoundingClientRect(), fr = frame.getBoundingClientRect();
  const c = (frameSample.c ||= document.createElement('canvas'));
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, (fr.left - cr.left - ox) / scale, (fr.top - cr.top - oy) / scale, fr.width / scale, fr.height / scale, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0; i < gray.length; i++) { gray[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0; sum += gray[i]; }
  const mean = sum / gray.length;
  let varSum = 0, edge = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    varSum += (gray[i] - mean) ** 2;
    edge += Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w]);
  }
  const n = (w - 2) * (h - 2);
  return { gray, get big() { return cropCard(video, container, frame); }, contrast: Math.sqrt(varSum / n), sharp: edge / n };
}

export function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
