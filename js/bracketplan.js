// Bracket planner: pick the Commander bracket you want this deck to play at, and get the exact
// changes to get there. Going down means cutting what the bracket doesn't allow (Game Changers,
// mass land denial, chained extra turns, two-card combos) and putting fitting cards in their place.
// Going up means adding Game Changers, combos you're one card away from, fast mana and tutors,
// in place of the deck's least-played cards.
//
// Rules follow WotC's Commander Brackets (beta, last changed Feb 2026):
//   1 Exhibition  no Game Changers, mass land denial, extra turns or two-card combos
//   2 Core        no Game Changers, mass land denial or two-card combos; extra turns not chained
//   3 Upgraded    up to 3 Game Changers; no mass land denial; no chained extra turns; no early two-card combos
//   4 Optimized   no limits beyond the banned list
//   5 cEDH        no limits; built to win as fast as possible
import { esc, money, toast, modal } from './ui.js';
import { norm, isBasic, ownedIndex, mtgInfo } from './decklist.js';
import { analyzeMtg, fetchBracketData, fetchNearCombos, deckHash, BRACKETS } from './power.js';
import { loadCoach, coach, canCoach, typeGroup } from './coach.js';
import { commanders } from './deckops.js';
import { diffDecks, showDeckDiff } from './views/deckdiff.js';
import { card as cachedCard } from './store.js';

export const RULES = {
  1: { gc: 0, mld: false, extra: 0, combos: 'none' },
  2: { gc: 0, mld: false, extra: 1, combos: 'none' },
  3: { gc: 3, mld: false, extra: 1, combos: 'late' },
  4: { gc: Infinity, mld: true, extra: Infinity, combos: 'any' },
  5: { gc: Infinity, mld: true, extra: Infinity, combos: 'any' },
};
export const BLURB = {
  1: 'Theme first. No Game Changers, land destruction, extra turns or two-card combos. Games last 9+ turns.',
  2: 'Like a strong precon. No Game Changers or two-card combos; extra turns only one at a time. 8+ turns.',
  3: 'Upgraded. Up to 3 Game Changers; combos only late in the game. Around 6+ turns.',
  4: 'Optimized. Anything legal: Game Changers, fast mana, tutors, combos. Games can end by turn 4.',
  5: 'cEDH. Tuned to win as fast as possible, against decks doing the same.',
};

export const EXTRA_RX = /take an? extra turn|takes? an extra turn/i;
export const MLD_RX = /destroy all lands|each player sacrifices (all|\w+) lands|lands don'?t untap|nonbasic lands are mountains|exile all lands|return all lands/i;

const memo = new Map();
// Everything the planner needs: bracket data (Commander Spellbook), the commander's EDHREC
// suggestions, and combos one card away. Cached per deck version.
export async function loadPlanData(d) {
  const h = deckHash(d);
  const key = (d.id || d.name) + '|' + h;
  if (memo.has(key)) return memo.get(key);
  const p = (async () => {
    const [sb, cd, near] = await Promise.all([
      d.sb?.hash === h ? d.sb : fetchBracketData(d).catch(() => null),
      canCoach(d) ? loadCoach(d).catch(() => null) : null,
      fetchNearCombos(d).catch(() => ({ combos: [] })),
    ]);
    return { sb, coach: cd, near: near?.combos || [] };
  })();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  return p;
}

// Work out the plan for one target bracket.
export function planFor(d, data, target) {
  const a = analyzeMtg(d, data.sb);
  const R = RULES[target];
  const owned = ownedIndex('mtg');
  const cd = data.coach;
  const c = cd ? coach(d, cd, owned) : null;
  const rec = new Map((cd?.recs || []).map(r => [norm(r.name), r]));
  const playRate = n => rec.get(norm(n))?.pct ?? (cd?.avg.has(norm(n)) ? 0.3 : 0);
  const cmdSet = new Set(commanders(d).map(x => norm(x.name)));
  const infoOf = n => d.priced?.[norm(n)] || null;
  const inDeck = new Set(d.cards.filter(x => x.board !== 'maybe' && x.board !== 'side').map(x => norm(x.name)));
  const ident = new Set(commanders(d).flatMap(x => d.priced?.[norm(x.name)]?.ci || []));

  const rules = [], cuts = [], adds = [];
  const cutSet = new Set();
  const cut = (name, why, kind) => { if (cutSet.has(norm(name)) || cmdSet.has(norm(name))) return false; cutSet.add(norm(name)); cuts.push({ name, why, kind, info: infoOf(name), own: owned.get(norm(name)) || 0 }); return true; };

  // Game Changers
  const gcs = a.gameChangers;
  const gcOk = gcs.length <= R.gc;
  rules.push({ k: 'gc', label: R.gc === 0 ? 'No Game Changers' : R.gc === Infinity ? 'Game Changers: any number' : `Up to ${R.gc} Game Changers`, ok: gcOk, have: `${gcs.length}` });
  if (!gcOk) {
    // Keep the ones most played with this commander; cut the rest.
    const order = [...gcs].sort((x, y) => playRate(y) - playRate(x));
    for (const n of order.slice(R.gc === Infinity ? order.length : R.gc)) cut(n, 'Game Changer', 'gc');
  }
  // Mass land denial
  rules.push({ k: 'mld', label: R.mld ? 'Mass land denial allowed' : 'No mass land denial', ok: R.mld || !a.mld.length, have: a.mld.length ? `${a.mld.length}` : '0' });
  if (!R.mld) for (const n of a.mld) cut(n, 'Mass land denial', 'mld');
  // Extra turns
  const extraOk = a.extra.length <= R.extra;
  rules.push({ k: 'extra', label: R.extra === 0 ? 'No extra turns' : R.extra === 1 ? 'No chained extra turns' : 'Extra turns allowed', ok: extraOk, have: `${a.extra.length}` });
  if (!extraOk) {
    const order = [...a.extra].sort((x, y) => playRate(y) - playRate(x));
    for (const n of order.slice(R.extra)) cut(n, R.extra ? 'More than one extra-turn card' : 'Extra turn', 'extra');
  }
  // Two-card combos
  const bad = R.combos === 'none' ? a.combos.filter(x => x.twoCard || x.maybeTwoCard) : R.combos === 'late' ? a.combos.filter(x => x.twoCard) : [];
  rules.push({ k: 'combo', label: R.combos === 'none' ? 'No two-card combos' : R.combos === 'late' ? 'No early two-card combos' : 'Combos allowed', ok: !bad.length, have: `${bad.length}`, soft: R.combos === 'late' });
  if (bad.length) {
    // Cut as few pieces as possible: a card in several combos breaks them all; never the commander.
    const open = bad.filter(x => !x.cards.some(n => cutSet.has(norm(n))));
    const count = new Map();
    for (const x of open) for (const n of x.cards) if (!cmdSet.has(norm(n))) count.set(norm(n), (count.get(norm(n)) || 0) + 1);
    for (const x of open) {
      if (x.cards.some(n => cutSet.has(norm(n)))) continue;
      const pieces = x.cards.filter(n => !cmdSet.has(norm(n)) && inDeck.has(norm(n)));
      if (!pieces.length) continue;
      pieces.sort((p, q) => (count.get(norm(q)) || 0) - (count.get(norm(p)) || 0) || playRate(p) - playRate(q));
      cut(pieces[0], `Breaks ${x.cards.join(' + ')}${x.produces[0] ? ` (${x.produces[0].toLowerCase()})` : ''}`, 'combo');
    }
  }
  // Softer expectations: lower brackets shouldn't lean on tutors and fast mana.
  if (target <= 2) {
    const tutors = d.cards.filter(x => (infoOf(x.name)?.roles || []).includes('tutor') && x.board !== 'maybe').map(x => x.name).filter(n => !cutSet.has(norm(n)));
    const fast = d.cards.filter(x => (infoOf(x.name)?.roles || []).includes('fast') && x.board !== 'maybe' && !/^sol ring$/i.test(x.name) && !/arcane signet|fellwar stone|everflowing chalice/i.test(x.name)).map(x => x.name).filter(n => !cutSet.has(norm(n)));
    const lim = target === 1 ? 1 : 3;
    rules.push({ k: 'tutor', label: `Tutors kept sparse (${lim} or fewer)`, ok: tutors.length <= lim, have: `${tutors.length}`, soft: true });
    if (tutors.length > lim) for (const n of tutors.sort((x, y) => playRate(x) - playRate(y)).slice(0, tutors.length - lim)) cut(n, 'Tutors should be sparse here', 'soft');
    if (target === 1 && fast.length) { rules.push({ k: 'fast', label: 'No fast mana', ok: false, have: `${fast.length}`, soft: true }); for (const n of fast) cut(n, 'Fast mana', 'soft'); }
  }

  // Going up: what this bracket lets the deck play that it isn't yet.
  const pool = c ? c.adds.filter(x => !cutSet.has(x.n)) : [];
  const flags = x => {
    const o = x.card?.oracle || '';
    return { gc: !!x.info?.gc, extra: EXTRA_RX.test(o), mld: MLD_RX.test(o) };
  };
  const allowedCard = x => { const f = flags(x); return (!f.gc || R.gc > 0) && (!f.extra || R.extra > 0) && (!f.mld || R.mld); };
  const gcRoom = Math.max(0, (R.gc === Infinity ? 6 : R.gc) - Math.max(0, gcs.length - cuts.filter(x => x.kind === 'gc').length));
  if (target > a.bracket) {
    // Game Changers people run with this commander (and ones you own first).
    const gcPicks = pool.filter(x => flags(x).gc && (!ident.size || (x.card?.colors || []).every(cc => ident.has(cc))))
      .sort((x, y) => (y.own ? 1 : 0) - (x.own ? 1 : 0) || y.pct - x.pct).slice(0, gcRoom);
    for (const x of gcPicks) adds.push({ name: x.name, why: `Game Changer · in ${Math.round(x.pct * 100)}% of decks`, kind: 'gc', x });
    // Combos one card away.
    if (R.combos !== 'none') {
      const used = new Set(adds.map(y => norm(y.name)));
      const combos = data.near.filter(k => (R.combos === 'any' || !k.twoCard) && !used.has(norm(k.missing[0])))
        .filter(k => { const m = norm(k.missing[0]); const card = cd?.cards.get(m); return !card || !ident.size || (card.colors || []).every(cc => ident.has(cc)); })
        .slice(0, target >= 4 ? 4 : 2);
      for (const k of combos) {
        used.add(norm(k.missing[0]));
        const card = cd?.cards.get(norm(k.missing[0]));
        adds.push({ name: k.missing[0], why: `Completes ${k.cards.filter(n => n !== k.missing[0]).join(' + ')} + it${k.produces[0] ? ` (${k.produces[0].toLowerCase()})` : ''}`, kind: 'combo', x: card ? { name: card.name, card, info: mtgInfo(card), own: owned.get(norm(card.name)) || 0, image: card.image } : { name: k.missing[0], own: owned.get(norm(k.missing[0])) || 0 } });
      }
    }
    // Speed for 4 and 5: fast mana and tutors.
    if (target >= 4) {
      const used = new Set(adds.map(y => norm(y.name)));
      const speed = pool.filter(x => !used.has(x.n) && (x.info?.roles || []).some(r => r === 'fast' || r === 'tutor')).sort((x, y) => y.pct - x.pct).slice(0, target === 5 ? 6 : 3);
      for (const x of speed) adds.push({ name: x.name, why: (x.info.roles.includes('fast') ? 'Fast mana' : 'Tutor') + ` · in ${Math.round(x.pct * 100)}% of decks`, kind: 'speed', x });
    }
  }

  // Pair each cut with a replacement that fits the target (same card type, similar cost, owned first).
  const taken = new Set(adds.map(x => norm(x.name)));
  const swaps = cuts.map(ct => {
    const grp = typeGroup(ct.info?.t), cmc = ct.info?.cmc ?? 0;
    let best = null, bs = -1;
    for (const x of pool.slice(0, 160)) {
      if (taken.has(x.n) || inDeck.has(x.n) || x.group === 'Land' || !allowedCard(x)) continue;
      if (ct.kind === 'combo' && (x.info?.roles || []).includes('tutor') && target <= 2) continue;
      const s = x.score + (x.group === grp ? 0.4 : 0) + (Math.abs(x.cmc - cmc) <= 1 ? 0.15 : 0) + (x.own ? 0.25 : 0);
      if (s > bs) { bs = s; best = x; }
    }
    if (best) taken.add(best.n);
    return { out: ct, in: best ? { name: best.name, why: `in ${Math.round(best.pct * 100)}% of ${cd.commander.split(',')[0]} decks`, x: best } : null };
  });
  // Adds need room when the deck is full: swap out its least-played cards.
  const full = a.total >= 100;
  const room = full ? (c?.cuts || []).filter(x => !cutSet.has(x.n) && !taken.has(x.n)) : [];
  const addSwaps = adds.map((ad, i) => ({ out: full ? (room[i] ? { name: room[i].name, why: room[i].why, info: infoOf(room[i].name), kind: 'room' } : null) : null, in: { name: ad.name, why: ad.why, x: ad.x }, kind: ad.kind }));

  const changes = [...swaps.map(s => ({ ...s, kind: s.out.kind })), ...addSwaps].filter(s => s.out || s.in);
  const hard = rules.filter(r => !r.ok && !r.soft).length;
  return { a, target, current: a.bracket, rules, changes, hard, coachName: cd?.commander || null, pending: !data.sb };
}

// Apply a set of changes to a deck (returns the new deck).
export function applyChanges(d, changes) {
  let cards = d.cards.map(x => ({ ...x }));
  const priced = { ...(d.priced || {}) };
  for (const ch of changes) {
    if (ch.out) {
      const i = cards.findIndex(x => (x.board || 'main') === 'main' && norm(x.name) === norm(ch.out.name));
      if (i >= 0) { if (cards[i].qty > 1) cards[i].qty--; else cards.splice(i, 1); }
    }
    if (ch.in && !cards.some(x => (x.board || 'main') === 'main' && norm(x.name) === norm(ch.in.name))) {
      cards.push({ qty: 1, name: ch.in.name, board: 'main' });
      const card = ch.in.x?.card;
      if (ch.in.x?.info) priced[norm(ch.in.name)] = ch.in.x.info;
      else if (card) priced[norm(ch.in.name)] = mtgInfo(card);
    }
  }
  return { ...d, cards, priced };
}

/* ---------- the planner sheet ---------- */

// openBracketPlan({ deck: () => deckObject, save: next => void, saveMeta?: next => void (no undo entry) })
export function openBracketPlan({ deck, save, saveMeta = save }) {
  const d0 = deck();
  if (d0.game !== 'mtg') return toast('Brackets are for Commander decks.');
  let target = d0.targetBracket || null, data = null, err = null, picked = null;
  const m = modal('<div id="bp"></div>');
  m.el.classList.add('bp-sheet');
  const el = m.el.querySelector('#bp');

  const thumb = (name, info, x) => {
    const img = x?.image || x?.card?.image || info?.image || (info?.key ? cachedCard(info.key)?.image : null);
    return img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="bp-ph">${esc(name)}</span>`;
  };
  const draw = () => {
    const d = deck();
    if (!data) {
      el.innerHTML = `<h3>Bracket planner <button class="btn sm" data-close>Done</button></h3>${err ? `<p class="muted">${esc(err)}</p>` : '<div class="co-load"><div class="spin"></div>Checking Game Changers and combos…</div>'}`;
      return;
    }
    const now = analyzeMtg(d, data.sb).bracket;
    if (!target) target = Math.min(4, Math.max(1, now));
    const plan = planFor(d, data, target);
    if (!picked || picked.t !== target || picked.n !== plan.changes.length) picked = { t: target, n: plan.changes.length, on: new Set(plan.changes.map((_, i) => i).filter(i => plan.changes[i].kind !== 'soft' && plan.changes[i].kind !== 'speed')) };
    const at = plan.hard === 0 && now <= target;
    const goingUp = target > now;
    el.innerHTML = `<h3>Bracket planner <button class="btn sm" data-close>Done</button></h3>
      <p class="small muted" style="margin:-6px 0 12px">Your deck is <b>Bracket ${now} · ${BRACKETS[now]}</b>${plan.pending ? ' (still checking combos)' : ''}. Pick where you want it to play.</p>
      <div class="bp-pick" role="radiogroup" aria-label="Target bracket">${[1, 2, 3, 4, 5].map(b => `<button type="button" role="radio" aria-checked="${b === target}" data-b="${b}" class="${b === target ? 'on' : ''}${b === now ? ' now' : ''}"><b>${b}</b><span>${BRACKETS[b]}</span>${b === now ? '<i>now</i>' : ''}</button>`).join('')}</div>
      <p class="bp-blurb">${esc(BLURB[target])}</p>
      <div class="bp-rules">${plan.rules.map(r => `<div class="bp-rule ${r.ok ? 'ok' : r.soft ? 'soft' : 'bad'}"><span class="hc-dot" aria-hidden="true"></span><span class="grow">${esc(r.label)}</span><b class="mono">${esc(r.have)}</b></div>`).join('')}</div>
      ${at && !goingUp ? `<div class="bp-done">✓ This deck fits Bracket ${target}${plan.rules.some(r => !r.ok) ? ', with a couple of soft suggestions below' : ''}.</div>` : ''}
      ${plan.changes.length ? `<h4 class="co-h">${goingUp ? `Ideas to push it to ${target}` : `${plan.changes.length} change${plan.changes.length === 1 ? '' : 's'} to reach ${target}`}</h4>
        <div class="bp-list">${plan.changes.map((ch, i) => `<label class="bp-ch${picked.on.has(i) ? ' on' : ''}">
          <input type="checkbox" data-i="${i}" ${picked.on.has(i) ? 'checked' : ''}>
          <span class="bp-cards">${ch.out ? `<span class="bp-card out">${thumb(ch.out.name, ch.out.info)}</span>` : ''}${ch.out && ch.in ? '<span class="co-arrow" aria-hidden="true">→</span>' : ''}${ch.in ? `<span class="bp-card">${thumb(ch.in.name, ch.in.x?.info, ch.in.x)}${ch.in.x?.own ? '<span class="bd-own">Owned</span>' : ''}</span>` : ''}</span>
          <span class="bp-why">${ch.out ? `<span><b>Out:</b> ${esc(ch.out.name)} <em>${esc(ch.out.why)}</em></span>` : ''}${ch.in ? `<span><b>In:</b> ${esc(ch.in.name)} <em>${esc(ch.in.why)}${ch.in.x?.price != null ? ` · ${money(ch.in.x.price)}` : ''}</em></span>` : ch.out ? '<span class="muted small">No matching suggestion: pick a replacement in the deck builder.</span>' : ''}</span>
        </label>`).join('')}</div>
        <button class="btn primary block" id="bp-apply" ${picked.on.size ? '' : 'disabled'} style="margin-top:12px">Review ${picked.on.size} change${picked.on.size === 1 ? '' : 's'}</button>
        <p class="small muted" style="margin:8px 2px 0">${goingUp ? 'Suggestions come from what players run with your commander (EDHREC) and combos you’re one card from (Commander Spellbook).' : 'Cuts keep the cards most played with your commander; replacements fit the bracket and favor cards you own.'} Everything can be undone.</p>`
      : goingUp ? `<p class="muted">${plan.coachName ? 'No upgrade ideas found right now.' : 'Set a commander to get upgrade ideas.'}</p>` : ''}`;
  };
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-b]');
    if (b) { target = +b.dataset.b; picked = null; const d = deck(); saveMeta({ ...d, targetBracket: target }); return draw(); }
    if (e.target.closest('#bp-apply')) {
      const d = deck();
      const plan = planFor(d, data, target);
      const chosen = plan.changes.filter((_, i) => picked.on.has(i));
      const next = { ...applyChanges(d, chosen), targetBracket: target };
      showDeckDiff(diffDecks(d.cards, next.cards), {
        title: `Bracket ${target} · ${BRACKETS[target]}`, note: 'These changes go into the deck. You can undo them.', applyLabel: 'Make these changes',
        onApply: () => { save(next); toast(`Deck updated for Bracket ${target}`); data = null; draw(); load(); },
      });
    }
  });
  el.addEventListener('change', e => {
    const i = e.target.dataset.i; if (i == null) return;
    e.target.checked ? picked.on.add(+i) : picked.on.delete(+i);
    e.target.closest('.bp-ch').classList.toggle('on', e.target.checked);
    const btn = el.querySelector('#bp-apply');
    btn.disabled = !picked.on.size;
    btn.textContent = `Review ${picked.on.size} change${picked.on.size === 1 ? '' : 's'}`;
  });
  const load = () => loadPlanData(deck()).then(x => { data = x; err = null; if (m.el.isConnected) draw(); }).catch(e2 => { err = e2.message || 'Couldn’t check this deck right now.'; draw(); });
  draw();
  load();
  return m;
}
