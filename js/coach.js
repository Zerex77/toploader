// Deck coach: what to add, cut and swap, from the decks other players build with the same commander
// (EDHREC's card stats for that commander plus its average deck). Commander decks only.
import { getCommanderRecs, getAverageDeck, workerEnabled } from './api/feeds.js';
import { edhrecSlug, mtgCollection } from './api/mtg.js';
import { norm, isBasic, mtgInfo } from './decklist.js';
import { commanders } from './deckops.js';

const memo = new Map();

export const canCoach = d => d.game === 'mtg' && commanders(d).length > 0 && workerEnabled();

// Card types the way the deck list groups them.
const TYPES = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Battle', 'Land'];
export const typeGroup = t => {
  t = t || '';
  if (/\bLand\b/.test(t) && !/^(Instant|Sorcery)/.test(t)) return 'Land';
  return TYPES.find(x => t.includes(x)) || 'Other';
};

// Loads (once per commander per session) the suggestions, the average deck and card details for both.
export function loadCoach(d) {
  if (!canCoach(d)) return Promise.resolve(null);
  const cmd = commanders(d)[0].name;
  const slug = edhrecSlug(cmd);
  if (memo.has(slug)) return memo.get(slug);
  const p = (async () => {
    const [recs, avg] = await Promise.all([getCommanderRecs(slug).catch(() => []), getAverageDeck(slug).catch(() => null)]);
    if (!recs.length && !avg) throw new Error('No data for this commander yet');
    const avgMap = new Map((avg?.cards || []).filter(c => c.board !== 'commander' && !isBasic(c.name)).map(c => [norm(c.name), c.qty]));
    const avgLands = (avg?.cards || []).filter(c => isBasic(c.name)).reduce((t, c) => t + c.qty, 0);
    const names = [...new Set([...recs.map(r => r.name), ...(avg?.cards || []).map(c => c.name)])].filter(n => !isBasic(n));
    const cards = new Map();
    const { found } = await mtgCollection(names.map(n => ({ name: n.split(' // ')[0] }))).catch(() => ({ found: [] }));
    for (const c of found) cards.set(norm(c.name), c);
    return { slug, commander: cmd, recs, avg: avgMap, avgNames: (avg?.cards || []).filter(c => c.board !== 'commander').map(c => c.name), avgLands, cards };
  })();
  memo.set(slug, p);
  p.catch(() => memo.delete(slug));
  return p;
}

// Suggestions for the deck as it is now. owned: Map(normName -> copies you own).
export function coach(d, data, owned) {
  const rec = new Map(data.recs.map(r => [norm(r.name), r]));
  const main = d.cards.filter(c => c.board === 'main' || c.board == null);
  const cmdSet = new Set(commanders(d).map(c => norm(c.name)));
  const inDeck = new Set([...main.map(c => norm(c.name)), ...cmdSet]);
  const ident = new Set(commanders(d).flatMap(c => d.priced?.[norm(c.name)]?.ci || []));
  const fits = c => !c || !ident.size || (c.colors || []).every(x => ident.has(x));

  // How often a card shows up in this commander's decks (0–1). Cards in the average deck but not in
  // the lists still count as played.
  const playRate = n => rec.get(n)?.pct ?? (data.avg.has(n) ? 0.3 : 0);

  const info = name => {
    const c = data.cards.get(norm(name));
    return c ? mtgInfo(c) : null;
  };

  const addNames = new Set([...data.recs.map(r => r.name), ...data.avgNames]);
  const adds = [];
  for (const name of addNames) {
    const n = norm(name);
    if (inDeck.has(n) || isBasic(name)) continue;
    const card = data.cards.get(n);
    if (!fits(card)) continue;
    const r = rec.get(n);
    const own = owned.get(n) || 0;
    const pct = playRate(n);
    const syn = r?.syn || 0;
    const score = pct + Math.max(0, syn) * 0.7 + (own ? 0.12 : 0) + (data.avg.has(n) ? 0.08 : 0);
    const inf = card ? mtgInfo(card) : null;
    adds.push({ name: card?.name || name, n, pct, syn, cat: r?.cat || 'Average deck', card, info: inf, own, score, inAvg: data.avg.has(n), group: typeGroup(card?.type), cmc: card?.cmc ?? 0, price: inf?.price ?? null, image: card?.image });
  }
  adds.sort((a, b) => b.score - a.score);

  const short = data.commander.split(',')[0];
  // Cuts: spells that the commander's decks rarely play. Lands and the commander stay.
  const cuts = [];
  for (const c of main) {
    const n = norm(c.name);
    if (cmdSet.has(n) || isBasic(c.name)) continue;
    const i = d.priced?.[n];
    const group = typeGroup(i?.t);
    if (group === 'Land') continue;
    const pct = playRate(n);
    if (pct >= 0.12) continue;
    const known = rec.has(n) || data.avg.has(n);
    cuts.push({ name: c.name, n, pct, known, group, cmc: i?.cmc ?? 0, image: c.print?.image || i?.image, own: owned.get(n) || 0, price: i?.price ?? null,
      why: known ? `In ${Math.round(pct * 100)}% of ${short} decks` : `Rarely played in ${short} decks` });
  }
  // Least played first; among those, the expensive-to-cast ones.
  cuts.sort((a, b) => a.pct - b.pct || b.cmc - a.cmc);

  // Swaps: each cut paired with the best add of the same card type and a similar cost, preferring ones you own.
  const used = new Set();
  const swaps = [];
  for (const cut of cuts.slice(0, 15)) {
    let best = null, bestS = -1;
    for (const a of adds.slice(0, 120)) {
      if (used.has(a.n) || a.group === 'Land') continue;
      const s = a.score + (a.group === cut.group ? 0.35 : 0) + (Math.abs(a.cmc - cut.cmc) <= 1 ? 0.15 : 0) + (a.own ? 0.2 : 0);
      if (s > bestS) { bestS = s; best = a; }
    }
    if (!best) break;
    used.add(best.n);
    swaps.push({ out: cut, in: best });
  }

  // How close the deck is to what most players run: share of the average deck's spells you play.
  const avgSpells = [...data.avg.keys()];
  const hit = avgSpells.filter(n => inDeck.has(n)).length;
  const match = avgSpells.length ? hit / avgSpells.length : null;

  return { adds, cuts, swaps, match, matchOf: avgSpells.length, matchHit: hit, info };
}
