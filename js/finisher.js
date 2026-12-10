// Deck finisher: for a Commander deck short of 100, work out what it's missing (lands, ramp, card
// draw, removal, board wipes, then the best cards for the commander) and fill each gap with
// suggestions: cards you own first, then the ones most played with your commander. Respects the
// deck's target bracket and a budget. Pick and choose, review, and it all goes in at once.
import { esc, money, toast, modal } from './ui.js';
import { norm, isBasic, ownedIndex, mtgInfo } from './decklist.js';
import { analyzeMtg, BRACKETS } from './power.js';
import { loadCoach, coach, canCoach, typeGroup } from './coach.js';
import { commanders, ownedCards, deckColors, colorWeights, splitLands, setBasic, basicImage } from './deckops.js';
import { diffDecks, showDeckDiff } from './views/deckdiff.js';
import { state, save as saveState } from './store.js';
import { RULES, EXTRA_RX, MLD_RX } from './bracketplan.js';

const ROLES = [
  ['ramp', 'Ramp', 10, 'Mana rocks, dorks and land search so you cast your big spells on time'],
  ['draw', 'Card draw', 10, 'So your hand doesn’t run dry'],
  ['removal', 'Removal', 8, 'Answers to the threats across the table'],
  ['wipe', 'Board wipes', 2, 'A reset button when you fall behind'],
];
const BASIC = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' };
const BUDGETS = [['all', 'Any price'], ['own', 'Only cards I own'], ['1', 'Under $1'], ['5', 'Under $5']];

const main = d => d.cards.filter(c => c.board !== 'maybe' && c.board !== 'side');
const total = d => main(d).reduce((t, c) => t + c.qty, 0);
const landTarget = () => state.settings.landTarget || 37;

// Every card that could go in: EDHREC picks for the commander plus your own cards in its colors.
function candidates(d, cd) {
  const owned = ownedIndex('mtg');
  const ident = new Set(commanders(d).flatMap(c => d.priced?.[norm(c.name)]?.ci || []));
  const fits = ci => !ident.size || (ci || []).every(x => ident.has(x));
  const inDeck = new Set(main(d).map(c => norm(c.name)));
  const rec = new Map((cd?.recs || []).map(r => [norm(r.name), r]));
  const out = new Map();
  const put = (card, from) => {
    if (!card?.variants || !card.name) return;
    const n = norm(card.name);
    if (inDeck.has(n) || isBasic(card.name) || out.has(n)) return;
    if (!fits(card.colors)) return;
    if (card.cmdLegality && card.cmdLegality !== 'legal') return;
    const info = mtgInfo(card);
    const r = rec.get(n);
    out.set(n, { n, name: card.name, card, info, roles: info.roles, group: typeGroup(card.type), cmc: info.cmc,
      own: owned.get(n) || 0, pct: r?.pct ?? (cd?.avg?.has(n) ? 0.3 : 0), syn: r?.syn || 0, price: info.price, image: card.image, from,
      gc: info.gc, extra: EXTRA_RX.test(card.oracle || ''), mld: MLD_RX.test(card.oracle || '') });
  };
  if (cd) for (const c of cd.cards.values()) put(c, 'edhrec');
  for (const e of ownedCards('mtg')) put(e.card, 'owned');
  return [...out.values()];
}

// The plan: how many of each kind of card to add, and which.
export function finishPlan(d, cd, { budget = 'all', target = d.targetBracket || null } = {}) {
  const a = analyzeMtg(d, d.sb || null);
  const need = 100 - total(d);
  const R = target ? RULES[target] : null;
  let gcLeft = R ? Math.max(0, R.gc - a.gameChangers.length) : Infinity;
  const ok = x => {
    if (budget === 'own' && !x.own) return false;
    if ((budget === '1' || budget === '5') && !x.own && (x.price == null || x.price >= +budget)) return false;
    if (R && x.mld && !R.mld) return false;
    if (R && x.extra && R.extra === 0) return false;
    return true;
  };
  const score = x => (x.own ? 0.35 : 0) + x.pct + Math.max(0, x.syn) * 0.6;
  const pool = candidates(d, cd).filter(ok).sort((x, y) => score(y) - score(x));
  const used = new Set();
  const take = (list, n) => {
    const got = [];
    for (const x of list) {
      if (got.length >= n) break;
      if (used.has(x.n)) continue;
      if (x.gc) { if (gcLeft <= 0) continue; gcLeft--; }
      used.add(x.n); got.push(x);
    }
    return got;
  };
  const sections = [];
  let left = Math.max(0, need);

  // Lands first: a deck that can't cast its spells isn't finished.
  const lands = a.types.Land;
  const landNeed = Math.min(left, Math.max(0, landTarget() - lands));
  if (landNeed > 0) {
    const nonbasic = pool.filter(x => x.group === 'Land' && x.pct >= 0.2);
    const picks = take(nonbasic, Math.min(Math.floor(landNeed / 3), nonbasic.length));
    const basics = landNeed - picks.length;
    const colors = deckColors(d).filter(c => c !== 'C');
    const split = splitLands(basics, colorWeights(d, colors.length ? colors : ['C']));
    sections.push({ key: 'lands', label: 'Lands', have: lands, goal: `${landTarget()}`, need: landNeed, tip: `Gets you to ${landTarget()} lands`,
      picks, alts: nonbasic.filter(x => !used.has(x.n)).slice(0, 12), basics: Object.entries(split).filter(([, q]) => q > 0).map(([k, q]) => ({ name: BASIC[k], qty: q })) });
    left -= landNeed;
  }
  // Then the jobs every Commander deck needs done.
  for (const [k, label, goal, tip] of ROLES) {
    if (left <= 0) break;
    const have = a.roles[k] || 0;
    const n = Math.min(left, Math.max(0, goal - have));
    if (!n) continue;
    const list = pool.filter(x => x.roles.includes(k) && x.group !== 'Land');
    const picks = take(list, n);
    // Couldn't find enough? Those slots go to the best picks below, and we say so.
    sections.push({ key: k, label, have, goal: `${goal}+`, need: picks.length, wanted: n, tip, picks, alts: list.filter(x => !used.has(x.n)).slice(0, 12) });
    left -= picks.length;
  }
  // Whatever's left: the best cards for this commander.
  if (left > 0) {
    const list = pool.filter(x => x.group !== 'Land');
    const picks = take(list, left);
    sections.push({ key: 'best', label: cd ? `Best for ${cd.commander.split(',')[0]}` : 'Your best fits', need: left, tip: cd ? 'Most played and highest synergy with your commander' : 'Cards you own in your colors', picks, alts: list.filter(x => !used.has(x.n)).slice(0, 18) });
    left -= picks.length;
  }
  return { a, need, sections, short: Math.max(0, left), target, pool };
}

// The sheet.
export function openFinisher({ deck, save }) {
  let d = deck();
  if (d.game !== 'mtg') return toast('The finisher is for Commander decks for now.');
  if (total(d) >= 100) return toast('This deck already has 100 cards. The bracket planner can help tune it.');
  let cd = null, loading = canCoach(d), budget = state.settings.finBudget || 'all', plan = null, chosen = null, open = null;
  const m = modal('<div id="fin"></div>');
  m.el.classList.add('fin-sheet');
  const el = m.el.querySelector('#fin');

  const rebuild = () => {
    d = deck();
    plan = finishPlan(d, cd, { budget });
    chosen = new Map(plan.sections.map(s => [s.key, new Set(s.picks.map(x => x.n))]));
  };
  const count = () => {
    let n = 0, cost = 0;
    for (const s of plan.sections) {
      if (s.basics) n += s.basics.reduce((t, b) => t + b.qty, 0);
      for (const nn of chosen.get(s.key)) { const x = plan.pool.find(p => p.n === nn); n++; if (x && !x.own && x.price != null) cost += x.price; }
    }
    return { n, cost };
  };
  const tile = (x, on) => `<button type="button" class="fin-card${on ? ' on' : ''}${x.own ? '' : ' unowned'}" data-x="${esc(x.n)}" aria-pressed="${on}" aria-label="${esc(x.name)}${x.own ? ', you own it' : ''}">
      ${x.image ? `<img src="${esc(x.image)}" alt="" loading="lazy">` : `<span class="bd-ph">${esc(x.name)}</span>`}
      ${x.own ? '<span class="bd-own">Owned</span>' : x.price != null ? `<span class="bd-price">${money(x.price)}</span>` : ''}
      ${x.pct ? `<span class="co-pct">${Math.round(x.pct * 100)}%</span>` : ''}<span class="fin-check" aria-hidden="true">✓</span></button>`;
  const draw = () => {
    if (loading) { el.innerHTML = `<h3>Finish this deck <button class="btn sm" data-close>Close</button></h3><div class="co-load"><div class="spin"></div>Looking at what ${esc(commanders(d)[0]?.name || 'your deck')} decks play…</div>`; return; }
    const n0 = total(d);
    const { n, cost } = count();
    el.innerHTML = `<h3>Finish this deck <button class="btn sm" data-close>Close</button></h3>
      <div class="fin-head">
        <div class="co-ring" style="--p:${Math.round((n0 / 100) * 100)}%"><b>${n0}</b></div>
        <div><div class="co-t">${100 - n0} card${100 - n0 === 1 ? '' : 's'} to go</div>
          <div class="co-s">${plan.target ? `Keeping it in Bracket ${plan.target} · ${BRACKETS[plan.target]}. ` : ''}Your cards first, then what ${cd ? esc(cd.commander.split(',')[0]) + ' decks' : 'players'} run most.</div></div>
      </div>
      <div class="pills pr-chips fin-budget" role="radiogroup" aria-label="Budget">${BUDGETS.map(([k, l]) => `<button type="button" role="radio" aria-checked="${budget === k}" data-bud="${k}" class="${budget === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${!cd && canCoach(d) ? '<p class="small muted">Couldn’t reach EDHREC right now, so suggestions are from your collection.</p>' : ''}
      ${!canCoach(d) ? '<p class="small muted">Set a commander for suggestions from other players’ decks. For now these come from your collection.</p>' : ''}
      ${plan.sections.map(s => {
        const sel = chosen.get(s.key);
        const shown = [...s.picks, ...s.alts.filter(x => !s.picks.includes(x))];
        const more = open === s.key;
        return `<section class="fin-sec">
          <div class="fin-sh"><div><h4>${esc(s.label)} <small>${s.have != null ? `${s.have} now · goal ${s.goal}` : ''}</small></h4><p>${esc(s.tip)}</p></div>
            ${s.need ? `<span class="fin-need">+${s.need}</span>` : ""}</div>
          ${s.basics?.length ? `<div class="fin-basics">${s.basics.map(b => `<span class="fin-basic"><img src="${esc(basicImage(b.name))}" alt=""><b>${b.qty}×</b> ${esc(b.name)}</span>`).join('')}</div>` : ''}
          ${shown.length ? `<div class="fin-row${more ? ' open' : ''}">${(more ? shown : shown.slice(0, Math.max(s.picks.length, 4) + 2)).map(x => tile(x, sel.has(x.n))).join('')}</div>
            ${shown.length > Math.max(s.picks.length, 4) + 2 ? `<button class="btn sm ghost fin-more" data-more="${s.key}">${more ? 'Fewer' : `More options (${shown.length})`}</button>` : ''}`
            : s.key !== 'lands' ? `<p class="small muted">No ${esc(s.label.toLowerCase())} found${budget !== 'all' ? ' in this budget' : ''}.</p>` : ''}
          ${s.wanted > s.need ? `<p class="small muted">Found ${s.need || 'none'} of the ${s.wanted} it could use${budget !== 'all' ? ' in this budget' : ''}; the rest of the space goes to the best picks below.</p>` : ''}
        </section>`;
      }).join('')}
      ${plan.short ? `<p class="small muted">${plan.short} slot${plan.short === 1 ? '' : 's'} still open: ${budget === 'own' ? 'not enough of your cards fit. Try another budget.' : 'not enough suggestions.'}</p>` : ''}
      <div class="fin-foot"><button class="btn primary block" id="fin-go" ${n ? '' : 'disabled'}>Add ${n} card${n === 1 ? '' : 's'}${cost ? ` · ${money(cost)} to buy` : ''}</button></div>`;
  };
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-bud]');
    if (b) { budget = b.dataset.bud; state.settings.finBudget = budget; saveState(); rebuild(); return draw(); }
    const mo = e.target.closest('[data-more]');
    if (mo) { open = open === mo.dataset.more ? null : mo.dataset.more; return draw(); }
    const t = e.target.closest('[data-x]');
    if (t) {
      const sec = t.closest('.fin-sec');
      const idx = [...el.querySelectorAll('.fin-sec')].indexOf(sec);
      const s = plan.sections[idx], sel = chosen.get(s.key);
      const nn = t.dataset.x;
      // A card can only be picked in one section.
      if (sel.has(nn)) sel.delete(nn);
      else { for (const other of chosen.values()) other.delete(nn); sel.add(nn); }
      const y = el.closest('.modal')?.scrollTop;
      draw();
      if (y != null) el.closest('.modal').scrollTop = y;
      return;
    }
    if (e.target.closest('#fin-go')) {
      const cur = deck();
      let next = { ...cur, cards: cur.cards.map(c => ({ ...c })), priced: { ...(cur.priced || {}) } };
      for (const s of plan.sections) {
        for (const nn of chosen.get(s.key)) {
          const x = plan.pool.find(p => p.n === nn); if (!x) continue;
          next.cards.push({ qty: 1, name: x.name, board: 'main' });
          next.priced[x.n] = x.info;
        }
        for (const bs of s.basics || []) {
          const have = main(next).filter(c => c.name === bs.name).reduce((t, c) => t + c.qty, 0);
          next = setBasic(next, bs.name, have + bs.qty);
        }
      }
      showDeckDiff(diffDecks(cur.cards, next.cards), {
        title: 'Finish the deck', note: `${total(next)} of 100 cards after this. You can undo it.`, applyLabel: 'Add these cards',
        onApply: () => { save(next); m.close(); toast(total(next) >= 100 ? `${next.name || 'Deck'} is complete!` : `Added. ${100 - total(next)} to go.`); },
      });
    }
  });
  rebuild();
  draw();
  if (loading) loadCoach(d).then(x => { cd = x; }).catch(() => {}).finally(() => { loading = false; if (m.el.isConnected) { rebuild(); draw(); } });
  return m;
}
