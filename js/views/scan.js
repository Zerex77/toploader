// Camera scanner. Two modes:
//   Single — scan one card and jump to its page (add sheet open).
//   Bulk   — scan a pile hands-free: every card drops into a tray, nothing pops up,
//            duplicates stack, unsure reads are flagged; review and add them all at the end.
// Set lock (bulk): when the pile is from one set, only the card number is read and matched
// against that set's list on the phone — the fastest and most reliable way to scan bulk.
import { esc, money, toast, modal, confirmBox, debounce, searchIcon } from '../ui.js';
import { cropFromFile, recognize, recognizeInSet, getOcr, frameSample, frameDiff, cropCard } from '../scanner.js';
import { openSearch, resultRow, binders } from './add.js';
import { addItem, state, save, batch, defaultFinish, priceFor, cacheCard } from '../store.js';
import { setScanResult } from '../scanstate.js';
import { loadSet, setDirectory, itemSetId } from '../sets.js';
import { finishLabel } from '../api/cards.js';
import { loadPokemonNames } from '../api/pokemon.js';

let root, stream = null, game, busy = false;
let timer = null, prevGray = null, stable = 0, lastShot = null, lastShotAt = 0, needChange = false, missStreak = 0;
let lockEntry = null, flashUntil = 0;

const autoOn = () => state.settings.autoScan !== false;
const bulk = () => (state.settings.scanMode || (state.settings.rapid ? 'bulk' : 'single')) === 'bulk';
const session = () => (state.scanSession ||= { items: [], lock: null, finishMode: null, recent: [] });

export async function render(el) {
  root = el;
  game = state.settings.scanGame || 'pokemon';
  document.body.classList.add('scanning');
  root.innerHTML = `
    <div class="scan-wrap">
      <div class="scanner" id="sc-box">
        <video id="sc-video" playsinline muted autoplay></video>
        <div class="frame" id="sc-frame">
          <svg class="corners" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="holo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3FF0D6"/><stop offset=".55" stop-color="#8B7CFF"/><stop offset="1" stop-color="#FF5FCB"/></linearGradient></defs>
            <path d="M0 14V0h14M86 0h14v14M100 86v14H86M14 100H0V86" fill="none" stroke-width="3" vector-effect="non-scaling-stroke"/>
          </svg>
          <div class="beam" id="sc-beam"></div>
        </div>
      </div>
      <div class="scan-top">
        <a class="icon-btn" href="#/home" aria-label="Close scanner"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></a>
        <div class="seg glass" id="sc-game"><button data-g="pokemon" class="${game === 'pokemon' ? 'on' : ''}">Pokémon</button><button data-g="mtg" class="${game === 'mtg' ? 'on' : ''}">MTG</button></div>
        <div class="row" style="gap:8px">
          <label class="icon-btn" aria-label="Scan from a photo" title="Scan from a photo"><input type="file" accept="image/*" id="sc-file" hidden><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14"/><circle cx="12" cy="12" r="3.5"/></svg></label>
          <button class="icon-btn" id="sc-help" aria-label="How scanning works" title="How scanning works"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17v.5"/></svg></button>
        </div>
      </div>
      <div class="scan-status glass" id="sc-hint" role="status">Starting camera…</div>
      <button class="shutter" id="sc-shoot" aria-label="Scan card now" disabled></button>
      <div class="scan-dock">
        <div id="sc-out"></div>
        <div id="sc-tray"></div>
        <div class="scan-opts glass">
          <div class="seg" id="sc-mode" role="radiogroup" aria-label="Scan mode"><button data-m="single" role="radio">One card</button><button data-m="bulk" role="radio">Pile</button></div>
          <button id="sc-lock" type="button" title="Scanning cards from one set? Lock it for faster, more accurate reads"></button>
          <button id="sc-search" type="button">Search</button>
        </div>
        <div class="mode-help" id="sc-mode-help"></div>
      </div>
    </div>`;

  root.querySelector('#sc-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g; state.settings.scanGame = game; save();
    root.querySelectorAll('#sc-game button').forEach(x => x.classList.toggle('on', x === b));
    if (session().lock && session().lock.game !== game) setLock(null);
    resume(); drawOpts(); drawTray();
  };
  root.querySelector('#sc-mode').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    state.settings.scanMode = b.dataset.m; delete state.settings.rapid; save();
    root.querySelector('#sc-out').innerHTML = '';
    resume(); drawOpts(); drawTray(); hint();
  };
  root.querySelector('#sc-lock').onclick = pickLock;
  root.querySelector('#sc-help').onclick = () => coach();
  root.querySelector('#sc-shoot').onclick = () => shoot();
  root.querySelector('#sc-file').onchange = async e => { const f = e.target.files[0]; if (f) analyze(await cropFromFile(f), { manual: true }); e.target.value = ''; };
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
  if (session().lock) setLock(session().lock, { quiet: true });
  if (!state.settings.scanCoached) coach();
  startCamera();
}

export function leave() { stopCamera(); document.body.classList.remove('scanning'); }

function hint(text, lock = false) {
  const h = root?.querySelector('#sc-hint');
  if (!h) return;
  if (!text && Date.now() < flashUntil) return;
  const t = text || (autoOn() ? (bulk() ? 'Swap in the next card' : 'Hold a card inside the corners') : 'Line up the card, then tap the button');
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
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 }, focusMode: 'continuous' }, audio: false });
    const v = root.querySelector('#sc-video');
    v.srcObject = stream;
    await v.play().catch(() => {});
    root.querySelector('#sc-shoot').disabled = false;
    hint();
    timer = setInterval(tick, 260);
  } catch (e) {
    hint(e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in your browser settings, or use a photo.' : 'Could not start the camera. Use a photo instead.');
  }
}

function stopCamera() {
  clearInterval(timer); timer = null;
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

function resume() { prevGray = null; stable = 0; needChange = false; missStreak = 0; analyze.paused = false; }

// Auto-scan loop. After each card, wait for the card to be swapped (frame empties or moves a lot)
// before reading again — so identical duplicates still count, but one card is never read twice.
function tick() {
  if (!root?.isConnected) return stopCamera();
  if (!autoOn() || busy || analyze.paused || document.hidden || document.querySelector('.modal-bg')) return;
  const v = root.querySelector('#sc-video');
  if (!v?.videoWidth) return;
  const s = frameSample(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame'));
  const moving = prevGray ? frameDiff(s.gray, prevGray) : 99;
  prevGray = s.gray;
  if (s.contrast < 16) { stable = 0; needChange = false; frameColor(''); if (!busy) hint(); return; }
  if (needChange) {
    if (moving >= 12 || frameDiff(s.gray, lastShot) >= 22) needChange = false;
    else if (missStreak === 1 && Date.now() - lastShotAt > 1200) needChange = false; // one quick retry after a miss
    else return;
  }
  stable = moving < 7 ? stable + 1 : 0;
  if (stable < 1) { frameColor(''); return; }
  lastShot = s.gray; lastShotAt = Date.now(); needChange = true;
  frameColor('ok');
  analyze(s.big, { manual: false });
}

function shoot() {
  const v = root.querySelector('#sc-video');
  if (!v.videoWidth) return;
  navigator.vibrate?.(15);
  analyze(cropCard(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame')), { manual: true });
}

const readLineOf = r => game === 'pokemon'
  ? `${r.read.name || '?'}${r.read.number ? ` · #${r.read.number}${r.read.setTotal ? '/' + r.read.setTotal : ''}` : ''}`
  : `${r.read.name || '?'}${r.read.set ? ` · ${r.read.set}` : ''}${r.read.number ? ` #${r.read.number}` : ''}`;

async function analyze(cardCanvas, { manual }) {
  if (busy) return;
  busy = true;
  root.querySelector('#sc-shoot').disabled = true;
  const out = root.querySelector('#sc-out');
  if (manual && !bulk()) out.innerHTML = '<div class="result-card"><div class="skeleton"></div></div>';
  try {
    navigator.vibrate?.(20);
    hint(bulk() ? 'Reading…' : 'Locked · move anytime', true);
    const r = lockEntry && bulk() ? await recognizeInSet(cardCanvas, game, lockEntry) : await recognize(cardCanvas, game);
    if (!root.isConnected) return;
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
      } else hint("Couldn't read it. Tilt to cut glare.");
    } else if (r.confident) {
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
  s.recent = [{ game: c.game, setId: c.game === 'mtg' ? (c.setCode || '').toLowerCase() : (c.setId || ''), name: c.set }, ...(s.recent || [])].slice(0, 6);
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
  const flagged = s.items.filter(i => !i.conf).length;
  const fm = s.finishMode;
  const finishBtn = game === 'mtg' ? ['foil', 'Foil'] : ['reverseHolofoil', 'Reverse'];
  box.innerHTML = `<div class="tray glass">
    <div class="tray-head">
      <div><b class="mono">${n}</b> <span class="muted">card${n === 1 ? '' : 's'}</span> · <span class="mono">${money(value)}</span>${flagged ? ` · <span class="flag">${flagged} to check</span>` : ''}</div>
      <span class="spacer"></span>
      <button class="chip ${fm ? 'on' : ''}" id="tr-fin" data-f="${finishBtn[0]}">${finishBtn[1]}</button>
      ${n ? `<button class="btn sm primary" id="tr-done">Review &amp; add</button>` : ''}
    </div>
    ${s.suggest ? `<button class="chip suggest" id="tr-suggest">Lock to ${esc(s.suggest.name)}? Faster for this pile</button>` : ''}
    ${n ? `<div class="tray-strip">${s.items.slice(0, 40).map(i => `<button class="tr-item ${i.conf ? '' : 'warn'}" data-i="${i.id}">
      ${i.card ? `<img src="${esc(i.card.image || '')}" alt="">` : `<img src="${i.shot}" alt="">`}
      ${i.qty > 1 ? `<span class="q">×${i.qty}</span>` : ''}${i.conf ? '' : '<span class="w">?</span>'}</button>`).join('')}</div>`
      : '<div class="small muted" style="padding:2px 2px 4px">Scanned cards collect here. Tap one to fix it; nothing is added until you review.</div>'}
  </div>`;
}

function onTrayClick(e) {
  const s = session();
  if (e.target.closest('#tr-done')) return review();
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
function editItem(it) {
  if (!it) return;
  const s = session();
  if (!it.card) {
    // A miss: search for it.
    const m = modal(`<h3>Couldn't read this one <button class="btn sm" data-close>Close</button></h3>
      <div class="row" style="gap:12px;align-items:flex-start"><img src="${it.shot}" alt="" style="width:110px;border-radius:6px">
      <div class="grow"><button class="btn primary block" id="ed-find">Find card</button><button class="btn block danger" id="ed-del" style="margin-top:8px">Remove</button></div></div>`);
    m.el.querySelector('#ed-find').onclick = () => { m.close(); openSearch({ game, initial: it.guess || '', title: 'Which card is it?', onPick: c => { Object.assign(it, { key: c.key, card: slim(c), conf: true }); cacheCard(c); save(); drawTray(); } }); };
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
    <button class="btn block" id="ed-search" style="margin-top:10px">Search for the right card</button>`);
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
  m.el.querySelector('#ed-search').onclick = () => { m.close(); openSearch({ game, initial: c.name, title: 'Find the right card', onPick: x => { cacheCard(x); Object.assign(it, { key: x.key, card: slim(x), conf: true, finish: null }); done(); } }); };
  if (!it.conf) { it.conf = true; done(); } // opened = checked
}

// Review the whole pile, pick binder/condition, add everything at once.
function review() {
  const s = session();
  const items = s.items;
  const missing = items.filter(i => !i.card);
  const ok = items.filter(i => i.card);
  const n = ok.reduce((t, i) => t + i.qty, 0);
  const value = ok.reduce((t, i) => t + (priceOf(i) ?? 0) * i.qty, 0);
  const bs = binders();
  const m = modal(`<h3>Add ${n} card${n === 1 ? '' : 's'} <button class="btn sm" data-close>Back</button></h3>
    <p class="mono" style="margin:-6px 0 12px">${money(value)}</p>
    ${missing.length ? `<p class="small" style="color:var(--down);margin:0 0 10px">${missing.length} couldn't be read. Tap them in the tray to fix, or they'll be skipped.</p>` : ''}
    <label class="field"><span>Binder</span><input class="input" id="rv-binder" list="rv-bl" placeholder="No binder" value="${esc(s.binder || '')}"><datalist id="rv-bl">${bs.map(b => `<option value="${esc(b)}">`).join('')}</datalist></label>
    <label class="field"><span>Condition</span><select class="input" id="rv-cond">${['NM', 'LP', 'MP', 'HP', 'DMG'].map(c => `<option ${c === (s.condition || 'NM') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <div class="list" style="max-height:38vh;overflow:auto">${ok.map(i => `<div class="li"><img class="thumb" src="${esc(i.card.image || '')}" alt=""><div class="grow"><div class="t">${i.qty > 1 ? `<span class="mono">${i.qty}×</span> ` : ''}${esc(i.card.name)}</div><div class="s">${esc(i.card.set || '')} · #${esc(i.card.number || '')} · ${esc(finishLabel(i.card.game, i.finish || defaultFinish(i.card)))}</div></div><div class="v">${money(priceOf(i))}</div></div>`).join('')}</div>
    <button class="btn primary block" id="rv-add" style="margin-top:12px" ${n ? '' : 'disabled'}>Add ${n} to collection</button>
    <button class="btn block" id="rv-clear" style="margin-top:6px">Clear tray</button>`);
  m.el.querySelector('#rv-add').onclick = () => {
    const binder = m.el.querySelector('#rv-binder').value.trim();
    const condition = m.el.querySelector('#rv-cond').value;
    s.binder = binder; s.condition = condition;
    batch(() => { for (const i of ok) addItem(i.card, { qty: i.qty, finish: i.finish || defaultFinish(i.card), condition, binder }); });
    s.items = missing;
    save(); drawTray(); m.close();
    toast(`Added ${n} cards · ${money(value)}`, 3000);
  };
  m.el.querySelector('#rv-clear').onclick = async () => {
    m.close();
    if (await confirmBox(`Clear ${items.length} scanned card${items.length === 1 ? '' : 's'} without adding them?`, 'Clear')) { s.items = []; save(); drawTray(); }
  };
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
  </div>`;
  wrap.appendChild(el);
  analyze.paused = true;
  el.querySelector('#coach-auto').onchange = e => { state.settings.autoScan = e.target.checked; save(); };
  const done = () => { state.settings.scanCoached = true; save(); el.remove(); resume(); hint(); };
  el.querySelector('#coach-ok').onclick = done;
  el.addEventListener('keydown', e => { if (e.key === 'Escape') done(); });
  setTimeout(() => el.querySelector('#coach-ok').focus(), 50);
}
