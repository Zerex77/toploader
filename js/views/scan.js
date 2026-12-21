// Camera scanner. Two modes:
//   Single — scan one card and jump to its page (add sheet open).
//   Bulk   — scan a pile hands-free: every card drops into a tray, nothing pops up,
//            duplicates stack, unsure reads are flagged; review and add them all at the end.
// Set lock (bulk): when the pile is from one set, only the card number is read and matched
// against that set's list on the phone — the fastest and most reliable way to scan bulk.
import { activeGame, APP_VERSION } from '../config.js';
import { flash } from '../motion.js';
import { esc, money, toast, modal, confirmBox, debounce, searchIcon } from '../ui.js';
import { cropFromFile, recognize, recognizeInSet, readMtgPrinting, getOcr, frameSample, frameDiff, cropCard, viewRegion, findCard, extractCard, MIN_CARD_SCORE } from '../scanner.js';
import { openSearch, resultRow, binders } from './add.js';
import { addItem, state, save, batch, defaultFinish, priceFor, cacheCard, showPrices } from '../store.js';
import { setScanResult } from '../scanstate.js';
import { loadSet, setDirectory, itemSetId } from '../sets.js';
import { finishLabel } from '../api/cards.js';
import { loadPokemonNames } from '../api/pokemon.js';
import { mtgBySetNumber } from '../api/mtg.js';
import { loadIndex, indexReady, recognizeByPicture } from '../cardindex.js';
import { getRecord } from '../store.js';
import { norm, isBasic } from '../decklist.js';
import { saveDeckRecord } from '../deckops.js';

let root, stream = null, game, busy = false;
let timer = null, prevGray = null, stable = 0, lastShot = null, lastShotAt = 0, needChange = false, missStreak = 0;
let absentTicks = 0, lastDet = null, steadyFrames = 0, noCardSteady = 0, lastCapture = null, lastRead = '', ro = null;
let lockEntry = null, flashUntil = 0;
// Pile mode reads cards in the background: the camera keeps catching new cards while earlier ones
// are still being identified, so a fast hand or a feeder never waits on a slow read.
const feed = { q: [], running: 0, seq: 0, wake: null, times: [], sawMotion: false };
const FEED_MAX = 6;      // captures waiting or being read; past this the camera holds until it catches up
const FEED_PAR = 2;      // reads at once (most of a read is waiting on the network)

const autoOn = () => state.settings.autoScan !== false;
// Pile mode doesn't scan until you tap Start (setting up a phone stand shouldn't scan the table),
// and pauses itself when no new card shows up for a while.
let pileOn = false, pileIdleSince = 0;
const PILE_IDLE_MS = 45000;
const pileGated = () => bulk() && autoOn();
// Deck check (#/scan/check/<deck id>): scan a real deck to compare it with the saved one. Uses pile
// mode with its own tray, so it never mixes with cards being added to the collection.
let checkId = null;
const bulk = () => !!checkId || (state.settings.scanMode || (state.settings.rapid ? 'bulk' : 'single')) === 'bulk';
const session = () => checkId
  ? (state.checkSession?.deckId === checkId ? state.checkSession : (state.checkSession = { deckId: checkId, items: [], lock: null, finishMode: null, recent: [] }))
  : (state.scanSession ||= { items: [], lock: null, finishMode: null, recent: [] });

export async function render(el, param = '') {
  pileOn = false;
  root = el;
  checkId = param.startsWith('check/') ? param.slice(6) : null;
  const checkDeck = checkId ? getRecord(checkId)?.data : null;
  if (checkId && !checkDeck) checkId = null;
  game = checkDeck?.game || activeGame();
  { const s0 = session(); s0.items = s0.items.filter(i => !i.pending); }
  loadIndex(game).catch(() => {});
  document.body.classList.add('scanning');
  root.innerHTML = `
    <div class="scan-wrap">
      <div class="scanner" id="sc-box">
        <video id="sc-video" playsinline muted autoplay></video>
        <div class="frame" id="sc-frame" aria-hidden="true">
          <i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i>
          <div class="beam" id="sc-beam"></div>
        </div>
        <div class="found" id="sc-found" aria-hidden="true"></div>
      </div>
      <div class="scan-top">
        <a class="icon-btn" href="#/home" aria-label="Close scanner"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></a>
        <div class="seg glass" id="sc-game"><button data-g="pokemon" class="${game === 'pokemon' ? 'on' : ''}">Pokémon</button><button data-g="mtg" class="${game === 'mtg' ? 'on' : ''}">MTG</button></div>
        <div class="row" style="gap:8px">
          <button class="icon-btn lens-btn" id="sc-lens" hidden aria-label="Camera zoom" title="Camera zoom">1×</button>
          <label class="icon-btn" aria-label="Scan from a photo" title="Scan from a photo"><input type="file" accept="image/*" id="sc-file" hidden><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14"/><circle cx="12" cy="12" r="3.5"/></svg></label>
          <button class="icon-btn" id="sc-help" aria-label="How scanning works" title="How scanning works"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17v.5"/></svg></button>
        </div>
      </div>
      ${checkDeck ? `<div class="check-banner glass"><div class="grow"><b>Checking ${esc(checkDeck.name)}</b><small>Scan every card in the real deck. Basic lands are optional.</small></div><a class="btn sm" href="#/deck/${encodeURIComponent(checkId)}">Cancel</a></div>` : ''}
      <div class="scan-status glass" id="sc-hint" role="status">Starting camera…</div>
      <div class="scan-dock" id="sc-dock">
        <div id="sc-out"></div>
        <div id="sc-tray"></div>
        <div class="shutter-row"><button class="shutter" id="sc-shoot" aria-label="Scan card now" disabled></button></div>
        <div class="scan-opts glass">
          <div class="seg" id="sc-mode" role="radiogroup" aria-label="Scan mode" ${checkDeck ? 'hidden' : ''}><button data-m="single" role="radio">One card</button><button data-m="bulk" role="radio">Pile</button></div>
          <button id="sc-lock" type="button" title="Scanning cards from one set? Lock it for faster, more accurate reads"></button>
          <button id="sc-search" type="button">Search</button>
        </div>
        <div class="mode-help" id="sc-mode-help"></div>
      </div>
    </div>`;

  root.querySelector('#sc-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g; state.settings.scanGame = game; save();
    loadIndex(game).catch(() => {});
    root.querySelectorAll('#sc-game button').forEach(x => x.classList.toggle('on', x === b));
    if (session().lock && session().lock.game !== game) setLock(null);
    resume(); drawOpts(); drawTray();
  };
  root.querySelector('#sc-mode').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    state.settings.scanMode = b.dataset.m; delete state.settings.rapid; save();
    root.querySelector('#sc-out').innerHTML = '';
    pileOn = false;
    resume(); drawOpts(); drawTray(); drawShutter(); hint();
  };
  root.querySelector('#sc-lock').onclick = pickLock;
  root.querySelector('#sc-help').onclick = () => coach();
  root.querySelector('#sc-lens').onclick = nextLens;
  root.querySelector('#sc-shoot').onclick = () => pileGated() ? togglePile() : shoot();
  root.querySelector('#sc-file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const bmp = await createImageBitmap(f).catch(() => null);
    analyze(await cropFromFile(f), { manual: true, frame: bmp ? { src: bmp, region: { x: 0, y: 0, w: bmp.width, h: bmp.height } } : null });
  };
  root.querySelector('#sc-search').onclick = () => openSearch({ game, onPick: bulk() ? c => { addToTray(c, { conf: true }); } : undefined });
  root.querySelector('#sc-out').addEventListener('click', e => {
    if (e.target.closest('#sc-next')) { root.querySelector('#sc-out').innerHTML = ''; resume(); return; }
    const row = e.target.closest('[data-key]'); if (!row) return;
    const c = (analyze.results || []).find(r => r.key === row.dataset.key);
    if (c) { root.querySelector('#sc-out').innerHTML = ''; jumpTo(c, []); }
  });
  root.querySelector('#sc-tray').addEventListener('click', onTrayClick);
  // Warm everything up while the camera starts.
  getOcr('text').catch(() => {}); getOcr('digits').catch(() => {});
  if (game === 'pokemon') loadPokemonNames();
  drawOpts(); drawTray();
  // Size the frame to the real space between the top controls and the dock (and keep it there).
  ro = new ResizeObserver(layoutFrame);
  ro.observe(root.querySelector('#sc-dock'));
  ro.observe(root.querySelector('.scan-wrap'));
  layoutFrame();
  if (session().lock) setLock(session().lock, { quiet: true });
  if (!state.settings.scanCoached) coach();
  startCamera();
}

export function leave() { stopCamera(); ro?.disconnect(); document.body.classList.remove('scanning'); }

// The guide frame is an exact card shape (63×88) placed in the free space, so what you line up
// is what the scanner looks at.
function layoutFrame() {
  const wrap = root?.querySelector('.scan-wrap');
  if (!wrap) return;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  const topEl = root.querySelector('.scan-top'), hintEl = root.querySelector('#sc-hint'), dock = root.querySelector('#sc-dock');
  const top = Math.max(topEl.offsetTop + topEl.offsetHeight, hintEl.offsetTop + hintEl.offsetHeight) + 14;
  const bottom = dock.offsetTop - 14;
  const availH = Math.max(160, bottom - top), availW = W - 48;
  let h = Math.min(availH, availW * 88 / 63), w = h * 63 / 88;
  // Keep the guide inside the camera picture (it no longer fills the whole screen).
  const v = root.querySelector('#sc-video');
  if (v?.videoWidth) {
    const k = Math.min(W / v.videoWidth, H / v.videoHeight), vh = v.videoHeight * k, vt = (H - vh) / 2;
    const t2 = Math.max(top, vt + 8), b2 = Math.min(bottom, vt + vh - 8);
    if (b2 - t2 > 160 && b2 - t2 < availH) { const hh = Math.min(h, b2 - t2); h = hh; w = h * 63 / 88; return place(w, h, t2 + (b2 - t2 - h) / 2); }
  }
  return place(w, h, top + (availH - h) / 2);
  function place(w, h, y) {
  const f = root.querySelector('#sc-frame');
  f.style.width = `${Math.round(w)}px`; f.style.height = `${Math.round(h)}px`;
  f.style.left = `${Math.round((W - w) / 2)}px`; f.style.top = `${Math.round(y)}px`;
  }
}

// Outline the card where it was found on screen.
function showFound(det) {
  const el = root?.querySelector('#sc-found');
  if (!el) return;
  if (!det) { el.classList.remove('on'); return; }
  const v = root.querySelector('#sc-video');
  const reg = det.region, { scale, ox, oy } = reg;
  const cx = det.rect.x + det.rect.w / 2 - reg.w / 2, cy = det.rect.y + det.rect.h / 2 - reg.h / 2;
  const a = det.angle * Math.PI / 180;
  const qx = reg.x + reg.w / 2 + cx * Math.cos(a) - cy * Math.sin(a);
  const qy = reg.y + reg.h / 2 + cx * Math.sin(a) + cy * Math.cos(a);
  const w = det.rect.w * scale, h = det.rect.h * scale;
  el.style.cssText = `width:${w}px;height:${h}px;left:${qx * scale + ox - w / 2}px;top:${qy * scale + oy - h / 2}px;transform:rotate(${det.angle}deg)`;
  el.classList.add('on');
  void v;
}

function hint(text, lock = false) {
  const h = root?.querySelector('#sc-hint');
  if (!h) return;
  if (!text && Date.now() < flashUntil) return;
  const t = text || (autoOn() ? (bulk() ? (pileOn ? 'Swap in the next card' : 'Set up, then tap Start') : 'Hold a card inside the corners') : 'Line up the card, then tap the button');
  h.innerHTML = `<i></i>${esc(t)}`;
  h.classList.toggle('lock', lock);
}

function drawOpts() {
  if (!root?.isConnected) return;
  root.querySelectorAll('#sc-mode button').forEach(b => { const on = b.dataset.m === (bulk() ? 'bulk' : 'single'); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  root.querySelector('#sc-mode-help').textContent = bulk()
    ? 'Pile: keep swapping cards. Each one lands in the tray, then add them all at once.'
    : 'One card: hold it in the frame. Its page opens as soon as it\'s read.';
  const lk = root.querySelector('#sc-lock');
  const l = session().lock;
  lk.style.display = bulk() ? '' : 'none';
  lk.classList.toggle('on', !!l);
  lk.textContent = l ? `✓ ${l.short || l.name}` : 'Same set?';
  lk.setAttribute('aria-label', l ? `Locked to ${l.name}. Tap to change` : 'Lock to one set for faster scanning');
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { hint('Camera not available here. Use a photo instead.'); return; }
  try {
    const want = lens.opts.find(o => o.label === state.settings.scanLens) || null;
    stream = await openStream(want);
    const v = root.querySelector('#sc-video');
    v.dataset.fit = 'contain';
    v.srcObject = stream;
    await v.play().catch(() => {});
    v.onloadedmetadata = () => layoutFrame();
    layoutFrame();
    await setupLenses(want);
    root.querySelector('#sc-shoot').disabled = false;
    drawShutter();
    hint();
    timer = setInterval(tick, 140);
    keepAwake(true);
  } catch (e) {
    hint(e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in your browser settings, or use a photo.' : 'Could not start the camera. Use a photo instead.');
  }
}

/* ---------- lenses & zoom ---------- */
// A phone on a stand sits close to the card. Showing the camera's whole picture helps, and on
// iPhones with an ultra-wide lens "0.5×" fits a close card fully (Pro models also focus closer on it).
const lens = { opts: [], i: 0 };
async function openStream(opt) {
  const base = { width: { ideal: 1920 }, height: { ideal: 1440 }, focusMode: 'continuous' };
  const video = opt?.id ? { ...base, deviceId: { exact: opt.id } } : { ...base, facingMode: { ideal: 'environment' } };
  let st;
  try { st = await navigator.mediaDevices.getUserMedia({ video, audio: false }); }
  catch (e) { if (!opt?.id) throw e; st = await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: { ideal: 'environment' } }, audio: false }); }
  const tr = st.getVideoTracks()[0];
  const caps = tr?.getCapabilities?.() || {};
  if (caps.zoom) {
    const z = Math.min(caps.zoom.max, Math.max(caps.zoom.min, opt?.zoom || 1));
    await tr.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
  }
  return st;
}
async function setupLenses(current) {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.label);
    const back = devs.filter(d => !/front|user|facetime/i.test(d.label));
    const uw = back.find(d => /ultra ?wide/i.test(d.label));
    const main = back.find(d => /^back camera$/i.test(d.label.trim())) || back.find(d => !/ultra|tele|dual|triple/i.test(d.label));
    const caps = stream?.getVideoTracks()[0]?.getCapabilities?.() || {};
    const opts = [];
    if (uw) opts.push({ label: '0.5×', id: uw.deviceId });
    opts.push({ label: '1×', id: main?.deviceId || null });
    if (caps.zoom && caps.zoom.max >= 2 && (!current || current.label !== '0.5×')) opts.push({ label: '2×', id: main?.deviceId || null, zoom: 2 });
    else if (lens.opts.some(o => o.label === '2×')) opts.push(lens.opts.find(o => o.label === '2×'));
    lens.opts = opts;
    lens.i = Math.max(0, opts.findIndex(o => o.label === (current?.label || '1×')));
  } catch { lens.opts = []; }
  const b = root?.querySelector('#sc-lens');
  if (b) { b.hidden = lens.opts.length < 2; b.textContent = lens.opts[lens.i]?.label || '1×'; }
}
async function nextLens() {
  if (lens.opts.length < 2) return;
  const opt = lens.opts[(lens.i + 1) % lens.opts.length];
  state.settings.scanLens = opt.label; save();
  stopCamera();
  await startCamera();
}

function stopCamera() {
  clearInterval(timer); timer = null;
  keepAwake(false);
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

function frameColor(c) {
  const f = root?.querySelector('#sc-frame');
  if (!f) return;
  f.classList.toggle('locked', c === 'ok');
  f.classList.toggle('miss', c === 'miss');
  const beam = root.querySelector('#sc-beam');
  if (beam) beam.style.display = c === 'ok' ? 'none' : '';
}

function resume() { prevGray = null; stable = 0; needChange = false; missStreak = 0; analyze.paused = false; drawShutter(); }

// Auto-scan loop (4× a second):
//   1. Look for a card in the area around the frame (fast, small image).
//   2. When it's found in the same place twice in a row, capture: find it again precisely,
//      straighten it, and read it.
//   3. If nothing card-shaped is found but the frame is steady and busy (e.g. a full-art card on
//      a matching background), capture the frame itself after about a second.
// After a successful read in Pile mode, wait for the card to be swapped before reading again,
// so a card is never counted twice but identical duplicates still are.
function tick() {
  if (!root?.isConnected) return stopCamera();
  if (!autoOn() || (busy && !bulk()) || analyze.paused || document.hidden || document.querySelector('.modal-bg, .coach')) return;
  if (pileGated() && !pileOn) return;
  if (pileGated() && Date.now() - pileIdleSince > PILE_IDLE_MS && !feed.running && !feed.q.length) { togglePile(false); hint('Paused · no new cards for a while'); return; }
  if (!bulk() && (tick.n = (tick.n || 0) + 1) % 2) return; // one card at a time doesn't need the fast pace
  if (bulk() && feed.q.length + feed.running >= FEED_MAX) { hint(`Catching up · ${feed.q.length + feed.running} reading`, true); return; }
  const v = root.querySelector('#sc-video');
  if (!v?.videoWidth) return;
  const box = root.querySelector('#sc-box'), frame = root.querySelector('#sc-frame');
  const s = frameSample(v, box, frame);
  const moving = prevGray ? frameDiff(s.gray, prevGray) : 99;
  prevGray = s.gray;
  const { region, prefer } = viewRegion(v, box, frame);
  const det = findCard(v, region, { width: 160, angles: [0, -3, 3], prefer });
  const found = det && det.score >= MIN_CARD_SCORE ? det : null;
  showFound(found);
  if (needChange) {
    // Waiting for the next card: the old one has to leave (or move a lot) first.
    // A blink of the detector isn't a swap: the card must be gone for 2 checks, or the view must change a lot.
    absentTicks = found ? 0 : absentTicks + 1;
    // A feeder pushes the next card straight in, with no empty moment: a burst of motion that then
    // settles counts as a new card too (so two identical cards in a row are both counted).
    if (moving >= 16) feed.sawMotion = true;
    if (absentTicks >= 2 || frameDiff(s.gray, lastShot) >= 22 || (feed.sawMotion && moving < 8)) { needChange = false; absentTicks = 0; feed.sawMotion = false; lastDet = null; steadyFrames = 0; }
    else if (missStreak > 0 && missStreak < 3 && Date.now() - lastShotAt > 1200) needChange = false; // keep retrying a card that wasn't read
    else return;
  }
  if (found) {
    const same = lastDet && Math.abs(found.rect.x - lastDet.rect.x) < found.rect.w * 0.05 && Math.abs(found.rect.w - lastDet.rect.w) < found.rect.w * 0.05;
    steadyFrames = same && moving < 10 ? steadyFrames + 1 : 0;
    lastDet = found; noCardSteady = 0;
    frameColor('ok');
    // Pile mode waits one beat longer: a card pushed in by hand or a feeder is often still settling.
    if (steadyFrames < (bulk() ? 2 : 1)) { hint('Hold still…', true); return; }
    capture(v, region, prefer, s);
  } else {
    lastDet = null; steadyFrames = 0;
    frameColor('');
    noCardSteady = s.contrast >= 22 && moving < 6 ? noCardSteady + 1 : 0;
    if (!bulk() && noCardSteady >= 4) {
      noCardSteady = 0; lastShot = s.gray; lastShotAt = Date.now(); needChange = true; feed.sawMotion = false;
      if (bulk()) { const sm = shrink(snap(v), region); enqueue(cropCard(v, box, frame), { src: sm.src, region: sm.region }, s); }
      else analyze(s.big, { manual: false, frame: { src: snap(v), region } });
    }
    else if (!busy) hint();
  }
}

// Freeze the current video frame, so every crop the picture matcher tries comes from the same moment.
function snap(v) {
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  return c;
}

function capture(v, region, prefer, sample) {
  // Precise pass on the full-resolution frame, with tilt correction.
  flash(root.querySelector('#sc-frame'));
  const src = snap(v);
  const det = findCard(src, region, { width: 280, prefer });
  const ok = det && det.score >= MIN_CARD_SCORE;
  const card = ok ? extractCard(src, det) : cropCard(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame'));
  lastShot = sample?.gray || lastShot; lastShotAt = Date.now(); needChange = true; steadyFrames = 0; feed.sawMotion = false;
  if (bulk()) { const sm = shrink(src, region, ok ? det : null); return enqueue(card, sm, sample); }
  analyze(card, { manual: false, frame: { src, region, guess: ok ? det : null } });
}

function togglePile(on = !pileOn) {
  pileOn = on;
  if (on) { resume(); pileIdleSince = Date.now(); navigator.vibrate?.(15); }
  drawShutter(); hint();
}

// Pile mode with auto-scan: the round button is Start / Pause. Otherwise it takes a picture.
function drawShutter() {
  const b = root?.querySelector('#sc-shoot');
  if (!b) return;
  const gated = pileGated();
  b.classList.toggle('is-play', gated && !pileOn);
  b.classList.toggle('is-pause', gated && pileOn);
  b.setAttribute('aria-label', gated ? (pileOn ? 'Pause scanning' : 'Start scanning') : 'Scan card now');
  let lab = root.querySelector('#sc-shoot-lab');
  if (!lab) { lab = document.createElement('div'); lab.id = 'sc-shoot-lab'; lab.className = 'shutter-lab'; b.after(lab); }
  lab.textContent = gated ? (pileOn ? 'Pause' : 'Start') : '';
  lab.hidden = !gated;
}

function shoot() {
  const v = root.querySelector('#sc-video');
  if (!v.videoWidth) return;
  navigator.vibrate?.(15);
  const box = root.querySelector('#sc-box'), frame = root.querySelector('#sc-frame');
  const { region, prefer } = viewRegion(v, box, frame);
  const src = snap(v);
  const det = findCard(src, region, { width: 280, prefer });
  const ok = det && det.score >= MIN_CARD_SCORE;
  analyze(ok ? extractCard(src, det) : cropCard(v, box, frame), { manual: true, frame: { src, region, guess: ok ? det : null } });
}

/* ---------- pile mode: background reading ---------- */

// A smaller copy of the frame for the picture matcher (keeps memory low with several cards waiting).
function shrink(src, region, det = null) {
  const k = Math.min(1, 1440 / Math.max(src.width, src.height));
  if (k >= 1) return { src, region, guess: det };
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  const sc = r => ({ ...r, x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k });
  const reg = sc(region);
  return { src: c, region: reg, guess: det ? { ...det, region: { ...sc(det.region), scale: det.region.scale, ox: det.region.ox, oy: det.region.oy }, rect: sc(det.rect) } : null };
}

// A capture goes into the tray straight away (as a "reading" tile) and is identified in the background.
function enqueue(card, frame, sample) {
  const s = session();
  pileIdleSince = Date.now();
  const seq = ++feed.seq, id = 'p' + seq + '-' + Date.now().toString(36);
  s.items.unshift({ id, key: null, card: null, qty: 1, conf: false, pending: true, shot: thumb(card), at: Date.now() });
  drawTray();
  navigator.vibrate?.(12);
  const retry = feed.retry; feed.retry = false;
  if (!retry) { feed.times.push(Date.now()); if (feed.times.length > 30) feed.times.shift(); }
  feed.q.push({ id, seq, card, frame, game, lock: lockEntry, tries: retry ? 1 : 0, gray: sample?.gray || null });
  hint(feed.q.length + feed.running > 1 ? `Got it · ${feed.q.length + feed.running} reading` : 'Got it · next card', true);
  flashUntil = Date.now() + 700;
  pump();
}

function pump() {
  while (feed.running < FEED_PAR && feed.q.length) {
    const job = feed.q.shift();
    feed.running++;
    readJob(job).finally(() => { feed.running--; pump(); if (!feed.running && !feed.q.length) feed.idle?.(); });
  }
}

// Wait until every queued card has been read (before reviewing the pile).
const drained = () => (feed.running || feed.q.length) ? new Promise(r => { const prev = feed.idle; feed.idle = () => { feed.idle = prev; prev?.(); r(); }; }) : Promise.resolve();

async function readJob(job) {
  let r = null;
  try {
    r = await identify(job.card, job.frame, job.game, job.lock);
  } catch (e) { console.warn('pile read', e); }
  const s = session();
  const i = s.items.findIndex(x => x.id === job.id);
  if (i < 0) return; // removed meanwhile
  const entry = logScan(r, r?.card || job.card, job.id, job.lock);
  if (!r || !r.candidates.length) {
    // Card still sitting there and nothing newer captured: give it one more look.
    if (!job.tries && feed.seq === job.seq && needChange && Date.now() - lastShotAt < 4000) {
      s.items.splice(i, 1); drawTray();
      needChange = false; feed.sawMotion = false; feed.retry = true;
      return;
    }
    Object.assign(s.items[i], { pending: false, guess: r?.read?.name || '' });
    save(); drawTray();
    navigator.vibrate?.([40, 60, 40]);
    hint("Couldn't read one · saved to fix later"); flashUntil = Date.now() + 1400;
    return;
  }
  const c = r.candidates[0];
  if (c.variants) cacheCard(c);
  const finish = s.finishMode && (c.variants || []).some(v => v.finish === s.finishMode) ? s.finishMode : null;
  const conf = !!r.confident;
  // Same card as the one before it: stack them.
  const prev = s.items[i + 1];
  if (prev && !prev.pending && prev.key === c.key && (prev.finish || null) === finish && prev.conf === conf) { prev.qty++; prev.at = Date.now(); s.items.splice(i, 1); entry.item = prev.id; }
  else Object.assign(s.items[i], { pending: false, key: c.key, card: slim(c), alts: r.candidates.slice(1, 8).map(slim), finish, conf, shot: undefined });
  if (conf) s.recent = [{ game: c.game, setId: c.game === 'mtg' ? (c.setCode || '').toLowerCase() : (c.setId || ''), name: c.set }, ...(s.recent || [])].slice(0, 6);
  save(); drawTray();
  watchLock(r, job.lock);
  if (!conf) navigator.vibrate?.([20, 40, 20]);
  const p = priceOf({ card: c, finish: s.finishMode });
  if (!feed.q.length) { hint(`${conf ? '+' : '? '}${c.name}${p != null ? ' · ' + money(p) : ''}`, true); flashUntil = Date.now() + 1200; }
  suggestLock(c);
}

// Keep the screen on while scanning (a phone on a stand would otherwise dim and lock mid-pile).
async function keepAwake(on) {
  try {
    if (on && !feed.wake && navigator.wakeLock) { feed.wake = await navigator.wakeLock.request('screen'); feed.wake.addEventListener?.('release', () => { feed.wake = null; }); }
    else if (!on && feed.wake) { await feed.wake.release(); feed.wake = null; }
  } catch { /* not supported or not allowed: fine */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream) keepAwake(true); });

/* ---------- scan report (to diagnose misreads) ---------- */
// Keeps the last 60 reads: a small picture of what the camera captured, what each method read,
// and the top guesses. "Share scan report" packs it with what you corrected the cards to.
const LOG_KEY = 'toploader:scanlog';
function scanLog() {
  if (!window.__scanLog) { try { window.__scanLog = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch { window.__scanLog = []; } }
  return window.__scanLog;
}
function logScan(r, cardCanvas, itemId, lock) {
  const log = scanLog();
  let pic = '';
  try {
    const c = document.createElement('canvas'); c.width = 150; c.height = 210;
    c.getContext('2d').drawImage(cardCanvas, 0, 0, 150, 210);
    pic = c.toDataURL('image/jpeg', 0.6);
  } catch { /* no picture */ }
  const short = c => c && { name: c.name, set: c.setCode || c.setId || c.set || '', setName: c.set || '', number: c.number || '', key: c.key, promo: !!c.promo };
  const entry = {
    at: Date.now(), v: APP_VERSION, game, item: itemId, by: r?.by || (r ? 'text' : 'none'), sure: !!r?.confident, dist: r?.dist ?? null,
    read: r?.read ? { name: r.read.name || '', set: r.read.set || '', number: r.read.number || '' } : null,
    raw: r?.raw ? { top: String(r.raw.top || '').slice(0, 160), bottom: String(r.raw.bottom || '').slice(0, 160) } : null,
    lock: lock ? (session().lock?.id || 'on') : '',
    picked: short(r?.candidates?.[0]), others: (r?.candidates || []).slice(1, 6).map(short), pic,
  };
  log.push(entry);
  while (log.length > 60) log.shift();
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch { log.splice(0, 20); }
  return entry;
}

async function shareScanReport() {
  const log = scanLog();
  if (!log.length) return toast('Scan a few cards first');
  const items = [...(state.scanSession?.items || []), ...(state.checkSession?.items || [])];
  const final = id => { const it = items.find(x => x.id === id); return it?.card ? { name: it.card.name, set: it.card.setCode || it.card.setId || it.card.set || '', number: it.card.number || '', key: it.key } : null; };
  const rows = log.map(e => ({ ...e, now: e.item ? final(e.item) : null }));
  const wrong = rows.filter(e => e.now && e.picked && e.now.key !== e.picked.key).length;
  const cell = c => c ? `${esc(c.name)}<br><small>${esc(c.set)} #${esc(c.number)}${c.promo ? ' · promo' : ''}</small>` : '<i>none</i>';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Toploader scan report</title>
<style>body{font:14px system-ui;margin:16px;background:#111;color:#eee}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #333;padding:6px;vertical-align:top;text-align:left}img{width:90px;border-radius:4px}.bad{background:#3a1d1d}small{color:#aaa}</style></head><body>
<h2>Toploader scan report</h2><p>${rows.length} reads · ${wrong} changed by hand afterwards · app ${esc(APP_VERSION)} · ${new Date().toLocaleString()}</p>
<table><tr><th>Captured</th><th>Scanner picked</th><th>Now in tray</th><th>How</th><th>Text read</th><th>Other guesses</th></tr>
${rows.slice().reverse().map(e => `<tr class="${e.now && e.picked && e.now.key !== e.picked.key ? 'bad' : ''}"><td>${e.pic ? `<img src="${e.pic}">` : ''}</td><td>${cell(e.picked)}</td><td>${e.now ? cell(e.now) : '<small>—</small>'}</td><td>${esc(e.by)}${e.sure ? ' ✓' : ' ?'}<br><small>dist ${e.dist ?? '–'}${e.lock ? ' · lock ' + esc(e.lock) : ''}</small></td><td><small>${esc(e.read?.name || '')} ${esc(e.read?.set || '')} ${esc(e.read?.number || '')}<br>${esc(e.raw?.top || '').replace(/\n/g, ' / ')}<br>${esc(e.raw?.bottom || '').replace(/\n/g, ' / ')}</small></td><td><small>${e.others.map(o => `${esc(o.name)} (${esc(o.set)} #${esc(o.number)})`).join('<br>')}</small></td></tr>`).join('')}
</table><script type="application/json" id="data">${JSON.stringify(rows).replace(/</g, '\\u003c')}</script></body></html>`;
  const file = new File([html], `toploader-scan-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.html`, { type: 'text/html' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Toploader scan report' }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const readLineOf = r => game === 'pokemon'
  ? `${r.read.name || '?'}${r.read.number ? ` · #${r.read.number}${r.read.setTotal ? '/' + r.read.setTotal : ''}` : ''}`
  : `${r.read.name || '?'}${r.read.set ? ` · ${r.read.set}` : ''}${r.read.number ? ` #${r.read.number}` : ''}`;

// Recognise: by picture first (fast, works through glare and on foils), text reading as the backup.
const setKeyOf = (c, game) => game === 'mtg' ? String(c.setCode || '').toLowerCase() : String(c.setId || '');

// A set lock that keeps not matching what the picture clearly sees is wrong: turn it off.
let lockMisses = 0;
function watchLock(r, lock) {
  if (!lock || !session().lock) { lockMisses = 0; return; }
  const top = r?.candidates?.[0];
  if (!top || r.by === 'text') return;
  const inSet = setKeyOf(top, top.game) === session().lock.id;
  lockMisses = inSet ? 0 : lockMisses + (r.confident ? 1 : 0);
  if (lockMisses >= 3) { lockMisses = 0; setLock(null, { quiet: true }); toast('Set lock turned off · these cards are from other sets'); }
}

// Picture matches this close are trusted outright; looser ones are checked against the card's text.
const SURE_PIC = 14;

async function identify(cardCanvas, frame, g = game, lock = lockEntry) {
  const game = g, lockEntry = lock;
  let pic = null;
  if (frame && (game === 'mtg' || game === 'pokemon') && indexReady(game)) {
    pic = await recognizeByPicture(frame.src, frame.region, game, { guess: frame.guess }).catch(e => { console.warn('picture match', e); return null; });
    if (pic) pic = await settlePrinting(pic, game, lockEntry);
  }
  const fromPic = p => ({ read: { name: p.candidates[0].name, number: p.candidates[0].number, set: p.candidates[0].setCode }, raw: {}, candidates: p.candidates, confident: p.confident, by: 'picture', dist: p.dist, card: p.card });
  if (pic?.confident && pic.dist <= SURE_PIC) return fromPic(pic);
  // Not certain from the picture alone: read the text too, and let the two agree.
  const card = pic?.card || cardCanvas;
  // A set lock only narrows the text read when the picture agrees the card is from that set
  // (or there's no picture match): a wrong lock must never turn a good picture match into a miss.
  const lockId = session().lock?.id;
  const lockFits = lockEntry && (!pic || !lockId || pic.candidates.some(c => setKeyOf(c, game) === lockId));
  const r = lockFits && bulk() ? await recognizeInSet(card, game, lockEntry) : await recognize(card, game);
  if (!pic) return r;
  const sameName = c => pic.candidates.find(p => p.name === c.name);
  const agree = r.candidates.find(c => pic.candidates.some(p => p.key === c.key)) || (r.candidates[0] && sameName(r.candidates[0]) ? r.candidates[0] : null);
  if (agree) {
    // Same card both ways. Keep the printing the picture/printing line settled on, unless the text read an exact set+number.
    const exact = r.confident && r.read?.set && agree.setCode === r.read.set;
    const lead = exact ? agree : (pic.candidates.find(p => p.name === agree.name) || agree);
    return { ...fromPic(pic), candidates: [lead, ...pic.candidates.filter(p => p.key !== lead.key)], confident: true, by: 'picture+text' };
  }
  // The text clearly names a different card: believe the text.
  if (r.confident && r.candidates.length) return r;
  // The text was unreadable or unsure (foreign-language cards, glare, busy frames): the picture stands.
  return fromPic(pic);
}

// Several printings share the same art (a set release, its promo, a reprint): the picture can't tell
// them apart, so decide on purpose instead of taking whichever happened to score a hair better.
// 1. The locked set. 2. Magic: read the set code and number printed at the bottom left.
// 3. Otherwise the likeliest printing: a set already seen in this pile, then a regular (non-promo,
// plain-numbered, no special treatment) printing.
async function settlePrinting(pic, game, lock) {
  const top = pic.candidates[0];
  const same = pic.candidates.filter(c => c.name === top.name);
  if (same.length < 2) return pic;
  const setOf = c => game === 'mtg' ? String(c.setCode || '').toLowerCase() : String(c.setId || '');
  let pick = lock ? same.find(c => setOf(c) === lock.id) : null;
  if (!pick && game === 'mtg' && pic.card) {
    const r = await readMtgPrinting(pic.card).catch(() => null);
    if (r?.set) {
      const n = x => String(x || '').replace(/^0+(?=\d)/, '');
      pick = same.find(c => c.setCode === r.set && (!r.number || n(c.number) === r.number)) || same.find(c => c.setCode === r.set);
      if (!pick && r.number) {
        const ex = await mtgBySetNumber(r.set, r.number).catch(() => null);
        if (ex && ex.name === top.name) pick = ex;
      }
    }
  }
  if (!pick) {
    const recent = new Set((session().recent || []).map(x => String(x.setId || '').toLowerCase()));
    const prior = c => (recent.has(setOf(c).toLowerCase()) ? 4 : 0)
      + (c.promo || c.setType === 'promo' || /promo/i.test(c.set || '') ? 0 : 2)
      + (/^\d+$/.test(String(c.number || '')) ? 1 : 0)
      + ((c.treat || []).length ? 0 : 1);
    pick = same.map((c, k) => [c, prior(c) - k * 0.01]).sort((a, b) => b[1] - a[1])[0][0];
  }
  return { ...pic, candidates: [pick, ...pic.candidates.filter(c => c.key !== pick.key)] };
}

async function analyze(cardCanvas, { manual, frame = null }) {
  if (busy) return;
  busy = true;
  root.querySelector('#sc-shoot').disabled = true;
  const out = root.querySelector('#sc-out');
  if (manual && !bulk()) out.innerHTML = '<div class="result-card"><div class="skeleton"></div></div>';
  try {
    navigator.vibrate?.(20);
    hint(bulk() ? 'Reading…' : 'Locked · move anytime', true);
    const r = await identify(cardCanvas, frame);
    if (r.card) cardCanvas = r.card;
    if (!root.isConnected) return;
    lastCapture = cardCanvas; lastRead = readLineOf(r);
    // Small rolling log of recent reads (handy when diagnosing scans from the console).
    logScan(r, cardCanvas, null, lockEntry);
    const results = analyze.results = r.candidates;
    if (bulk()) return onBulkResult(r, cardCanvas, manual);

    if (!results.length) {
      frameColor('miss');
      if (manual) {
        const shot = cardCanvas.toDataURL('image/jpeg', 0.6);
        out.innerHTML = `<div class="result-card"><h2>No match found</h2>
          <div class="row" style="align-items:flex-start;gap:12px">
            <img src="${shot}" alt="What the camera captured" style="width:96px;border-radius:8px;border:1px solid var(--line)">
            <p class="small muted" style="margin:0">Fill the frame with the card and cut the glare.</p>
          </div>
          <button class="btn block" id="sc-manual" style="margin-top:10px">Search “${esc(r.read.name || '')}”</button></div>`;
        out.querySelector('#sc-manual').onclick = () => openSearch({ game, initial: r.read.name || '' });
      } else {
        missStreak++;
        if (missStreak >= 3) {
          // Several tries on the same card: stop guessing and show what the camera is getting.
          analyze.paused = true;
          out.innerHTML = `<div class="result-card"><h2>Can't read this card</h2>
            <div class="row" style="align-items:flex-start;gap:12px">
              <img src="${cardCanvas.toDataURL('image/jpeg', 0.7)}" alt="What the scanner captured" style="width:96px;border-radius:6px;border:1px solid var(--line)">
              <div class="grow small" style="color:#C6CFDB">This is what the scanner captured${lastRead && !/^\?/.test(lastRead) ? `, and it read “${esc(lastRead)}”` : ''}. Tilt the card away from lights to cut glare, and fill more of the frame.</div>
            </div>
            <div class="row" style="margin-top:10px;gap:8px"><button class="btn sm grow" id="sc-next">Try again</button><button class="btn sm grow" id="sc-manual">Search by name</button></div></div>`;
          out.querySelector('#sc-manual').onclick = () => openSearch({ game, initial: r.read.name && r.read.name !== '?' ? r.read.name : '' });
          missStreak = 0;
        } else hint('Reading… hold steady');
      }
    } else if (r.confident) {
      missStreak = 0;
      jumpTo(results[0], results.slice(1, 8), readLineOf(r));
      return;
    } else {
      analyze.paused = true;
      navigator.vibrate?.(30);
      out.innerHTML = `<div class="result-card"><h2>Which one? <small>best match first</small></h2><div class="list">${results.map(resultRow).join('')}</div>
        <button class="btn block" id="sc-next" style="margin-top:10px">None of these · scan again</button></div>`;
    }
  } catch (e) {
    if (manual && !bulk()) out.innerHTML = `<div class="result-card"><div class="empty"><b>Scan failed</b>${esc(e.message)}</div></div>`;
    else hint('Scan failed: ' + e.message);
  } finally {
    busy = false;
    if (root.isConnected) {
      root.querySelector('#sc-shoot').disabled = !stream;
      setTimeout(() => { frameColor(''); if (!busy && !analyze.paused) hint(); }, 1100);
    }
  }
}

function jumpTo(c, alternatives, readLine = '') {
  setScanResult(c.key, alternatives, readLine);
  stopCamera();
  location.hash = '#/card/' + encodeURIComponent(c.key);
}

/* ---------- bulk session ---------- */

const slim = c => ({ key: c.key, id: c.id, game: c.game, name: c.name, set: c.set, setCode: c.setCode, setId: c.setId, number: c.number, rarity: c.rarity, image: c.image,
  variants: (c.variants || []).map(v => ({ finish: v.finish, label: v.label, market: v.market })) });

function onBulkResult(r, cardCanvas, manual) {
  const s = session();
  if (!r.candidates.length) {
    missStreak++;
    frameColor('miss');
    if (missStreak >= 2 || manual) {
      // Second miss on the same card: park it in the tray with its photo so the pile keeps moving.
      const shot = thumb(cardCanvas);
      s.items.unshift({ id: 'm' + Date.now(), key: null, card: null, qty: 1, conf: false, shot, guess: r.read.name || '', at: Date.now() });
      missStreak = 0; save(); drawTray();
      navigator.vibrate?.([40, 60, 40]);
      hint("Couldn't read · saved to fix later");
      flashUntil = Date.now() + 1600;
    } else hint('Hold still a moment…');
    return;
  }
  missStreak = 0;
  const c = r.candidates[0];
  addToTray(c, { conf: r.confident, alts: r.candidates.slice(1, 8) });
  frameColor('ok');
  navigator.vibrate?.(r.confident ? 30 : [20, 40, 20]);
  const p = priceOf({ card: c, finish: s.finishMode });
  hint(`${r.confident ? '+' : '? '}${c.name}${p != null ? ' · ' + money(p) : ''}`, true);
  flashUntil = Date.now() + 1600;
  suggestLock(c);
}

function addToTray(c, { conf = true, alts = [] } = {}) {
  const s = session();
  if (c.variants) cacheCard(c);
  const finish = s.finishMode && (c.variants || []).some(v => v.finish === s.finishMode) ? s.finishMode : null;
  const same = s.items.find(i => i.key === c.key && (i.finish || null) === finish && i.conf === conf);
  if (same && s.items.indexOf(same) < 3) { same.qty++; same.at = Date.now(); }
  else s.items.unshift({ id: 'i' + Date.now() + Math.random().toString(36).slice(2, 5), key: c.key, card: slim(c), alts: alts.map(slim), qty: 1, finish, conf, at: Date.now() });
  if (conf) s.recent = [{ game: c.game, setId: c.game === 'mtg' ? (c.setCode || '').toLowerCase() : (c.setId || ''), name: c.set }, ...(s.recent || [])].slice(0, 6);
  save(); drawTray();
}

const priceOf = it => {
  if (!it.card) return null;
  if (it.finish) return priceFor(it.card, it.finish);
  return priceFor(it.card, defaultFinish(it.card));
};

function thumb(canvas) {
  const t = document.createElement('canvas');
  t.width = 126; t.height = 176;
  t.getContext('2d').drawImage(canvas, 0, 0, 126, 176);
  return t.toDataURL('image/jpeg', 0.6);
}

function drawTray() {
  const box = root?.querySelector('#sc-tray');
  if (!box) return;
  const s = session();
  if (!bulk()) { box.innerHTML = ''; return; }
  const n = s.items.reduce((t, i) => t + i.qty, 0);
  const value = s.items.reduce((t, i) => t + (priceOf(i) ?? 0) * i.qty, 0);
  const flagged = s.items.filter(i => !i.conf && !i.pending).length;
  const reading = s.items.filter(i => i.pending).length;
  const recent = feed.times.filter(t => Date.now() - t < 60000);
  const rate = recent.length >= 5 ? Math.round(recent.length / Math.max(10, (Date.now() - recent[0]) / 1000) * 60) : 0;
  const fm = s.finishMode;
  const finishBtn = game === 'mtg' ? ['foil', 'Foil'] : ['reverseHolofoil', 'Reverse'];
  box.innerHTML = `<div class="tray glass">
    <div class="tray-head">
      <div><b class="mono">${n}</b> <span class="muted">card${n === 1 ? '' : 's'}</span>${showPrices() ? ` · <span class="mono">${money(value)}</span>` : ''}${flagged ? ` · <span class="flag">${flagged} to check</span>` : ''}${reading ? ` · <span class="muted">${reading} reading</span>` : ''}${rate ? ` · <span class="muted mono">${rate}/min</span>` : ''}</div>
      <span class="spacer"></span>
      <button class="chip ${fm ? 'on' : ''}" id="tr-fin" data-f="${finishBtn[0]}">${finishBtn[1]}</button>
      ${n ? (checkId ? `<button class="btn sm primary" id="tr-compare">Compare with deck</button>` : `<button class="btn sm primary" id="tr-done">Review &amp; add</button>`) : ''}
    </div>
    ${s.suggest ? `<button class="chip suggest" id="tr-suggest">Lock to ${esc(s.suggest.name)}? Faster for this pile</button>` : ''}
    ${n ? `<div class="tray-strip">${s.items.slice(0, 40).map(i => i.pending ? `<span class="tr-item pending" aria-label="Reading"><img src="${i.shot}" alt=""><span class="spin"></span></span>` : `<button class="tr-item ${i.conf ? '' : 'warn'}" data-i="${i.id}">
      ${i.card ? `<img src="${esc(i.card.image || '')}" alt="">` : `<img src="${i.shot}" alt="">`}
      ${i.qty > 1 ? `<span class="q">×${i.qty}</span>` : ''}${i.conf ? '' : '<span class="w">?</span>'}</button>`).join('')}</div>`
      : `<div class="small muted" style="padding:2px 2px 4px">${checkId ? 'Scanned cards collect here. When the whole deck is scanned, tap Compare with deck.' : 'Scanned cards collect here. Tap one to fix it; nothing is added until you review.'}</div>`}
  </div>`;
}

function onTrayClick(e) {
  const s = session();
  if (e.target.closest('#tr-done')) return afterReads(review);
  if (e.target.closest('#tr-compare')) return afterReads(compareWithDeck);
  if (e.target.closest('#tr-fin')) {
    s.finishMode = s.finishMode ? null : e.target.closest('#tr-fin').dataset.f;
    save(); drawTray();
    toast(s.finishMode ? `Next cards: ${finishLabel(game, s.finishMode)}` : 'Next cards: regular finish');
    return;
  }
  if (e.target.closest('#tr-suggest')) { const sg = s.suggest; s.suggest = null; setLock(sg); return; }
  const b = e.target.closest('[data-i]');
  if (b) editItem(s.items.find(i => i.id === b.dataset.i));
}

// Suggest a set lock after 3 sure cards in a row from the same set.
function suggestLock(c) {
  const s = session();
  if (s.lock || s.suggest || s.declined) return;
  const recent = s.items.filter(i => i.conf && i.card).slice(0, 3);
  if (recent.length < 3) return;
  const sid = x => (x.game === 'mtg' ? (x.setCode || '').toLowerCase() : x.setId || itemSetId({ ...x, cardId: x.id }));
  const id = sid(recent[0].card);
  if (id && recent.every(i => sid(i.card) === id)) { s.suggest = { game: c.game, id, name: c.set }; drawTray(); }
}

async function setLock(l, { quiet = false } = {}) {
  const s = session();
  s.lock = l; lockEntry = null; save(); drawOpts();
  if (!l) { if (!quiet) toast('Set lock off'); return; }
  flashUntil = 0;
  hint(`Loading ${l.name}…`, true);
  try {
    lockEntry = await loadSet(l.game, l.id, (d, t) => hint(`Loading ${l.name} · ${d}/${t}`, true));
    if (!lockEntry) throw new Error('Set not found');
    if (!quiet) toast(`Locked to ${l.name} · reading numbers only`);
  } catch (e) { s.lock = null; save(); drawOpts(); toast('Could not load that set: ' + e.message); }
  flashUntil = 0;
  hint();
}

function pickLock() {
  const s = session();
  const seen = new Set();
  const recent = (s.recent || []).filter(r => r.game === game && r.setId && !seen.has(r.setId) && seen.add(r.setId));
  const m = modal(`<h3>Lock to a set <button class="btn sm" data-close>Close</button></h3>
    <p class="small muted" style="margin:-4px 0 10px">Scanning a pile from one set? Lock it and only the card number is read.</p>
    ${s.lock ? '<button class="btn block" id="lk-off" style="margin-bottom:10px">Turn off set lock</button>' : ''}
    ${recent.length ? `<div class="eyebrow" style="margin-bottom:4px">Just scanned</div><div class="list">${recent.map(r => `<button class="li" style="width:100%;text-align:left" data-set="${esc(r.setId)}" data-name="${esc(r.name || r.setId)}"><div class="grow"><div class="t">${esc(r.name || r.setId)}</div><div class="s">${esc(r.setId.toUpperCase())}</div></div></button>`).join('')}</div>` : ''}
    <div class="search" style="margin-top:10px">${searchIcon}<input class="input" id="lk-q" placeholder="Find a set"></div>
    <div class="list" id="lk-out" style="margin-top:6px"></div>`);
  const out = m.el.querySelector('#lk-out'), q = m.el.querySelector('#lk-q');
  const show = debounce(async () => {
    const t = q.value.trim().toLowerCase();
    if (!t) { out.innerHTML = ''; return; }
    const d = await setDirectory(game).catch(() => []);
    out.innerHTML = d.filter(x => x.name.toLowerCase().includes(t) || x.id.toLowerCase() === t).slice(0, 30)
      .map(x => `<button class="li" style="width:100%;text-align:left" data-set="${esc(x.id)}" data-name="${esc(x.name)}"><div class="grow"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.id.toUpperCase())}${x.official ? ` · ${x.official} cards` : ''}</div></div></button>`).join('') || '<div class="empty">No sets found</div>';
  }, 200);
  q.addEventListener('input', show);
  m.el.querySelector('#lk-off')?.addEventListener('click', () => { m.close(); s.declined = true; setLock(null); });
  m.el.addEventListener('click', e => {
    const b = e.target.closest('[data-set]'); if (!b) return;
    m.close();
    setLock({ game, id: b.dataset.set.toLowerCase(), name: b.dataset.name, short: b.dataset.set.toUpperCase() });
  });
}

// Fix one tray card: other printings, finish, quantity, remove.
function editItem(it, back = null) {
  if (!it) return;
  const s = session();
  // From the review list: come back to it when this sheet closes (or after a search pick).
  let searching = false;
  const onClose = () => { if (!searching) back?.(); };
  if (!it.card) {
    // A miss: search for it.
    const m = modal(`<h3>Couldn't read this one <button class="btn sm" data-close>Close</button></h3>
      <div class="row" style="gap:12px;align-items:flex-start"><img src="${it.shot}" alt="" style="width:110px;border-radius:6px">
      <div class="grow"><button class="btn primary block" id="ed-find">Find card</button><button class="btn block danger" id="ed-del" style="margin-top:8px">Remove</button></div></div>`, { onClose });
    m.el.querySelector('#ed-find').onclick = () => { searching = true; m.close(); openSearch({ game, initial: it.guess || '', title: 'Which card is it?', onPick: c => { Object.assign(it, { key: c.key, card: slim(c), conf: true }); cacheCard(c); save(); drawTray(); back?.(); } }); };
    m.el.querySelector('#ed-del').onclick = () => { s.items = s.items.filter(x => x !== it); save(); drawTray(); m.close(); };
    return;
  }
  const c = it.card;
  const vs = c.variants.length ? c.variants : [{ finish: defaultFinish(c), label: finishLabel(c.game, defaultFinish(c)), market: null }];
  const cur = it.finish || defaultFinish(c);
  const m = modal(`<h3>${it.conf ? 'Scanned card' : 'Check this card'} <button class="btn sm" data-close>Done</button></h3>
    <div class="row" style="gap:12px;align-items:flex-start">
      <img src="${esc(c.image || '')}" alt="" style="width:96px;border-radius:6px">
      <div class="grow"><div style="font-weight:600">${esc(c.name)}</div><div class="small muted">${esc(c.set || '')} · #${esc(c.number || '')}</div>
        <label class="field" style="margin-top:8px"><span>Finish</span><select class="input" id="ed-fin">${vs.map(v => `<option value="${esc(v.finish)}" ${v.finish === cur ? 'selected' : ''}>${esc(v.label || finishLabel(c.game, v.finish))}${v.market != null ? ' · ' + money(v.market) : ''}</option>`).join('')}</select></label>
        <div class="row" style="gap:8px"><button class="btn sm" id="ed-minus">−</button><b class="mono" id="ed-q">${it.qty}</b><button class="btn sm" id="ed-plus">+</button><span class="spacer"></span><button class="btn sm danger" id="ed-del">Remove</button></div>
      </div></div>
    ${(it.alts || []).length ? `<div class="eyebrow" style="margin:14px 0 4px">${it.conf ? 'Other printings' : 'Is it one of these?'}</div><div class="list">${it.alts.map((a, k) => `<div data-alt="${k}" style="cursor:pointer">${resultRow(a)}</div>`).join('')}</div>` : ''}
    <button class="btn block" id="ed-search" style="margin-top:10px">Search for the right card</button>`, { onClose });
  const done = () => { save(); drawTray(); };
  m.el.querySelector('#ed-fin').onchange = e => { it.finish = e.target.value; done(); };
  m.el.querySelector('#ed-minus').onclick = () => { it.qty = Math.max(1, it.qty - 1); m.el.querySelector('#ed-q').textContent = it.qty; done(); };
  m.el.querySelector('#ed-plus').onclick = () => { it.qty++; m.el.querySelector('#ed-q').textContent = it.qty; done(); };
  m.el.querySelector('#ed-del').onclick = () => { s.items = s.items.filter(x => x !== it); done(); m.close(); };
  m.el.querySelectorAll('[data-alt]').forEach(b => b.onclick = () => {
    const a = it.alts[+b.dataset.alt];
    it.alts = [c, ...it.alts.filter(x => x !== a)];
    Object.assign(it, { key: a.key, card: a, conf: true, finish: null });
    done(); m.close();
  });
  m.el.querySelector('#ed-search').onclick = () => { searching = true; m.close(); openSearch({ game, initial: c.name, title: 'Find the right card', onPick: x => { cacheCard(x); Object.assign(it, { key: x.key, card: slim(x), conf: true, finish: null }); done(); back?.(); } }); };
  if (!it.conf) { it.conf = true; done(); } // opened = checked
}

// Review the whole pile, pick binder/condition, add everything at once.
// Finish reading the last few cards before reviewing.
async function afterReads(fn) {
  if (feed.running || feed.q.length) { hint(`Finishing ${feed.running + feed.q.length} card${feed.running + feed.q.length === 1 ? '' : 's'}…`, true); await drained(); }
  if (root?.isConnected) fn();
}

function review() {
  const s = session();
  const bs = binders();
  const m = modal(`<h3><span id="rv-title"></span> <button class="btn sm" data-close>Back</button></h3>
    <p class="mono" id="rv-value" style="margin:-6px 0 12px"></p>
    <p class="small" id="rv-miss" style="color:var(--down);margin:0 0 10px" hidden></p>
    <label class="field"><span>Binder</span><input class="input" id="rv-binder" list="rv-bl" placeholder="No binder" value="${esc(s.binder || '')}"><datalist id="rv-bl">${bs.map(b => `<option value="${esc(b)}">`).join('')}</datalist></label>
    <label class="field"><span>Condition</span><select class="input" id="rv-cond">${['NM', 'LP', 'MP', 'HP', 'DMG'].map(c => `<option ${c === (s.condition || 'NM') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <p class="small muted" style="margin:0 0 6px">Tap a card to fix it. Use − to drop a double scan.</p>
    <div class="list rv-list" id="rv-list" style="max-height:38vh;overflow:auto"></div>
    <button class="btn primary block" id="rv-add" style="margin-top:12px"></button>
    <button class="btn block" id="rv-clear" style="margin-top:6px">Clear tray</button>
    <button class="linkbtn rv-report" id="rv-report">Share scan report (helps fix misreads)</button>`);
  const keep = () => { s.binder = m.el.querySelector('#rv-binder').value.trim(); s.condition = m.el.querySelector('#rv-cond').value; };
  const draw = () => {
    const ok = s.items.filter(i => i.card), missing = s.items.filter(i => !i.card);
    const n = ok.reduce((t, i) => t + i.qty, 0);
    const value = ok.reduce((t, i) => t + (priceOf(i) ?? 0) * i.qty, 0);
    // The same printing in more than one spot (or ×2+) is worth a second look: maybe a double scan.
    const seen = {};
    for (const i of ok) seen[i.key + '|' + (i.finish || '')] = (seen[i.key + '|' + (i.finish || '')] || 0) + i.qty;
    m.el.querySelector('#rv-title').textContent = `Add ${n} card${n === 1 ? '' : 's'}`;
    m.el.querySelector('#rv-value').textContent = showPrices() ? money(value) : '';
    m.el.querySelector('#rv-value').hidden = !showPrices();
    const miss = m.el.querySelector('#rv-miss');
    miss.hidden = !missing.length;
    miss.innerHTML = missing.length ? `${missing.length} couldn't be read. <button class="linkbtn" id="rv-fixmiss">Fix them</button> or they'll be skipped.` : '';
    m.el.querySelector('#rv-list').innerHTML = ok.map(i => {
      const dup = seen[i.key + '|' + (i.finish || '')] > 1;
      return `<div class="li rv-row" data-rv="${i.id}">
        <button class="rv-open" data-open="${i.id}" aria-label="Fix ${esc(i.card.name)}"><img class="thumb" src="${esc(i.card.image || '')}" alt="">
          <div class="grow"><div class="t">${esc(i.card.name)}</div>
          ${!i.conf || dup ? `<div class="rv-tags">${i.conf ? '' : '<span class="rv-chip warn">check</span>'}${dup ? '<span class="rv-chip">scanned twice?</span>' : ''}</div>` : ''}
          <div class="s">${esc(i.card.set || '')} · #${esc(i.card.number || '')} · ${esc(finishLabel(i.card.game, i.finish || defaultFinish(i.card)))}${showPrices() && priceOf(i) != null ? ' · ' + money(priceOf(i)) : ''}</div></div></button>
        <div class="rv-step"><button data-dec="${i.id}" aria-label="${i.qty > 1 ? 'One fewer' : 'Remove'}">${i.qty > 1 ? '−' : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'}</button><b class="mono">${i.qty}</b><button data-inc="${i.id}" aria-label="One more">+</button></div>
      </div>`;
    }).join('') || '<p class="small muted" style="padding:14px">Nothing left to add.</p>';
    const add = m.el.querySelector('#rv-add');
    add.textContent = `Add ${n} to collection`; add.disabled = !n;
  };
  draw();
  const find = id => s.items.find(x => x.id === id);
  m.el.querySelector('#rv-list').addEventListener('click', e => {
    const dec = e.target.closest('[data-dec]'), inc = e.target.closest('[data-inc]'), open = e.target.closest('[data-open]');
    if (inc) { const it = find(inc.dataset.inc); if (it) { it.qty++; save(); drawTray(); draw(); } return; }
    if (dec) {
      const it = find(dec.dataset.dec); if (!it) return;
      if (it.qty > 1) { it.qty--; save(); drawTray(); draw(); return; }
      const at = s.items.indexOf(it);
      s.items.splice(at, 1); save(); drawTray(); draw();
      toast(`Removed ${it.card.name}`, { ms: 4000, action: { label: 'Undo', run: () => { s.items.splice(Math.min(at, s.items.length), 0, it); save(); drawTray(); if (m.el.isConnected) draw(); } } });
      return;
    }
    if (open) { const it = find(open.dataset.open); if (!it) return; keep(); m.close(); editItem(it, () => review()); }
  });
  m.el.addEventListener('click', e => {
    if (!e.target.closest('#rv-fixmiss')) return;
    const it = s.items.find(i => !i.card); if (!it) return;
    keep(); m.close(); editItem(it, () => review());
  });
  m.el.querySelector('#rv-add').onclick = () => {
    keep();
    const ok = s.items.filter(i => i.card), missing = s.items.filter(i => !i.card);
    const n = ok.reduce((t, i) => t + i.qty, 0);
    const { binder, condition } = s;
    batch(() => { for (const i of ok) addItem(i.card, { qty: i.qty, finish: i.finish || defaultFinish(i.card), condition, binder }); });
    s.items = missing;
    save(); drawTray(); m.close();
    toast(`Added ${n} card${n === 1 ? '' : 's'}`, 3000);
  };
  m.el.querySelector('#rv-report').onclick = () => { keep(); shareScanReport(); };
  m.el.querySelector('#rv-clear').onclick = async () => {
    const len = s.items.length;
    m.close();
    if (await confirmBox(`Clear ${len} scanned card${len === 1 ? '' : 's'} without adding them?`, 'Clear')) { s.items = []; save(); drawTray(); }
  };
}

// Deck check: compare the scanned cards with the saved deck and update it to match.
async function compareWithDeck() {
  const rec = getRecord(checkId);
  if (!rec) return;
  const d = rec.data, s = session();
  const ok = s.items.filter(i => i.card);
  const scanned = [];
  for (const i of ok) {
    const ex = scanned.find(x => norm(x.name) === norm(i.card.name));
    if (ex) ex.qty += i.qty; else scanned.push({ name: i.card.name, qty: i.qty, card: i.card, finish: i.finish || defaultFinish(i.card) });
  }
  const scannedBasics = scanned.some(x => isBasic(x.name));
  const { diffDecks, showDeckDiff } = await import('./deckdiff.js');
  // The commander is usually in the deck box too; if it wasn't scanned, leave it alone.
  const cmdNames = new Set(d.cards.filter(c => c.board === 'commander').map(c => norm(c.name)));
  const scannedCmd = scanned.some(x => cmdNames.has(norm(x.name)));
  const boards = scannedCmd ? ['main', 'commander'] : ['main'];
  const after = scanned.filter(x => scannedCmd || !cmdNames.has(norm(x.name))).map(x => ({ name: x.name, qty: x.qty, board: cmdNames.has(norm(x.name)) ? 'commander' : 'main' }));
  const diff = diffDecks(d.cards, after, { boards, skipBasics: !scannedBasics });
  const unread = s.items.length - ok.length;
  showDeckDiff(diff, {
    title: `Check ${d.name}`,
    note: `${ok.reduce((t, i) => t + i.qty, 0)} cards scanned${unread ? ` (${unread} couldn’t be read: fix them in the tray first, or they’re left out)` : ''}.${scannedBasics ? '' : ' Basic lands weren’t scanned, so they’re left as they are.'}`,
    applyLabel: 'Update the deck to match',
    onApply: () => {
      const before = getRecord(checkId).data;
      const want = new Map(after.map(x => [norm(x.name), x]));
      const cards = [];
      for (const c of before.cards) {
        const k = norm(c.name), board = c.board || 'main';
        if (board === 'maybe' || board === 'side' || (!boards.includes(board)) || (!scannedBasics && isBasic(c.name))) { cards.push(c); continue; }
        const w = want.get(k);
        if (!w) continue;                        // taken out of the real deck
        cards.push({ ...c, qty: w.qty });
        want.delete(k);
      }
      for (const x of want.values()) {
        const sc = scanned.find(y => norm(y.name) === norm(x.name))?.card;
        const print = sc && game === 'mtg' ? { key: sc.key, id: sc.id, setCode: sc.setCode, number: sc.number, image: sc.image, finish: defaultFinish(sc), finishLabel: finishLabel(game, defaultFinish(sc)) } : null;
        cards.push({ qty: x.qty, name: x.name, board: x.board, ...(print ? { print } : {}) });
      }
      saveDeckRecord(checkId, { ...before, cards });
      const n = state.checkSession; state.checkSession = null; save();
      toast('Deck updated to match your real deck', { action: { label: 'Undo', run: () => { saveDeckRecord(checkId, before); state.checkSession = n; save(); } } });
      location.hash = '#/deck/' + encodeURIComponent(checkId);
    },
  });
}

// First-time guide (and the ? button): how the two modes work, plus the auto-capture switch.
function coach() {
  const wrap = root.querySelector('.scan-wrap');
  wrap.querySelector('.coach')?.remove();
  const el = document.createElement('div');
  el.className = 'coach';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'coach-t');
  el.innerHTML = `<div class="card">
    <h3 id="coach-t">Scanning cards</h3>
    <ol>
      <li><b>Hold a card inside the corners.</b> It's read automatically, no button needed. The corners light up when it's locked.</li>
      <li><b>One card</b> opens that card so you can add it. <b>Pile</b> is for stacks: keep swapping cards, then tap <i>Review &amp; add</i>.</li>
      <li>Scanning a pile from one set? Tap <b>Same set?</b> and pick it. Toploader then only reads the card number, which is faster and more accurate.</li>
    </ol>
    <label class="row" style="gap:10px;margin:0 0 16px;color:#C6CFDB;font-size:14px"><input type="checkbox" id="coach-auto" ${autoOn() ? 'checked' : ''}> Scan automatically (turn off to use the round button instead)</label>
    <button class="btn primary block" id="coach-ok">Got it</button>
    <button class="linkbtn rv-report" id="coach-report">Share scan report (helps fix misreads)</button>
  </div>`;
  wrap.appendChild(el);
  analyze.paused = true;
  el.querySelector('#coach-auto').onchange = e => { state.settings.autoScan = e.target.checked; save(); };
  const done = () => { state.settings.scanCoached = true; save(); el.remove(); resume(); hint(); };
  el.querySelector('#coach-ok').onclick = done;
  el.querySelector('#coach-report').onclick = () => shareScanReport();
  el.addEventListener('keydown', e => { if (e.key === 'Escape') done(); });
  setTimeout(() => el.querySelector('#coach-ok').focus(), 50);
}
