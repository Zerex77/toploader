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
  root.innerHTML = `
    <div class="row"><h1>Scan</h1><span class="spacer"></span>
      <div class="seg" id="sc-game"><button data-g="pokemon" class="${game === 'pokemon' ? 'on' : ''}">Pokémon</button><button data-g="mtg" class="${game === 'mtg' ? 'on' : ''}">MTG</button></div></div>
    <p class="sub">Fill the frame with the card. Keep the name and number sharp and free of glare.</p>
    <div class="scanner" id="sc-box">
      <video id="sc-video" playsinline muted autoplay></video>
      <div class="frame" id="sc-frame"></div>
      <div class="status hidden" id="sc-status"></div>
      <div class="hint" id="sc-hint">Starting camera…</div>
    </div>
    <button class="shutter" id="sc-shoot" aria-label="Scan card now" disabled></button>
    <div class="row wrap" style="justify-content:center;margin-top:12px">
      <label class="btn sm"><input type="checkbox" id="sc-auto" ${autoOn() ? 'checked' : ''}> Auto-scan</label>
      <label class="btn sm"><input type="checkbox" id="sc-rapid" ${state.settings.rapid ? 'checked' : ''}> Rapid add</label>
      <label class="btn sm"><input type="file" accept="image/*" capture="environment" id="sc-file" hidden>Use a photo</label>
      <button class="btn sm" id="sc-search">Search by name</button>
    </div>
    <p class="small muted" style="text-align:center">Auto-scan reads a card as soon as it's steady in the frame, then opens it. Rapid add instead puts each confident match straight into your collection (NM, ×1) and keeps scanning.</p>
    <div id="sc-out"></div>`;

  root.querySelector('#sc-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g; state.settings.scanGame = game; save();
    root.querySelectorAll('#sc-game button').forEach(x => x.classList.toggle('on', x === b));
    lastTried = null;
  };
  root.querySelector('#sc-auto').onchange = e => { state.settings.autoScan = e.target.checked; save(); resume(); hint(); };
  root.querySelector('#sc-rapid').onchange = e => { state.settings.rapid = e.target.checked; save(); };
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

export function leave() { stopCamera(); }

function hint(text) {
  const h = root?.querySelector('#sc-hint');
  if (!h) return;
  h.textContent = text || (autoOn() ? 'Hold a card steady in the frame' : 'Line the card up with the frame, then tap the button');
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

function setStatus(text) {
  const s = root.querySelector('#sc-status');
  if (!s) return;
  s.textContent = text || '';
  s.classList.toggle('hidden', !text);
}

function frameColor(c) { const f = root.querySelector('#sc-frame'); if (f) f.style.borderColor = c || ''; }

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
  if (manual) out.innerHTML = '<div class="skeleton" style="margin-top:14px"></div>';
  try {
    // The picture is captured: the phone can move while we identify it.
    navigator.vibrate?.(25);
    setStatus('Got it ✓ Identifying…');
    hint('You can move your phone');
    const r = await recognize(cardCanvas, game);
    if (!root.isConnected) return;
    results = r.candidates;
    const readLine = game === 'pokemon'
      ? `${r.read.name || '?'}${r.read.number ? ` · #${r.read.number}${r.read.setTotal ? '/' + r.read.setTotal : ''}` : ''}`
      : `${r.read.name || '?'}${r.read.set ? ` · ${r.read.set}` : ''}${r.read.number ? ` #${r.read.number}` : ''}`;
    if (!results.length) {
      if (manual) {
        const shot = cardCanvas.toDataURL('image/jpeg', 0.6);
        out.innerHTML = `<h2>No match found</h2>
          <div class="row" style="align-items:flex-start;gap:12px">
            <img src="${shot}" alt="What the camera captured" style="width:96px;border-radius:8px;border:1px solid var(--line)">
            <p class="small muted" style="margin:0">Read: “${esc(readLine)}”.<br>This is what the camera captured. The card should fill the picture, with the name along the top edge and the number along the bottom. Try again with less glare, or search by name.</p>
          </div>
          <button class="btn block" id="sc-manual" style="margin-top:10px">Search “${esc(r.read.name || '')}”</button>`;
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
      out.innerHTML = `<h2>Added <small>read “${esc(readLine)}”</small></h2>${resultRow(results[0])}
        ${results.length > 1 ? `<p class="small muted">Wrong one? Tap the right card below to add it instead (remove the wrong copy from its card page).</p>
        <div class="list">${results.slice(1, 6).map(resultRow).join('')}</div>` : ''}`;
    } else {
      paused = true;
      navigator.vibrate?.(30);
      out.innerHTML = `<h2>Which one is it? <small>best match first</small></h2><div class="list">${results.map(resultRow).join('')}</div>
        <button class="btn block" id="sc-next" style="margin-top:10px">None of these — scan again</button>`;
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (e) {
    if (manual) out.innerHTML = `<div class="empty"><b>Scan failed</b>${esc(e.message)}</div>`;
    else hint('Scan failed: ' + e.message);
  } finally {
    setStatus('');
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
