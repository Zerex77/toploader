// Card recognition: crop the card from a camera frame, OCR the name and number bands,
// then look the card up. Runs fully in the browser with Tesseract.js.
import { searchPokemon, identifyPokemon, loadPokemonNames, nameScore } from './api/pokemon.js';
import { rankByImage } from './match.js';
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

// Map the on-screen card frame to video pixels (video uses object-fit: cover).
export function cropCard(video, container, frame) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = container.clientWidth, ch = container.clientHeight;
  const scale = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const cr = container.getBoundingClientRect(), fr = frame.getBoundingClientRect();
  const sx = (fr.left - cr.left - ox) / scale, sy = (fr.top - cr.top - oy) / scale;
  const sw = fr.width / scale, sh = fr.height / scale;
  const out = document.createElement('canvas');
  out.width = 630; out.height = 880;
  out.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return out;
}

// Fit an uploaded photo into the same 630×880 card canvas (assumes the card fills most of the photo).
export async function cropFromFile(file) {
  const img = await createImageBitmap(file);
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

// Returns {read, raw, candidates}
export async function recognize(card, game) {
  if (game === 'pokemon') {
    loadPokemonNames();
    // Name and number are read in parallel.
    const [top, num] = await Promise.all([ocr(band(card, 0.03, 0.02, 0.94, 0.16, 2), { psm: 11 }), readPokeNumber(card)]);
    const bottom = num.raw, m = num.m;
    const lines = nameLines(top);
    const read = { name: lines[0] || '', number: m ? m[1] : null, setTotal: m ? Number(m[2]) : null };
    const res = await identifyPokemon({ lines, number: read.number, setTotal: read.setTotal, scanCanvas: card, rankByImage }).catch(e => { console.warn(e); return { candidates: [], confident: false }; });
    if (res.matchedName) read.name = res.matchedName;
    return { read, raw: { top, bottom }, candidates: res.candidates.slice(0, 24), confident: res.confident, debug: res.scores };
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

// Number: sparse read of each bottom corner (old cards print it bottom-right, new ones bottom-left).
async function readPokeNumber(card) {
  let raw = '', m = null;
  for (const [x, w] of [[0.5, 0.49], [0.01, 0.5]]) {
    const t = await ocr(band(card, x, 0.82, w, 0.17, 3), { digits: true });
    raw += t + '\n';
    m = t.match(/(\d{1,3})\s*\/\s*(\d{2,3})/);
    if (m) break;
  }
  return { raw, m };
}

const unpad = n => String(n ?? '').trim().replace(/^0+(?=\d)/, '').toLowerCase();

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
  const big = cropCard(video, container, frame);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(big, 0, 0, w, h);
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
  return { gray, big, contrast: Math.sqrt(varSum / n), sharp: edge / n };
}

export function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
