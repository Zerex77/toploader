// Camera scanner screen.
import { esc, money, toast } from '../ui.js';
import { cropCard, cropFromFile, recognize, getOcr } from '../scanner.js';
import { openAddSheet, openSearch, resultRow } from './add.js';
import { addItem, state, save } from '../store.js';

let root, stream = null, game, busy = false, results = [];

export async function render(el) {
  root = el;
  game = state.settings.scanGame || 'pokemon';
  const rapid = !!state.settings.rapid;
  root.innerHTML = `
    <div class="row"><h1>Scan</h1><span class="spacer"></span>
      <div class="seg" id="sc-game"><button data-g="pokemon" class="${game === 'pokemon' ? 'on' : ''}">Pokémon</button><button data-g="mtg" class="${game === 'mtg' ? 'on' : ''}">MTG</button></div></div>
    <p class="sub">Fill the frame with the card. Keep the name (top band) and number (bottom band) sharp and glare-free.</p>
    <div class="scanner" id="sc-box">
      <video id="sc-video" playsinline muted autoplay></video>
      <div class="frame" id="sc-frame"></div>
      <div class="status hidden" id="sc-status"></div>
      <div class="hint" id="sc-hint">Starting camera…</div>
    </div>
    <button class="shutter" id="sc-shoot" aria-label="Scan card" disabled></button>
    <div class="row wrap" style="justify-content:center;margin-top:12px">
      <label class="btn sm"><input type="file" accept="image/*" capture="environment" id="sc-file" hidden>Use a photo</label>
      <button class="btn sm" id="sc-search">Search by name</button>
      <label class="btn sm"><input type="checkbox" id="sc-rapid" ${rapid ? 'checked' : ''}> Rapid add</label>
    </div>
    <p class="small muted" style="text-align:center">Rapid add puts the top match straight into your collection (NM, ×1) so you can scan a stack quickly.</p>
    <div id="sc-out"></div>`;

  root.querySelector('#sc-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g; state.settings.scanGame = game; save();
    root.querySelectorAll('#sc-game button').forEach(x => x.classList.toggle('on', x === b));
  };
  root.querySelector('#sc-rapid').onchange = e => { state.settings.rapid = e.target.checked; save(); };
  root.querySelector('#sc-shoot').onclick = () => shoot();
  root.querySelector('#sc-file').onchange = async e => { const f = e.target.files[0]; if (f) analyze(await cropFromFile(f)); e.target.value = ''; };
  root.querySelector('#sc-search').onclick = () => openSearch({ game });
  root.querySelector('#sc-out').addEventListener('click', e => {
    const row = e.target.closest('[data-key]'); if (!row) return;
    pick(results.find(r => r.key === row.dataset.key));
  });
  getOcr().catch(() => {}); // warm up the text reader while the camera starts
  startCamera();
}

export function leave() { stopCamera(); }

async function startCamera() {
  const hint = root.querySelector('#sc-hint');
  if (!navigator.mediaDevices?.getUserMedia) { hint.textContent = 'Camera not available here. Use "Use a photo" instead.'; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
    const v = root.querySelector('#sc-video');
    v.srcObject = stream;
    await v.play().catch(() => {});
    hint.textContent = 'Line the card up with the frame, then tap the button';
    root.querySelector('#sc-shoot').disabled = false;
  } catch (e) {
    hint.textContent = e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in your browser settings, or use a photo.' : 'Could not start the camera. Use a photo instead.';
  }
}

function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

function setStatus(text) {
  const s = root.querySelector('#sc-status');
  s.textContent = text || '';
  s.classList.toggle('hidden', !text);
}

async function shoot() {
  const v = root.querySelector('#sc-video');
  if (!v.videoWidth) return;
  navigator.vibrate?.(15);
  analyze(cropCard(v, root.querySelector('#sc-box'), root.querySelector('#sc-frame')));
}

async function analyze(cardCanvas) {
  if (busy) return;
  busy = true;
  root.querySelector('#sc-shoot').disabled = true;
  const out = root.querySelector('#sc-out');
  out.innerHTML = '<div class="skeleton" style="margin-top:14px"></div>';
  try {
    setStatus('Reading card…');
    const r = await recognize(cardCanvas, game);
    results = r.candidates;
    const readLine = game === 'pokemon'
      ? `${r.read.name || '?'}${r.read.number ? ` · #${r.read.number}${r.read.setTotal ? '/' + r.read.setTotal : ''}` : ''}`
      : `${r.read.name || '?'}${r.read.set ? ` · ${r.read.set}` : ''}${r.read.number ? ` #${r.read.number}` : ''}`;
    if (!results.length) {
      out.innerHTML = `<h2>No match found</h2><p class="small muted">Read: “${esc(readLine)}”. Try again with less glare, or search by name.</p>
        <button class="btn block" id="sc-manual">Search “${esc(r.read.name || '')}”</button>`;
      out.querySelector('#sc-manual').onclick = () => openSearch({ game, initial: r.read.name || '' });
    } else if (state.settings.rapid) {
      pick(results[0]);
      out.innerHTML = `<h2>Added <small>read “${esc(readLine)}”</small></h2>${resultRow(results[0])}
        <p class="small muted">Wrong card? Pick the right one below. The added copy can be removed from its card page.</p>
        <div class="list">${results.slice(1, 8).map(resultRow).join('')}</div>`;
    } else {
      out.innerHTML = `<h2>Is it one of these? <small>read “${esc(readLine)}”</small></h2><div class="list">${results.map(resultRow).join('')}</div>`;
    }
  } catch (e) {
    out.innerHTML = `<div class="empty"><b>Scan failed</b>${esc(e.message)}</div>`;
  } finally {
    setStatus('');
    busy = false;
    root.querySelector('#sc-shoot').disabled = !stream;
  }
}

function pick(c) {
  if (!c) return;
  if (state.settings.rapid) {
    addItem(c, {});
    const p = c.variants?.find(v => v.market != null)?.market;
    toast(`Added ${c.name}${p != null ? ' · ' + money(p) : ''}`);
  } else {
    openAddSheet(c, { onDone: () => { root.querySelector('#sc-out').innerHTML = ''; } });
  }
}
