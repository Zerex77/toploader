// Import sheet: bring a collection over from another app's export (or a pasted list).
import { esc, money, modal, toast } from '../ui.js';
import { readFile, resolveRows, commit, finishFor } from '../importer.js';
import { priceFor } from '../store.js';
import { openSearch, resultRow } from './add.js';
import { finishLabel } from '../api/cards.js';

const HOW = [
  ['Collectr', 'Portfolio → ••• (top right) → Export. Collectr emails you the CSV (exports need Collectr Pro).'],
  ['TCGplayer app', 'Account → Default share format → CSV. Then open a collection list and share/export it.'],
  ['ManaBox', 'Collection tab → menu (top right) → Export → CSV. Works for one binder or everything.'],
  ['Moxfield', 'Collection → More → Export CSV.'],
  ['Archidekt', 'Collection → Export → keep the default columns.'],
  ['Deckbox · Dragon Shield · Delver Lens', 'Use their CSV export. Most other apps work too.'],
  ['Just a list', 'Paste lines like "4 Lightning Bolt (2XM) 117" or "1 Charizard 4/102".'],
];

export function openImport() {
  const m = modal(`<h3>Import collection <button class="btn sm" data-close>Close</button></h3>
    <div id="im-body"></div>`);
  const body = m.el.querySelector('#im-body');
  step1(body, m);
}

function step1(body, m) {
  body.innerHTML = `
    <p class="small muted" style="margin:-4px 0 12px">Bring cards over from Collectr, TCGplayer, ManaBox, Moxfield and more. Export a CSV from that app, then pick the file here. Nothing is added until you review it.</p>
    <label class="btn primary block" style="justify-content:center"><input type="file" id="im-file" accept=".csv,.txt,.tsv,text/csv,text/plain" hidden>Choose export file</label>
    <div class="eyebrow" style="margin:16px 0 6px">Or paste a list</div>
    <textarea class="input" id="im-text" rows="5" placeholder="4 Lightning Bolt (2XM) 117&#10;1 Charizard 4/102&#10;Pikachu ex SVI 63"></textarea>
    <button class="btn block" id="im-read" style="margin-top:8px">Read list</button>
    <details style="margin-top:14px"><summary class="small" style="cursor:pointer">How to export from other apps</summary>
      <div class="list" style="margin-top:6px">${HOW.map(([a, t]) => `<div class="li" style="display:block"><div class="t">${esc(a)}</div><div class="s" style="white-space:normal">${esc(t)}</div></div>`).join('')}</div>
    </details>`;
  const go = text => {
    try { step2(body, m, readFile(text)); } catch (e) { toast(e.message, 3500); }
  };
  body.querySelector('#im-file').onchange = async e => { const f = e.target.files[0]; if (f) go(await f.text()); };
  body.querySelector('#im-read').onclick = () => go(body.querySelector('#im-text').value);
}

function step2(body, m, parsed) {
  const { rows, source, other } = parsed;
  const count = rows.reduce((n, r) => n + r.qty, 0);
  const folders = [...new Set(rows.map(r => r.binder).filter(Boolean))];
  body.innerHTML = `
    <div class="eyebrow">${esc(source)}</div>
    <p style="margin:4px 0 12px"><b class="mono">${count.toLocaleString()}</b> cards on <b class="mono">${rows.length.toLocaleString()}</b> lines${other ? ` <span class="muted small">· ${other} from other games skipped</span>` : ''}</p>
    ${parsed.needsGame ? `<div class="field"><span>Which game?</span><div class="seg" id="im-game"><button data-g="pokemon" class="on">Pokémon</button><button data-g="mtg">MTG</button></div></div>` : ''}
    <label class="field"><span>Put them in a binder</span>
      <input class="input" id="im-binder" placeholder="${folders.length ? `Keep their folders (${esc(folders.slice(0, 3).join(', '))}${folders.length > 3 ? '…' : ''})` : 'No binder'}"></label>
    <button class="btn primary block" id="im-go" style="margin-top:6px">Find cards</button>
    <button class="btn block" id="im-back" style="margin-top:6px">Back</button>`;
  let game = 'pokemon';
  body.querySelector('#im-game')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g;
    body.querySelectorAll('#im-game button').forEach(x => x.classList.toggle('on', x === b));
  });
  body.querySelector('#im-back').onclick = () => step1(body, m);
  body.querySelector('#im-go').onclick = async () => {
    rows.forEach(r => { if (!r.game) r.game = game; });
    const binder = body.querySelector('#im-binder').value.trim();
    body.innerHTML = `<div class="eyebrow">Finding cards</div>
      <div class="bar" style="height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:12px 0"><div id="im-bar" style="height:100%;width:0;background:var(--holo, var(--accent));transition:width .2s"></div></div>
      <p class="small muted mono" id="im-prog">0 / ${rows.length}</p>`;
    const bar = body.querySelector('#im-bar'), prog = body.querySelector('#im-prog');
    try {
      await resolveRows(rows, (d, t) => { bar.style.width = `${Math.round(100 * d / t)}%`; prog.textContent = `${d.toLocaleString()} / ${t.toLocaleString()}`; });
    } catch (e) { toast('Lookup failed: ' + e.message, 4000); }
    review(body, m, rows, binder, source);
  };
}

function review(body, m, rows, binder, source) {
  const unit = r => priceFor(r.card, finishFor(r)) ?? 0;
  const draw = () => {
    const ok = rows.filter(r => r.card && !r.loose && !r.skip);
    const check = rows.filter(r => r.card && r.loose && !r.skip);
    const miss = rows.filter(r => !r.card && !r.skip);
    const adding = rows.filter(r => r.card && !r.skip);
    const n = adding.reduce((s, r) => s + r.qty, 0);
    const value = adding.reduce((s, r) => s + unit(r) * r.qty, 0);
    const line = (r, i, kind) => `<div class="li" data-i="${i}">
        ${r.card ? `<img class="thumb" loading="lazy" src="${esc(r.card.image || '')}" alt="">` : '<div class="thumb"></div>'}
        <div class="grow"><div class="t">${r.qty > 1 ? `<span class="mono">${r.qty}×</span> ` : ''}${esc(r.name)}</div>
          <div class="s">${r.card ? `→ ${esc(r.card.set || '')} · #${esc(r.card.number || '')} · ${esc(finishLabel(r.game, finishFor(r)))}` : `Not found${r.setName || r.setCode ? ` · ${esc(r.setName || r.setCode)}` : ''}${r.number ? ` #${esc(r.number)}` : ''}`}</div></div>
        <div class="row" style="gap:6px">${kind !== 'ok' ? `<button class="btn sm" data-fix="${i}">${r.card ? 'Change' : 'Find'}</button>` : ''}<button class="btn sm" data-skip="${i}" title="Skip">✕</button></div></div>`;
    body.innerHTML = `
      <div class="eyebrow">${esc(source)} · review</div>
      <div class="stats" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 14px">
        <div class="card" style="padding:10px"><div class="small muted">Matched</div><div class="mono" style="font-size:20px;color:var(--up)">${ok.length}</div></div>
        <div class="card" style="padding:10px"><div class="small muted">Check</div><div class="mono" style="font-size:20px;color:var(--accent)">${check.length}</div></div>
        <div class="card" style="padding:10px"><div class="small muted">Not found</div><div class="mono" style="font-size:20px;color:var(--down)">${miss.length}</div></div>
      </div>
      ${check.length ? `<div class="eyebrow" style="margin-bottom:4px">Best guess — check the printing</div><div class="list">${check.slice(0, 150).map(r => line(r, rows.indexOf(r), 'check')).join('')}</div>${check.length > 150 ? `<p class="small muted">+${check.length - 150} more</p>` : ''}` : ''}
      ${miss.length ? `<div class="eyebrow" style="margin:12px 0 4px">Couldn't find</div><div class="list">${miss.slice(0, 150).map(r => line(r, rows.indexOf(r), 'miss')).join('')}</div>${miss.length > 150 ? `<p class="small muted">+${miss.length - 150} more</p>` : ''}` : ''}
      ${ok.length ? `<details style="margin-top:12px"><summary class="small" style="cursor:pointer">Show ${ok.length} matched</summary><div class="list">${ok.slice(0, 300).map(r => line(r, rows.indexOf(r), 'ok')).join('')}</div></details>` : ''}
      <div style="position:sticky;bottom:0;background:var(--panel);padding-top:12px;margin-top:12px">
        <button class="btn primary block" id="im-add" ${n ? '' : 'disabled'}>Add ${n.toLocaleString()} cards · ${money(value)}</button>
      </div>`;
    body.querySelector('#im-add').onclick = () => {
      const added = commit(rows, { binder });
      m.close();
      toast(`Imported ${added.toLocaleString()} cards`, 3000);
      location.hash = '#/collection';
    };
  };
  body.onclick = e => {
    const s = e.target.closest('[data-skip]');
    if (s) { rows[+s.dataset.skip].skip = true; draw(); return; }
    const f = e.target.closest('[data-fix]');
    if (f) fix(rows[+f.dataset.fix], draw);
  };
  draw();
}

// Pick the right printing: quick list of close options, or a full search.
function fix(r, done) {
  const pick = c => { r.card = c; r.loose = false; done(); };
  if (r.options?.length > 1) {
    const m = modal(`<h3>Which ${esc(r.name)}? <button class="btn sm" data-close>Cancel</button></h3>
      <div class="list">${r.options.map((c, i) => `<div data-o="${i}" style="cursor:pointer">${resultRow(c)}</div>`).join('')}</div>
      <button class="btn block" id="fx-search" style="margin-top:10px">Search all cards</button>`);
    m.el.onclick = e => {
      const o = e.target.closest('[data-o]');
      if (o) { m.close(); pick(r.options[+o.dataset.o]); }
    };
    m.el.querySelector('#fx-search').onclick = () => { m.close(); openSearch({ game: r.game, initial: r.name, title: `Find ${r.name}`, onPick: pick }); };
    return;
  }
  openSearch({ game: r.game, initial: r.name, title: `Find ${r.name}`, onPick: pick });
}
