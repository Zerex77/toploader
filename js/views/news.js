// News & releases: upcoming/recent sets for both games, plus a merged news feed.
import { esc, timeAgo } from '../ui.js';
import { mtgSets } from '../api/mtg.js';
import { pokemonSets } from '../api/pokemon.js';
import { workerEnabled, getNews } from '../api/feeds.js';

let root, src = 'all';

export function render(el) {
  root = el;
  root.innerHTML = `
    <h1>News & releases</h1>
    <p class="sub">Release dates, meta shifts and announcements for Pokémon and Magic.</p>
    <h2>Release calendar</h2>
    <div id="n-rel"><div class="skeleton"></div></div>
    <h2>Latest news <span class="seg" id="n-src"><button data-s="all" class="on">All</button><button data-s="pokemon">Pokémon</button><button data-s="mtg">MTG</button></span></h2>
    <div id="n-feed"><div class="skeleton"></div><div class="skeleton" style="margin-top:8px"></div></div>`;
  root.querySelector('#n-src').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    src = b.dataset.s;
    root.querySelectorAll('#n-src button').forEach(x => x.classList.toggle('on', x === b));
    drawFeed();
  };
  drawReleases(); drawFeed();
}

async function drawReleases() {
  const box = root.querySelector('#n-rel');
  const today = new Date().toISOString().slice(0, 10);
  const [m, p] = await Promise.all([mtgSets().catch(() => []), pokemonSets().catch(() => [])]);
  const MAIN = /^(expansion|core|masters|draft_innovation|commander|funny)$/;
  const mtg = m.filter(s => MAIN.test(s.set_type) && !s.digital).map(s => ({ game: 'mtg', name: s.name, date: s.released_at, icon: s.icon_svg_uri, type: s.set_type.replace('_', ' '), url: `https://scryfall.com/sets/${s.code}` }));
  const poke = p.map(s => ({ game: 'pokemon', name: s.name, date: (s.releaseDate || '').replace(/\//g, '-'), icon: s.images?.symbol, type: s.series, url: `https://www.pokemon.com/us/pokemon-tcg` }));
  const all = [...mtg, ...poke].filter(s => s.date);
  const upcoming = all.filter(s => s.date > today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10);
  const recent = all.filter(s => s.date <= today).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
  const row = s => `<a class="li" target="_blank" rel="noopener" href="${esc(s.url)}">
    ${s.icon ? `<img src="${esc(s.icon)}" alt="" style="width:28px;height:28px;object-fit:contain;filter:${s.game === 'mtg' ? 'invert(1)' : 'none'}">` : ''}
    <div class="grow"><div class="t">${esc(s.name)}</div><div class="s">${s.game === 'mtg' ? 'MTG' : 'Pokémon'} · ${esc(s.type || '')}</div></div>
    <div class="v small">${new Date(s.date + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</div></a>`;
  box.innerHTML = `
    <div class="small muted" style="margin:0 2px 6px;font-weight:700">UPCOMING</div>
    <div class="list">${upcoming.map(row).join('') || '<p class="small muted">No announced dates found.</p>'}</div>
    <div class="small muted" style="margin:14px 2px 6px;font-weight:700">RECENTLY RELEASED</div>
    <div class="list">${recent.map(row).join('')}</div>
    <p class="small muted">MTG dates from Scryfall (includes announced sets). Pokémon sets appear once released, so upcoming Pokémon sets show up in the news feed first.</p>`;
}

async function drawFeed() {
  const box = root.querySelector('#n-feed');
  if (!workerEnabled()) {
    box.innerHTML = `<div class="notice">The news feed needs the free feeds server (README → Cloudflare Worker). Until then:
      <a target="_blank" rel="noopener" href="https://www.pokebeach.com">PokeBeach</a> ·
      <a target="_blank" rel="noopener" href="https://magic.wizards.com/en/news">Wizards news</a> ·
      <a target="_blank" rel="noopener" href="https://edhrec.com/articles">EDHREC</a> ·
      <a target="_blank" rel="noopener" href="https://www.mtggoldfish.com/articles">MTGGoldfish</a></div>`;
    return;
  }
  try {
    const items = (await getNews()).filter(n => src === 'all' || n.game === src);
    box.innerHTML = items.length ? `<div class="list">${items.slice(0, 40).map(n => `<a class="news-item" target="_blank" rel="noopener" href="${esc(n.url)}">
      <div class="src">${esc(n.source)} · ${esc(timeAgo(n.date))}</div><div class="t">${esc(n.title)}</div>${n.summary ? `<div class="d">${esc(n.summary)}</div>` : ''}</a>`).join('')}</div>`
      : '<div class="empty"><b>No news right now</b></div>';
  } catch (e) {
    box.innerHTML = `<div class="empty"><b>Couldn't load news</b>${esc(e.message)}</div>`;
  }
}
