// Playtester: goldfish a deck. Library, hand, battlefield, graveyard, exile and command zone;
// draw, London mulligan, turns, tap/untap, counters, life, tokens. Tap any card for its actions.
import { esc, modal, toast } from '../ui.js';
import { norm, isBasic } from '../decklist.js';
import { reduced } from '../motion.js';

const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const imgFor = (d, c) => c.print?.image || d.priced?.[norm(c.name)]?.image
  || (d.game === 'mtg' ? `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(c.name.split(' // ')[0])}` : '');

export function openPlaytest(d) {
  let uid = 0;
  const mk = (c, extra = {}) => ({ uid: ++uid, name: c.name, img: imgFor(d, c), t: d.priced?.[norm(c.name)]?.t || (isBasic(c.name) ? 'Basic Land' : ''), ...extra });
  const deckCards = d.cards.filter(c => !['commander', 'maybe', 'side'].includes(c.board)).flatMap(c => Array.from({ length: c.qty || 1 }, () => c));
  const commanders = d.cards.filter(c => c.board === 'commander');
  const tokenList = [...new Map(Object.values(d.priced || {}).flatMap(i => i?.tk || []).map(t => [t.name, t])).values()];
  const startLife = d.game === 'mtg' && commanders.length ? 40 : 20;

  let S; // game state
  const reset = () => {
    uid = 0;
    S = { lib: shuffle(deckCards.map(c => mk(c))), hand: [], bf: [], gy: [], ex: [], cmd: commanders.map(c => mk(c, { commander: true })),
      life: startLife, turn: 1, mulls: 0, phase: 'mull', bottomPick: new Set(), casts: {} };
    S.hand = S.lib.splice(0, 7);
  };
  reset();

  const ov = document.createElement('div');
  ov.className = 'pt';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-label', `Playtest ${d.name}`);
  document.body.appendChild(ov);
  document.documentElement.classList.add('pt-open');
  const close = () => { ov.remove(); document.documentElement.classList.remove('pt-open'); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape' && !document.querySelector('.modal-bg')) close(); };
  document.addEventListener('keydown', onKey);

  const face = (c, cls = '') => `<button type="button" class="pt-card ${cls}${c.tapped ? ' tapped' : ''}" data-uid="${c.uid}" aria-label="${esc(c.name)}${c.tapped ? ', tapped' : ''}${c.ctr ? `, ${c.ctr} counters` : ''}">
    <span class="ph">${esc(c.name)}</span>${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy" draggable="false" onerror="this.remove()">` : ''}
    ${c.ctr ? `<span class="pt-ctr">${c.ctr > 0 ? '+' : ''}${c.ctr}</span>` : ''}${c.token ? '<span class="pt-tok">Token</span>' : ''}</button>`;
  const pile = (key, label, list) => `<button type="button" class="pt-pile" data-pile="${key}" aria-label="${label}: ${list.length}">
    ${list.length && key !== 'lib' ? `<img src="${esc(list[list.length - 1].img || '')}" alt="">` : '<span class="pt-back"></span>'}<b>${label}</b><span class="mono">${list.length}</span></button>`;
  const isLand = c => /\bLand\b/.test(c.t) && !/^(Instant|Sorcery)/.test(c.t);

  const draw = () => {
    const lands = S.bf.filter(isLand), perms = S.bf.filter(c => !isLand(c));
    const mull = S.phase === 'mull', bottom = S.phase === 'bottom';
    ov.innerHTML = `
      <header class="pt-top">
        <button class="icon-btn" id="pt-close" aria-label="Close playtest"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        <div class="pt-stat"><span>TURN</span><b class="mono">${S.turn}</b></div>
        <div class="pt-life"><button id="pt-l-" aria-label="Lose 1 life">−</button><div class="pt-stat"><span>LIFE</span><b class="mono">${S.life}</b></div><button id="pt-l+" aria-label="Gain 1 life">+</button></div>
        <button class="icon-btn" id="pt-more" aria-label="More actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg></button>
      </header>
      <div class="pt-piles">
        ${S.cmd.length || commanders.length ? pile('cmd', 'Command', S.cmd) : ''}
        ${pile('lib', 'Library', S.lib)}${pile('gy', 'Graveyard', S.gy)}${pile('ex', 'Exile', S.ex)}
      </div>
      <section class="pt-bf" aria-label="Battlefield">
        ${S.bf.length ? '' : `<p class="pt-empty">${mull ? 'Keep this hand or mulligan.' : 'Tap a card in your hand to play it.'}</p>`}
        ${perms.length ? `<div class="pt-row">${perms.map(c => face(c)).join('')}</div>` : ''}
        ${lands.length ? `<div class="pt-row lands">${lands.map(c => face(c)).join('')}</div>` : ''}
      </section>
      ${mull ? `<div class="pt-banner"><span>${S.mulls ? `Mulligan ${S.mulls} · you'll put ${S.mulls} on the bottom` : 'Opening hand'}</span><button class="btn sm" id="pt-mull">Mulligan</button><button class="btn sm primary" id="pt-keep">Keep</button></div>` : ''}
      ${bottom ? `<div class="pt-banner"><span>Tap ${S.mulls} card${S.mulls > 1 ? 's' : ''} to put on the bottom (${S.bottomPick.size}/${S.mulls})</span><button class="btn sm primary" id="pt-bottom" ${S.bottomPick.size === S.mulls ? '' : 'disabled'}>Done</button></div>` : ''}
      <section class="pt-hand" aria-label="Hand, ${S.hand.length} cards">${S.hand.map(c => face(c, bottom && S.bottomPick.has(c.uid) ? 'picked' : '')).join('') || '<p class="pt-empty">Your hand is empty.</p>'}</section>
      <footer class="pt-bar">
        <button class="btn" id="pt-draw" ${S.lib.length && !mull && !bottom ? '' : 'disabled'}>Draw</button>
        <button class="btn" id="pt-untap" ${mull || bottom ? 'disabled' : ''}>Untap all</button>
        <button class="btn primary" id="pt-next" ${mull || bottom ? 'disabled' : ''}>Next turn</button>
      </footer>`;
  };

  const all = () => [S.lib, S.hand, S.bf, S.gy, S.ex, S.cmd];
  const zoneOf = c => all().find(z => z.includes(c));
  const find = u => all().flat().find(c => c.uid === +u);
  const move = (c, to, where = 'end') => {
    const z = zoneOf(c); if (z) z.splice(z.indexOf(c), 1);
    c.tapped = false; if (to !== S.bf) c.ctr = 0;
    if (c.token && to !== S.bf) { draw(); return; } // tokens stop existing off the battlefield
    if (c.commander && (to === S.gy || to === S.ex)) {
      // Commanders usually go back to the command zone.
      to = S.cmd;
    }
    where === 'top' ? to.unshift(c) : to.push(c);
    draw();
  };
  const drawCard = (n = 1) => { for (let i = 0; i < n && S.lib.length; i++) S.hand.push(S.lib.shift()); draw(); if (!reduced()) ov.querySelector('.pt-hand .pt-card:last-child')?.animate([{ transform: 'translateY(60px)', opacity: 0 }, {}], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' }); };

  // What you can do with a card depends on where it is.
  const cardSheet = c => {
    const z = zoneOf(c);
    const opts = [];
    if (z === S.hand) opts.push(['bf', 'Play to battlefield', 'primary'], ['gy', 'Discard'], ['ex', 'Exile'], ['top', 'Put on top of library'], ['bottom', 'Put on bottom of library']);
    if (z === S.bf) opts.push(['tap', c.tapped ? 'Untap' : 'Tap', 'primary'], ['c+', '+1 counter'], ['c-', '−1 counter'], ['hand', 'Return to hand'], ['gy', c.token ? 'Remove token' : 'Graveyard'], ['ex', 'Exile'], ['top', 'Put on top of library'], ...(c.commander ? [['cmd', 'Command zone']] : []), ...(!c.token ? [] : [['copy', 'Make a copy']]));
    if (z === S.gy || z === S.ex) opts.push(['hand', 'Return to hand', 'primary'], ['bf', 'Put onto battlefield'], ['top', 'Put on top of library'], ...(z === S.gy ? [['ex', 'Exile']] : [['gy', 'Graveyard']]));
    if (z === S.cmd) { const tax = (S.casts[c.name] || 0) * 2; opts.push(['cast', `Cast${tax ? ` (tax +${tax})` : ''}`, 'primary']); }
    const m = modal(`<div class="pt-sheet"><div class="pt-big">${c.img ? `<img src="${esc(c.img)}" alt="${esc(c.name)}">` : `<span class="ph">${esc(c.name)}</span>`}</div>
      <div class="pt-opts"><b>${esc(c.name)}</b>${opts.map(([k, l, cls]) => `<button class="btn ${cls || ''}" data-o="${k}">${esc(l)}</button>`).join('')}<button class="btn ghost" data-close>Cancel</button></div></div>`);
    m.el.classList.add('pt-sheet-wrap');
    m.el.onclick = e => {
      const b = e.target.closest('[data-o]'); if (!b) return;
      const o = b.dataset.o; m.close();
      if (o === 'bf') move(c, S.bf);
      if (o === 'gy') move(c, S.gy);
      if (o === 'ex') move(c, S.ex);
      if (o === 'hand') move(c, S.hand);
      if (o === 'top') move(c, S.lib, 'top');
      if (o === 'bottom') move(c, S.lib);
      if (o === 'cmd') move(c, S.cmd);
      if (o === 'cast') { S.casts[c.name] = (S.casts[c.name] || 0) + 1; move(c, S.bf); }
      if (o === 'tap') { c.tapped = !c.tapped; draw(); }
      if (o === 'c+') { c.ctr = (c.ctr || 0) + 1; draw(); }
      if (o === 'c-') { c.ctr = (c.ctr || 0) - 1; draw(); }
      if (o === 'copy') { S.bf.push({ ...c, uid: ++uid, tapped: false }); draw(); }
    };
  };

  const pileSheet = key => {
    if (key === 'lib') return librarySheet();
    const list = S[key];
    if (key === 'cmd' && list.length === 1) return cardSheet(list[0]);
    if (!list.length) return toast(key === 'cmd' ? 'Your commander is on the battlefield.' : 'Nothing here yet.');
    const title = { gy: 'Graveyard', ex: 'Exile', cmd: 'Command zone' }[key];
    const m = modal(`<h3>${title} · ${list.length} <button class="btn sm" data-close>Close</button></h3>
      <div class="pt-list">${[...list].reverse().map(c => face(c)).join('')}</div>`);
    m.el.onclick = e => { const b = e.target.closest('[data-uid]'); if (b) { m.close(); cardSheet(find(b.dataset.uid)); } };
  };

  // Look at the top cards: keep on top, send to bottom, or take into hand.
  const librarySheet = () => {
    let n = 3;
    const m = modal('<div id="pt-lib"></div>');
    const box = m.el.querySelector('#pt-lib');
    const render = () => {
      const top = S.lib.slice(0, n);
      box.innerHTML = `<h3>Library · ${S.lib.length} <button class="btn sm" data-close>Done</button></h3>
        <div class="row wrap" style="gap:6px;margin-bottom:10px"><button class="btn sm" data-a="draw">Draw 1</button><button class="btn sm" data-a="shuffle">Shuffle</button><button class="btn sm" data-a="mill">Mill 1</button><button class="btn sm" data-a="more">Look at ${n + 1}</button></div>
        <p class="small muted" style="margin:0 0 8px">Top ${top.length}, left is the top card. Tap one to move it.</p>
        <div class="pt-list">${top.map((c, i) => `<div class="pt-look">${face(c)}<div class="pt-look-a"><button class="btn sm" data-b="${c.uid}">Bottom</button><button class="btn sm" data-h="${c.uid}">Hand</button></div></div>`).join('')}</div>`;
    };
    render();
    box.onclick = e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'draw') { drawCard(); }
      if (a === 'shuffle') { shuffle(S.lib); toast('Library shuffled'); }
      if (a === 'mill' && S.lib.length) { S.gy.push(S.lib.shift()); draw(); }
      if (a === 'more') n++;
      const b = e.target.closest('[data-b]'), h = e.target.closest('[data-h]');
      if (b) { const c = find(b.dataset.b); S.lib.splice(S.lib.indexOf(c), 1); S.lib.push(c); draw(); }
      if (h) { const c = find(h.dataset.h); S.lib.splice(S.lib.indexOf(c), 1); S.hand.push(c); draw(); }
      if (a || b || h) render();
    };
  };

  const tokenSheet = () => {
    const m = modal(`<h3>Create a token <button class="btn sm" data-close>Close</button></h3>
      ${tokenList.length ? `<p class="small muted" style="margin:0 0 8px">Tokens this deck makes</p><div class="pt-list">${tokenList.map((t, i) => `<button type="button" class="pt-card" data-tk="${i}"><img src="https://api.scryfall.com/cards/${encodeURIComponent(t.id)}?format=image&version=normal" alt="${esc(t.name)}" loading="lazy"></button>`).join('')}</div>` : ''}
      <form id="pt-ctok" class="row" style="gap:8px;margin-top:12px"><input class="input" id="pt-tokname" placeholder="Custom token, e.g. 1/1 Goblin" maxlength="40" style="flex:1"><button class="btn primary">Create</button></form>`);
    m.el.onclick = e => { const b = e.target.closest('[data-tk]'); if (b) { const t = tokenList[+b.dataset.tk]; S.bf.push({ uid: ++uid, name: t.name, img: `https://api.scryfall.com/cards/${encodeURIComponent(t.id)}?format=image&version=normal`, t: 'Token', token: true }); m.close(); draw(); } };
    m.el.querySelector('#pt-ctok').onsubmit = e => {
      e.preventDefault();
      const name = m.el.querySelector('#pt-tokname').value.trim() || 'Token';
      S.bf.push({ uid: ++uid, name, img: '', t: 'Token', token: true });
      m.close(); draw();
    };
  };

  const moreSheet = () => {
    const m = modal(`<h3>Playtest <button class="btn sm" data-close>Close</button></h3>
      <div class="menu-list">
        <button data-m="token">Create a token</button>
        <button data-m="shuffle">Shuffle library</button>
        <button data-m="d7">Draw 7 (wheel)</button>
        <button data-m="restart">Start over</button>
      </div>`);
    m.el.onclick = e => {
      const k = e.target.closest('[data-m]')?.dataset.m; if (!k) return;
      m.close();
      if (k === 'token') tokenSheet();
      if (k === 'shuffle') { shuffle(S.lib); toast('Library shuffled'); }
      if (k === 'd7') { S.gy.push(...S.hand); S.hand = []; drawCard(7); }
      if (k === 'restart') { reset(); draw(); }
    };
  };

  ov.addEventListener('click', e => {
    const t = e.target;
    if (t.closest('#pt-close')) return close();
    if (t.closest('#pt-more')) return moreSheet();
    if (t.closest('[id="pt-l-"]')) { S.life--; return draw(); }
    if (t.closest('[id="pt-l+"]')) { S.life++; return draw(); }
    if (t.closest('#pt-draw')) return drawCard();
    if (t.closest('#pt-untap')) { S.bf.forEach(c => { c.tapped = false; }); return draw(); }
    if (t.closest('#pt-next')) { S.turn++; S.bf.forEach(c => { c.tapped = false; }); return drawCard(); }
    if (t.closest('#pt-mull')) { S.mulls++; S.lib = shuffle([...S.lib, ...S.hand]); S.hand = S.lib.splice(0, 7); return draw(); }
    if (t.closest('#pt-keep')) { S.phase = S.mulls ? 'bottom' : 'play'; return draw(); }
    if (t.closest('#pt-bottom')) {
      const picked = S.hand.filter(c => S.bottomPick.has(c.uid));
      S.hand = S.hand.filter(c => !S.bottomPick.has(c.uid)); S.lib.push(...picked); S.bottomPick.clear(); S.phase = 'play';
      return draw();
    }
    const p = t.closest('[data-pile]');
    if (p) return pileSheet(p.dataset.pile);
    const cardEl = t.closest('.pt-card[data-uid]');
    if (!cardEl) return;
    const c = find(cardEl.dataset.uid);
    if (S.phase === 'bottom' && S.hand.includes(c)) {
      S.bottomPick.has(c.uid) ? S.bottomPick.delete(c.uid) : S.bottomPick.size < S.mulls && S.bottomPick.add(c.uid);
      return draw();
    }
    if (S.phase === 'mull') return;
    cardSheet(c);
  });

  draw();
  return { close };
}
