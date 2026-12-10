// Decklist parsing, ownership checks and cost-to-complete pricing.
import { items, decks } from './store.js';
import { mtgCollection } from './api/mtg.js';
import { searchPokemon } from './api/pokemon.js';

const SECTION = /^(commander|commanders|companion|deck|main|mainboard|sideboard|maybeboard|tokens?|pok[eé]mon|trainers?|energy|considering)\s*(\(\d+\))?:?\s*(\d+)?$/i;

// Accepts MTG (Moxfield/Archidekt/MTGO/Arena) and Pokémon Live (PTCGL) text exports.
export function parseDecklist(text, game = 'mtg') {
  const cards = [];
  let board = 'main';
  for (let raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) {
      if (/commander/i.test(line)) board = 'commander';
      continue;
    }
    const sec = line.match(SECTION);
    if (sec) {
      const s = sec[1].toLowerCase();
      board = s.startsWith('commander') ? 'commander' : /maybe|consider/.test(s) ? 'maybe' : /side|token/.test(s) ? 'side' : 'main';
      continue;
    }
    line = line.replace(/\s+\*[A-Z]+\*$/, '').replace(/\s+\[[^\]]*\]$/, '').replace(/\s+#\S+$/g, '');
    let m;
    if (game === 'pokemon' && (m = line.match(/^(\d+)\s+(.+?)\s+([A-Z][A-Z0-9]{1,4}(?:-[A-Z]{2})?)\s+([A-Z]{0,3}\d{1,3}[a-z]?)$/))) {
      cards.push({ qty: +m[1], name: m[2].trim(), set: m[3], number: m[4], board });
    } else if ((m = line.match(/^(\d+)\s*x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([\w-]+))?)?$/))) {
      cards.push({ qty: +m[1], name: m[2].trim(), set: m[3]?.toUpperCase(), number: m[4], board });
    } else if (/^[A-Za-z]/.test(line)) {
      cards.push({ qty: 1, name: line, board });
    }
  }
  // Merge duplicates in the same board.
  const merged = new Map();
  for (const c of cards) {
    const k = c.board + '|' + c.name.toLowerCase();
    if (merged.has(k)) merged.get(k).qty += c.qty; else merged.set(k, { ...c });
  }
  return [...merged.values()];
}

export const norm = s => s.toLowerCase().split(' // ')[0].replace(/[’']/g, "'").trim();
const BASICS = /^(snow-covered )?(plains|island|swamp|mountain|forest|wastes)$|^basic .* energy$|^(grass|fire|water|lightning|psychic|fighting|darkness|metal|fairy) energy$/i;
export const isBasic = name => BASICS.test(name.trim());

// How many of each card name the user owns (per game).
export function ownedIndex(game) {
  const idx = new Map();
  for (const i of items()) {
    if (i.game !== game) continue;
    const k = norm(i.name);
    idx.set(k, (idx.get(k) || 0) + (i.qty || 1));
  }
  return idx;
}

// Which of your decks use each card: name -> [{ id, name, qty }]. Basics and the maybeboard don't count.
export function deckUsage(game) {
  const use = new Map();
  for (const d of decks()) {
    if (d.game !== game) continue;
    for (const c of d.cards) {
      if (c.board === 'maybe' || c.board === 'side' || isBasic(c.name)) continue;
      const k = norm(c.name), list = use.get(k) || [];
      const ex = list.find(x => x.id === d.id);
      if (ex) ex.qty += c.qty; else list.push({ id: d.id, name: d.name || 'Deck', qty: c.qty });
      use.set(k, list);
    }
  }
  return use;
}

export function coverage(deck) {
  const own = ownedIndex(deck.game);
  const use = deckUsage(deck.game);
  const lines = deck.cards.filter(c => c.board !== 'side' && c.board !== 'maybe').map(c => {
    const have = isBasic(c.name) ? c.qty : Math.min(c.qty, own.get(norm(c.name)) || 0);
    // Basic lands are never priced: show their art anyway.
    const base = deck.priced?.[norm(c.name)] || (deck.game === 'mtg' && isBasic(c.name) ? { name: c.name, t: 'Basic Land', price: null, image: `https://api.scryfall.com/cards/named?format=image&version=small&exact=${encodeURIComponent(c.name)}` } : null);
    // A chosen printing (MTG) shows its own art and price.
    let info = c.print ? { ...(base || { name: c.name }), image: c.print.image || base?.image, key: c.print.key || base?.key } : base;
    // No details yet (prices still loading, or a card Scryfall couldn't price): still show its art.
    if (deck.game === 'mtg' && !info?.image) info = { ...(info || { name: c.name }), image: `https://api.scryfall.com/cards/named?format=image&version=normal&exact=${encodeURIComponent(c.name.split(' // ')[0])}` };
    const unit = c.print?.price ?? base?.price ?? null;
    // Copies your other decks also use. "short" = you own it, but not enough copies for every deck that runs it.
    const others = isBasic(c.name) ? [] : (use.get(norm(c.name)) || []).filter(x => x.id !== deck.id);
    const owned = own.get(norm(c.name)) || 0;
    const needAll = c.qty + others.reduce((t, x) => t + x.qty, 0);
    const short = have > 0 && others.length > 0 && owned < needAll;
    return { ...c, have, missing: c.qty - have, unit, info, others, owned, short };
  });
  const total = lines.reduce((s, l) => s + l.qty, 0);
  const have = lines.reduce((s, l) => s + l.have, 0);
  const missingCost = lines.reduce((s, l) => s + (l.missing > 0 && l.unit != null ? l.unit * l.missing : 0), 0);
  const fullCost = lines.reduce((s, l) => s + (l.unit != null ? l.unit * l.qty : 0), 0);
  const unpriced = lines.filter(l => l.missing > 0 && l.unit == null && !isBasic(l.name)).length;
  const shared = lines.filter(l => l.short).length;
  return { lines, total, have, pct: total ? have / total : 0, missingCost, fullCost, unpriced, shared };
}

// What it takes to build this deck from your whole collection (like untapped.gg's cost to craft):
//   ready  — copies you own that no other deck is using
//   pull   — copies you own that are sitting in another deck (move them over)
//   buy    — copies you don't have, at the cheapest printing's price
// useOthers=false treats cards in other decks as unavailable.
export function buildPlan(deck, { useOthers = true } = {}) {
  const cv = coverage(deck);
  const out = { ready: [], pull: [], buy: [], readyN: 0, pullN: 0, buyN: 0, buyCost: 0, unpriced: 0, total: cv.total };
  for (const l of cv.lines) {
    if (l.board === 'maybe' || l.board === 'side') continue;
    if (isBasic(l.name)) { out.ready.push({ ...l, n: l.qty }); out.readyN += l.qty; continue; }
    const usedElsewhere = l.others.reduce((t, x) => t + x.qty, 0);
    const owned = l.owned || 0;
    const ready = Math.min(l.qty, Math.max(0, owned - usedElsewhere));
    const pull = useOthers ? Math.min(l.qty - ready, owned - ready) : 0;
    const buy = l.qty - ready - pull;
    if (ready) { out.ready.push({ ...l, n: ready }); out.readyN += ready; }
    if (pull > 0) {
      // Take from the decks that use it, biggest first.
      let left = pull; const from = [];
      for (const x of [...l.others].sort((a, b) => b.qty - a.qty)) { if (!left) break; const k = Math.min(left, x.qty); from.push({ ...x, n: k }); left -= k; }
      out.pull.push({ ...l, n: pull, from }); out.pullN += pull;
    }
    if (buy > 0) {
      const price = l.info?.price ?? l.unit ?? null;
      out.buy.push({ ...l, n: buy, price, missing: buy }); out.buyN += buy;
      if (price != null) out.buyCost += price * buy; else out.unpriced++;
    }
  }
  return out;
}

// Price every unique card name. Returns {normName: {price, image, key, name}}.
export async function priceDeck(deck, onProgress) {
  const names = [...new Map(deck.cards.filter(c => !isBasic(c.name)).map(c => [norm(c.name), c])).values()];
  const out = {};
  if (deck.game === 'mtg') {
    const ids = names.map(c => (c.set && c.number ? { set: c.set.toLowerCase(), collector_number: c.number } : { name: c.name.split(' // ')[0] }));
    const { found } = await mtgCollection(ids);
    for (const card of found) out[norm(card.name)] = mtgInfo(card);
    // Retry by name for any set/number lookups that missed.
    const missed = names.filter(c => !out[norm(c.name)]);
    if (missed.length) {
      const { found: again } = await mtgCollection(missed.map(c => ({ name: c.name.split(' // ')[0] })));
      for (const card of again) out[norm(card.name)] = mtgInfo(card);
    }
  } else {
    let n = 0;
    for (const c of names) {
      const res = await searchPokemon(c.name, { number: c.number }).catch(() => []);
      const pool = res.length ? res : await searchPokemon(c.name).catch(() => []);
      // Cheapest printing with a price.
      let best = null;
      const same = pool.filter(card => norm(card.name) === norm(c.name));
      for (const card of same) {
        for (const v of card.variants) if (v.market != null && (!best || v.market < best.price)) best = { name: card.name, price: v.market, image: card.image, imageLarge: card.imageLarge || null, key: card.key, buy: card.buy?.[0]?.url };
      }
      const ref = same[0];
      if (!best && ref) best = { name: ref.name, price: null, image: ref.image, key: ref.key };
      if (best && ref) Object.assign(best, {
        cat: ref.category || null, pt: ref.types?.[0] || null, stage: ref.stage || null, tt: ref.trainerType || null, et: ref.energyType || null,
        // Legal in Standard if any printing with this name is.
        std: same.some(x => x.legal?.standard) ? true : same.some(x => x.legal) ? false : null,
        ace: same.some(x => /ace spec/i.test(x.rarity || '')), radiant: /^radiant /i.test(ref.name),
      });
      if (best) out[norm(c.name)] = best;
      onProgress?.(++n, names.length);
    }
  }
  return out;
}

// What a deck analysis needs to know about an MTG card.
export function mtgInfo(card) {
  const price = Math.min(...card.variants.map(v => v.market).filter(v => v != null));
  return {
    name: card.name, price: isFinite(price) ? price : null, image: card.image, key: card.key, buy: card.buy?.[0]?.url,
    t: card.type || '', cmc: card.cmcValue ?? card.cmc ?? 0, ci: card.colors || [], gc: !!card.gameChanger, leg: card.cmdLegality || null,
    mc: card.manaCost || '', pm: card.produced || [], roles: roles(card), oid: card.oracleId || null, tk: card.tokens || [], any: /a deck can have any number of cards named/i.test(card.oracle || ''),
  };
}

const FAST_MANA = new Set(['sol ring', 'mana crypt', 'mana vault', 'chrome mox', 'mox diamond', 'mox opal', 'mox amber', 'jeweled lotus', 'lotus petal', 'grim monolith', 'ancient tomb', 'dark ritual', 'cabal ritual', 'simian spirit guide', 'elvish spirit guide', 'lion\'s eye diamond', 'mana drain', 'everflowing chalice', 'arcane signet', 'fellwar stone', 'mox of opal', 'gemstone caverns', 'carpet of flowers', 'culling the weak', 'rite of flame', 'pyretic ritual', 'desperate ritual', 'springleaf drum']);

// Rough card roles from rules text.
function roles(card) {
  const o = (card.oracle || '').toLowerCase(), t = (card.type || '').toLowerCase(), r = [];
  const land = /\bland\b/.test(t);
  if (FAST_MANA.has(card.name.toLowerCase().split(' // ')[0])) r.push('fast');
  if (!land && (card.produced?.length || /search your library for (a|an|up to \w+) (basic )?(land|forest|plains|island|swamp|mountain)/.test(o) || /add \{[wubrgc]\}/.test(o))) r.push('ramp');
  if (/draw (a|two|three|four|x|that many|\w+) cards?|draws? cards? equal/.test(o)) r.push('draw');
  if (/(destroy|exile) target|deals? (\d+|x) damage to (any target|target creature|target planeswalker)|return target (creature|nonland permanent|permanent)[^.]*to (its|their) owner'?s hand|counter target/.test(o)) r.push('removal');
  if (/(destroy|exile) all (creatures|nonland permanents|other creatures|artifacts|enchantments)|each creature gets -|all creatures get -|deals? \w+ damage to each creature/.test(o)) r.push('wipe');
  if (/search your library for (a|an|up to (one|two)) (card|creature|instant|sorcery|artifact|enchantment|planeswalker|legendary)/.test(o) && !/basic land/.test(o)) r.push('tutor');
  if (/counter target/.test(o)) r.push('counter');
  return r;
}

export function tcgplayerMassEntry(lines, game) {
  const list = lines.map(l => `${l.missing ?? l.qty} ${l.name.split(' // ')[0]}`).join('||');
  return `https://www.tcgplayer.com/massentry?productline=${game === 'pokemon' ? 'Pokemon' : 'Magic'}&c=${encodeURIComponent(list)}`;
}

export function toText(lines) {
  return lines.map(l => `${l.missing ?? l.qty} ${l.name}`).join('\n');
}

// The whole deck as plain text with sections (for sharing and exports).
export function deckText(d) {
  const part = (title, list) => list.length ? `${title}\n${list.map(c => `${c.qty} ${c.name}`).join('\n')}\n` : '';
  const by = b => d.cards.filter(c => c.board === b);
  return [part('Commander', by('commander')), part('Deck', d.cards.filter(c => !['commander', 'maybe', 'side'].includes(c.board))), part('Maybeboard', by('maybe'))].filter(Boolean).join('\n');
}
