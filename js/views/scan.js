// Camera scanner screen with hands-free auto-scan.
import { esc, money, toast } from '../ui.js';
import { cropFromFile, recognize, getOcr, frameSample, frameDiff, cropCard } from '../scanner.js';
import { openAddSheet, openSearch, resultRow } from './add.js';
import { addItem, state, save } from '../store.js';
import { setScanResult } from '../scanstate.js';

let root, stream = null, game, busy = false, results = [];
let timer = null, prevGray = null, stable = 0, lastTried = null, lastTriedAt = 0, paused = false;

const autoOn = () => state.settings.autoScan !== false;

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
        <label class="icon-btn" aria-label="Scan from a photo"><input type="file" accept="image/*" id="sc-file" hidden><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14"/><circle cx="12" cy="12" r="3.5"/></svg></label>
      </div>
      <div class="scan-status glass" id="sc-hint" role="status">Starting camera…</div>
      <button class="shutter" id="sc-shoot" aria-label="Scan card now" disabled></button>
      <div class="scan-dock">
        <div id="sc-out"></div>
        <div class="scan-opts glass">
          <label class="${autoOn() ? 'on' : ''}" id="sc-auto-l"><input type="checkbox" id="sc-auto" ${autoOn() ? 'checked' : ''}> AUTO</label>
          <label class="${state.settings.rapid ? 'on' : ''}" id="sc-rapid-l"><input type="checkbox" id="sc-rapid" ${state.settings.rapid ? 'checked' : ''}> RAPID</label>
          <button id="sc-search" type="button">SEARCH</button>
          <a href="#/collection" style="display:flex;align-items:center;justify-content:center;color:inherit">BINDER</a>
        </div>
      </div>
    </div>`;

  root.querySelector('#sc-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g; state.settings.scanGame = game; save();
    root.querySelectorAll('#sc-game button').forEach(x => x.classList.toggle('on', x === b));
    lastTried = null;
  };
  root.querySelector('#sc-auto').onchange = e => { state.settings.autoScan = e.target.checked; save(); root.querySelector('#sc-auto-l').classList.toggle('on', e.target.checked); resume(); hint(); };
  root.querySelector('#sc-rapid').onchange = e => { state.settings.rapid = e.target.checked; save(); root.querySelector('#sc-rapid-l').classList.toggle('on', e.target.checked); };
  root.querySelector('#sc-shoot').onclick = () => shoot();
  root.querySelector('#sc-file').onchange = async e => { const f = e.target.files[0]; if (f) analyze(await cropFromFile(f), { manual: true }); e.target.value = ''; };
  root.querySelector('#sc-search').onclick = () => openSearch({ game });
  root.querySelector('#sc-out').addEventListener('click', e => {
    if (e.target.closest('#sc-next')) { root.querySelector('#sc-out').innerHTML = ''; resume(); return; }
    const row = e.target.closest('[data-key]'); if (!row) return;
    pick(results.find(r => r.key === row.dataset.key), { chosen: true });
  });
  getOcr().catch(() => {}); // warm up the text reader while the camera starts
  startCamera();
}

export function leave() { stopCamera(); document.body.classList.remove('scanning'); }

function hint(text, lock = false) {
  const h = root?.querySelector('#sc-hint');
  if (!h) return;
  const t = text || (autoOn() ? 'HOLD A CARD IN THE FRAME' : 'LINE UP THE CARD, THEN TAP');
  h.innerHTML = `<i></i>${t.toUpperCase().replace(/&/g, '&amp;').replace(/</g, '&lt;')}`;
  h.classList.toggle('lock', lock);
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { hint('Camera not available here. Use "Use a photo" instead.'); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 }, focusMode: 'continuous' }, audio: false });
    const v = root.querySelector('#sc-video');
    v.srcObject = stream;
    await v.play().catch(() => {});
    root.querySelector('#sc-shoot').disabled = false;
    hint();
    timer = setInterval(tick, 450);
  } catch (e) {
    hint(e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in your browser settings, or use a photo.' : 'Could not start the camera. Use a photo instead.');
  }
}

function stopCamera() {
  clearInterval(timer); timer = null;
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

function setStatus(text) { if (text) hint(text, true); }

// Frame look: '' idle, gold = settling, green = captured, red = missed.
function frameColor(c) {
  const f = root?.querySelector('#sc-frame');
  if (!f) return;
  f.classList.toggle('locked', c === '#3ecf8e');
  const beam = root.querySelector('#sc-beam');
  if (beam) beam.style.display = c === '#3ecf8e' ? 'none' : '';
}

function resume() { paused = false; prevGray = null; stable = 0; }

// Auto-scan loop: wait for a card that's present, steady and new, then read it.
function tick() {
  if (!root?.isConnected) return stopCamera();
  if (!autoOn() || busy || paused || document.hidden || document.querySelector('.modal-bg')) return;
  const v = root.querySelector('#sc-video');
  if (!v?.videoWidth) return;
  const s = frameSample(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame'));
  if (s.contrast < 16) { stable = 0; prevGray = s.gray; frameColor(''); hint('Hold a card in the frame'); return; }
  const moving = prevGray ? frameDiff(s.gray, prevGray) : 99;
  prevGray = s.gray;
  stable = moving < 7 ? stable + 1 : 0;
  // Don't re-read the card we just handled until it changes (or 5 s pass, for retries after a miss).
  if (lastTried && frameDiff(s.gray, lastTried) < 16 && Date.now() - lastTriedAt < 5000) { hint('Next card when ready'); return; }
  if (stable < 1) { frameColor('#f2b544'); hint('Hold steady…'); return; }
  lastTried = s.gray; lastTriedAt = Date.now();
  frameColor('#3ecf8e');
  analyze(s.big, { manual: false });
}

function shoot() {
  const v = root.querySelector('#sc-video');
  if (!v.videoWidth) return;
  navigator.vibrate?.(15);
  analyze(cropCard(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame')), { manual: true });
}

async function analyze(cardCanvas, { manual }) {
  if (busy) return;
  busy = true;
  root.querySelector('#sc-shoot').disabled = true;
  const out = root.querySelector('#sc-out');
  if (manual) out.innerHTML = '<div class="result-card"><div class="skeleton"></div></div>';
  try {
    // The picture is captured: the phone can move while we identify it.
    navigator.vibrate?.(25);
    hint('Locked · move anytime', true);
    const r = await recognize(cardCanvas, game);
    if (!root.isConnected) return;
    results = r.candidates;
    const readLine = game === 'pokemon'
      ? `${r.read.name || '?'}${r.read.number ? ` · #${r.read.number}${r.read.setTotal ? '/' + r.read.setTotal : ''}` : ''}`
      : `${r.read.name || '?'}${r.read.set ? ` · ${r.read.set}` : ''}${r.read.number ? ` #${r.read.number}` : ''}`;
    if (!results.length) {
      if (manual) {
        const shot = cardCanvas.toDataURL('image/jpeg', 0.6);
        out.innerHTML = `<div class="result-card"><h2>No match found</h2>
          <div class="row" style="align-items:flex-start;gap:12px">
            <img src="${shot}" alt="What the camera captured" style="width:96px;border-radius:8px;border:1px solid var(--line)">
            <p class="small muted" style="margin:0">Read: “${esc(readLine)}”.<br>This is what the camera captured. The card should fill the picture, with the name along the top edge and the number along the bottom. Try again with less glare, or search by name.</p>
          </div>
          <button class="btn block" id="sc-manual" style="margin-top:10px">Search “${esc(r.read.name || '')}”</button></div>`;
        out.querySelector('#sc-manual').onclick = () => openSearch({ game, initial: r.read.name || '' });
      } else {
        hint(`Couldn't read it (saw “${readLine}”). Tilt to cut glare.`);
      }
      frameColor('#f06a6a');
    } else if (r.confident && !state.settings.rapid) {
      // Sure of the card: jump straight to its page with the add sheet open.
      setScanResult(results[0].key, results.slice(1, 8), readLine);
      stopCamera();
      location.hash = '#/card/' + encodeURIComponent(results[0].key);
      return;
    } else if (state.settings.rapid && r.confident) {
      pick(results[0]);
      navigator.vibrate?.([20, 40, 20]);
      clearTimeout(analyze._t); analyze._t = setTimeout(() => { if (!paused && root.isConnected) root.querySelector('#sc-out').innerHTML = ''; }, 6000);
      out.innerHTML = `<div class="result-card"><h2>Added <small>${esc(readLine)}</small></h2>${resultRow(results[0])}
        ${results.length > 1 ? `<p class="small muted">Wrong one? Tap the right card below to add it instead (remove the wrong copy from its card page).</p>
        <div class="list">${results.slice(1, 6).map(resultRow).join('')}</div>` : ''}</div>`;
    } else {
      paused = true;
      navigator.vibrate?.(30);
      out.innerHTML = `<div class="result-card"><h2>Which one? <small>best match first</small></h2><div class="list">${results.map(resultRow).join('')}</div>
        <button class="btn block" id="sc-next" style="margin-top:10px">None of these · scan again</button></div>`;
    }
  } catch (e) {
    if (manual) out.innerHTML = `<div class="result-card"><div class="empty"><b>Scan failed</b>${esc(e.message)}</div></div>`;
    else hint('Scan failed: ' + e.message);
  } finally {
    if (root.isConnected && !paused) hint();
    busy = false;
    if (root.isConnected) root.querySelector('#sc-shoot').disabled = !stream;
    setTimeout(() => frameColor(''), 900);
  }
}

function pick(c, { chosen = false } = {}) {
  if (!c) return;
  if (state.settings.rapid) {
    addItem(c, {});
    const p = c.variants?.find(v => v.market != null)?.market;
    toast(`Added ${c.name}${p != null ? ' · ' + money(p) : ''}`);
  } else {
    openAddSheet(c, { onDone: () => { root.querySelector('#sc-out').innerHTML = ''; resume(); } });
  }
  if (chosen && state.settings.rapid) resume();
}
