// Decks hub: my decks, new/import, popular Commander decks, Pokémon meta decks.
import { esc, money, modal, toast } from '../ui.js';
import { decks, putRecord } from '../store.js';
import { parseDecklist, coverage } from '../decklist.js';
import { workerEnabled, getHotCommanders, getAverageDeck, importDeckUrl, getPokemonMeta } from '../api/feeds.js';

let root, period = 'week';

export function render(el) {
  root = el;
  root.innerHTML = `
    <div class="row"><h1>Decks</h1><span class="spacer"></span><button class="btn primary" id="d-new">+ New deck</button></div>
    <p class="sub">See what you already own, what's missing, and what it costs to finish.</p>
    <div id="d-mine"></div>
    <h2>Popular Commander decks <span class="seg" id="d-period"><button data-p="week" class="on">Week</button><button data-p="month">Month</button><button data-p="year">Year</button></span></h2>
    <div id="d-hot"></div>
    <h2>Pokémon meta decks</h2>
    <div id="d-pmeta"></div>`;
  root.querySelector('#d-new').onclick = openNewDeck;
  root.querySelector('#d-period').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    period = b.dataset.p;
    root.querySelectorAll('#d-period button').forEach(x => x.classList.toggle('on', x === b));
    drawHot();
  };
  drawMine(); drawHot(); drawPokeMeta();
}

export function refresh() { if (root?.isConnected) drawMine(); }

function drawMine() {
  const list = decks().sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
  const box = root.querySelector('#d-mine');
  if (!list.length) {
    box.innerHTML = '<div class="empty"><b>No decks yet</b>Paste a decklist, import a Moxfield or Archidekt link, or start from a popular deck below.</div>';
    return;
  }
  box.innerHTML = `<div class="list">${list.map(d => {
    const cv = coverage(d);
    return `<a class="li" href="#/deck/${encodeURIComponent(d.id)}">
      ${d.image ? `<img class="thumb" src="${esc(d.image)}" alt="">` : ''}
      <div class="grow"><div class="t">${esc(d.name)}</div>
        <div class="s">${d.game === 'pokemon' ? 'Pokémon' : 'MTG'} · ${cv.have}/${cv.total} owned${d.priced ? ` · ${money(cv.missingCost)} to finish` : ''}</div>
        <div class="progress" style="margin-top:6px"><i style="width:${(cv.pct * 100).toFixed(0)}%"></i></div></div>
      <div class="v">${(cv.pct * 100).toFixed(0)}%</div></a>`;
  }).join('')}</div>`;
}

function needWorker(box) {
  box.innerHTML = `<div class="notice">Popular decks and imports from links need the free feeds server. Follow “Cloudflare Worker” in the README, then add its URL to <code>js/config.js</code>. Pasting a decklist works now.</div>`;
}

async function drawHot() {
  const box = root.querySelector('#d-hot');
  if (!workerEnabled()) return needWorker(box);
  box.innerHTML = '<div class="skeleton"></div><div class="skeleton" style="margin-top:8px"></div>';
  try {
    const list = await getHotCommanders(period);
    box.innerHTML = `<div class="grid">${list.slice(0, 24).map((c, i) => `<button class="tile" data-slug="${esc(c.slug)}" data-name="${esc(c.name)}" data-img="${esc(c.image || '')}">
      <div class="img">${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : ''}</div>
      <span class="badge">#${i + 1}</span>
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="set">${c.decks ? c.decks.toLocaleString() + ' decks' : ''}</div></div></button>`).join('')}</div>
      <p class="small muted">Source: EDHREC. Tap a commander to load its average deck and check it against your collection.</p>`;
    box.onclick = async e => {
      const t = e.target.closest('[data-slug]'); if (!t) return;
      toast('Loading average deck…');
      try {
        const d = await getAverageDeck(t.dataset.slug);
        const rec = putRecord('deck', {
          name: `${t.dataset.name} (EDHREC average)`, game: 'mtg', format: 'commander', commander: t.dataset.name,
          image: t.dataset.img, cards: d.cards, source: { type: 'edhrec', url: `https://edhrec.com/average-decks/${t.dataset.slug}` },
          createdAt: new Date().toISOString(),
        });
        location.hash = '#/deck/' + encodeURIComponent(rec.id);
      } catch (err) { toast('Could not load deck: ' + err.message); }
    };
  } catch (e) {
    box.innerHTML = `<div class="empty"><b>Couldn't load popular decks</b>${esc(e.message)}</div>`;
  }
}

async function drawPokeMeta() {
  const box = root.querySelector('#d-pmeta');
  if (!workerEnabled()) { box.innerHTML = '<p class="small muted">Available once the feeds server is set up.</p>'; return; }
  try {
    const list = await getPokemonMeta();
    if (!list.length) throw new Error('No data');
    box.innerHTML = `<div class="list">${list.slice(0, 12).map(d => `<a class="li" target="_blank" rel="noopener" href="${esc(d.url)}">
      <div class="grow"><div class="t">${esc(d.name)}</div><div class="s">${esc(d.share || '')}${d.count ? ` · ${d.count} players` : ''}</div></div><div class="v small">Lists ↗</div></a>`).join('')}</div>
      <p class="small muted">Source: Limitless TCG. Open a deck, copy its list (export as text), then use New deck → Paste to see what you own.</p>`;
  } catch {
    box.innerHTML = `<p class="small muted">Couldn't load the meta right now. <a target="_blank" rel="noopener" href="https://limitlesstcg.com/decks">Open Limitless TCG ↗</a></p>`;
  }
}

function openNewDeck() {
  const m = modal(`<h3>New deck <button class="btn sm" data-close>Cancel</button></h3>
    <div class="seg" id="n-game" style="margin-bottom:8px"><button data-g="mtg" class="on">MTG</button><button data-g="pokemon">Pokémon</button></div>
    <label class="field"><span>Deck name</span><input class="input" id="n-name" placeholder="e.g. Krenko Goblins"></label>
    <label class="field"><span>Import from link (Moxfield or Archidekt)</span><input class="input" id="n-url" placeholder="https://www.moxfield.com/decks/…"></label>
    <label class="field"><span>…or paste a decklist</span><textarea class="input" id="n-list" placeholder="1 Krenko, Mob Boss\n1 Sol Ring\n...\n\nPokémon Live exports work too:\n4 Charizard ex OBF 125"></textarea></label>
    <p class="small muted">MTG: put the commander under a "Commander" line, or pick it after import.</p>
    <button class="btn primary block" id="n-go">Create deck</button>`);
  let game = 'mtg';
  m.el.querySelector('#n-game').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    game = b.dataset.g;
    m.el.querySelectorAll('#n-game button').forEach(x => x.classList.toggle('on', x === b));
  };
  m.el.querySelector('#n-go').onclick = async e => {
    const btn = e.currentTarget;
    const url = m.el.querySelector('#n-url').value.trim();
    const text = m.el.querySelector('#n-list').value;
    let name = m.el.querySelector('#n-name').value.trim();
    let cards = [], source = null, commander = '';
    btn.disabled = true; btn.textContent = 'Working…';
    try {
      if (url) {
        const d = await importDeckUrl(url);
        cards = d.cards; name = name || d.name; commander = d.commander || ''; source = { type: 'url', url };
        game = d.game || game;
      } else {
        cards = parseDecklist(text, game);
      }
      if (!cards.length) throw new Error('No cards found. Check the list format.');
      commander = commander || cards.find(c => c.board === 'commander')?.name || '';
      const rec = putRecord('deck', { name: name || commander || 'Untitled deck', game, format: game === 'mtg' ? 'commander' : 'standard', commander, cards, source, createdAt: new Date().toISOString() });
      m.close();
      location.hash = '#/deck/' + encodeURIComponent(rec.id);
    } catch (err) {
      toast(err.message);
      btn.disabled = false; btn.textContent = 'Create deck';
    }
  };
}
