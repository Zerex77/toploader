// Deck analysis: stats, legality checks, Commander bracket + power estimate, Pokémon meta tier.
import { isBasic } from './decklist.js';
import { CONFIG } from './config.js';

const norm = s => s.toLowerCase().split(' // ')[0].replace(/[’']/g, "'").trim();
const main = d => d.cards.filter(c => c.board !== 'side' && c.board !== 'maybe');
export const deckHash = d => main(d).map(c => `${c.qty}${c.board[0]}${norm(c.name)}`).sort().join('|');

/* ---------- Commander Spellbook (via our feeds server) ---------- */

export async function fetchBracketData(d) {
  if (!CONFIG.WORKER_URL) return null;
  const cards = main(d);
  const body = {
    commanders: cards.filter(c => c.board === 'commander').map(c => c.name),
    main: cards.filter(c => c.board !== 'commander').map(c => ({ card: c.name, quantity: c.qty })),
  };
  const res = await fetch(CONFIG.WORKER_URL + '/bracket', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` },
  });
  if (!res.ok) throw new Error('Bracket check ' + res.status);
  return res.json();
}

// Combos the deck is one card away from (for planning a higher bracket).
export async function fetchNearCombos(d) {
  if (!CONFIG.WORKER_URL) return { combos: [] };
  const cards = main(d);
  const res = await fetch(CONFIG.WORKER_URL + '/combos', {
    method: 'POST',
    body: JSON.stringify({ commanders: cards.filter(c => c.board === 'commander').map(c => c.name), main: cards.filter(c => c.board !== 'commander').map(c => ({ card: c.name, quantity: c.qty })) }),
    headers: { 'Content-Type': 'application/json', apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` },
  });
  if (!res.ok) throw new Error('Combo search ' + res.status);
  return res.json();
}

/* ---------- MTG / Commander ---------- */

export const BRACKETS = { 1: 'Exhibition', 2: 'Core', 3: 'Upgraded', 4: 'Optimized', 5: 'cEDH' };
const TYPES = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Battle', 'Land'];

export function analyzeMtg(d, sb) {
  const priced = d.priced || {};
  const lines = main(d).map(c => ({ ...c, info: priced[norm(c.name)] || null }));
  const known = lines.filter(l => l.info?.t != null);
  const cmdr = lines.filter(l => l.board === 'commander');
  const total = lines.reduce((s, l) => s + l.qty, 0);

  // Stats
  const curve = Array(8).fill(0);
  const types = Object.fromEntries(TYPES.map(t => [t, 0]));
  const roles = { ramp: 0, draw: 0, removal: 0, wipe: 0, tutor: 0, fast: 0, counter: 0 };
  const pips = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  let spells = 0, cmcSum = 0;
  for (const l of known) {
    const t = l.info.t;
    const isLand = /\bLand\b/.test(t) && !/^(Instant|Sorcery)/.test(t);
    const kind = TYPES.find(x => t.includes(x)) || 'Other';
    if (isLand) types.Land += l.qty; else if (types[kind] != null) types[kind] += l.qty;
    if (!isLand) { curve[Math.min(7, Math.floor(l.info.cmc || 0))] += l.qty; spells += l.qty; cmcSum += (l.info.cmc || 0) * l.qty; }
    for (const r of l.info.roles || []) roles[r] += l.qty;
    for (const c of l.info.ci || []) if (pips[c] != null && l.board !== 'commander') pips[c] += l.qty;
  }
  const avgCmc = spells ? cmcSum / spells : 0;
  const manaBase = manaBaseOf(lines);

  // Legality (Commander)
  const checks = [];
  const add = (ok, label, detail = '') => checks.push({ ok, label, detail });
  add(total === 100, total === 100 ? '100 cards' : `${total} cards`, total === 100 ? '' : 'Commander decks are exactly 100 cards, commander included.');
  add(cmdr.length >= 1, cmdr.length ? `Commander: ${cmdr.map(c => c.name).join(' + ')}` : 'No commander set', cmdr.length ? '' : 'Tap a card in the deck and choose Make commander.');
  const dupes = lines.filter(l => l.qty > 1 && !isBasic(l.name) && !l.info?.any);
  add(!dupes.length, dupes.length ? `${dupes.length} card${dupes.length > 1 ? 's' : ''} over 1 copy` : 'Singleton', dupes.map(l => `${l.qty}× ${l.name}`).join(', '));
  const ident = new Set(cmdr.flatMap(c => c.info?.ci || []));
  const off = cmdr.length && cmdr.every(c => c.info) ? known.filter(l => l.board !== 'commander' && (l.info.ci || []).some(c => !ident.has(c))) : [];
  add(!off.length, off.length ? `${off.length} off-color card${off.length > 1 ? 's' : ''}` : 'Color identity', off.map(l => l.name).join(', '));
  const banned = new Set([...known.filter(l => l.info.leg === 'banned').map(l => l.name), ...(sb?.cards || []).filter(c => c.banned).map(c => c.name)]);
  add(!banned.size, banned.size ? `${banned.size} banned` : 'No banned cards', [...banned].join(', '));

  // Bracket (WotC Commander Brackets) — Game Changers, mass land denial, extra turns, two-card combos.
  const gcNames = new Set([...known.filter(l => l.info.gc).map(l => l.name), ...(sb?.cards || []).filter(c => c.gameChanger).map(c => c.name)]);
  const gc = gcNames.size;
  const mld = (sb?.cards || []).filter(c => c.massLandDenial).map(c => c.name);
  const extra = (sb?.cards || []).filter(c => c.extraTurn).map(c => c.name);
  const combos = sb?.combos || [];
  const twoCard = combos.filter(c => c.twoCard);
  const anyTwo = combos.filter(c => c.twoCard || c.maybeTwoCard);

  // Power 1–10: our own estimate from what makes Commander decks fast and consistent.
  let p = 3;
  p += Math.min(3, gc * 0.6);
  p += Math.min(1.5, roles.fast * 0.4);
  p += Math.min(1.5, roles.tutor * 0.3);
  p += Math.min(2, twoCard.length * 1.2) + Math.min(1, (combos.length - twoCard.length) * 0.4);
  const interaction = roles.removal + roles.counter + roles.wipe;
  p += interaction >= 15 ? 1 : interaction >= 9 ? 0.5 : interaction < 5 ? -0.5 : 0;
  p += roles.ramp >= 12 ? 0.5 : roles.ramp < 6 ? -0.5 : 0;
  p += roles.draw >= 10 ? 0.5 : roles.draw < 4 ? -0.5 : 0;
  p += avgCmc && avgCmc < 2.6 ? 0.7 : avgCmc > 3.8 ? -0.6 : 0;
  if (mld.length) p += 0.4;
  if (extra.length >= 2) p += 0.4;

  let bracket, why = [];
  if (gc === 0 && !mld.length && extra.length < 2 && !anyTwo.length) { bracket = p <= 3 ? 1 : 2; why.push('No Game Changers, combos or land destruction'); }
  else if (gc <= 3 && !mld.length && extra.length < 2 && !twoCard.length) {
    bracket = 3;
    if (gc) why.push(`${gc} Game Changer${gc > 1 ? 's' : ''} (3 allowed)`);
    if (anyTwo.length) why.push(`${anyTwo.length} combo${anyTwo.length > 1 ? 's' : ''}`);
  } else {
    bracket = 4;
    if (gc > 3) why.push(`${gc} Game Changers (over 3)`);
    if (mld.length) why.push('Mass land denial');
    if (extra.length >= 2) why.push('Chains extra turns');
    if (twoCard.length) why.push(`${twoCard.length} two-card combo${twoCard.length > 1 ? 's' : ''}`);
  }
  // Keep the number consistent with the bracket.
  const range = { 1: [1, 3.5], 2: [2, 5.5], 3: [4.5, 7.5], 4: [6.5, 9.5] }[bracket];
  p = Math.max(range[0], Math.min(range[1], p));
  if (bracket === 4 && gc >= 8 && roles.fast >= 5 && twoCard.length && avgCmc < 2.4) { bracket = 5; p = Math.max(p, 9.5); }
  p = Math.round(p * 2) / 2;

  return {
    game: 'mtg', total, known: known.length, lines: lines.length, curve, types, roles, pips, avgCmc, checks, manaBase,
    legal: checks.every(c => c.ok), bracket, bracketName: BRACKETS[bracket], power: p, why,
    gameChangers: [...gcNames], mld, extra, combos, pending: !sb,
  };
}

/* ---------- Pokémon ---------- */

const ENGINE = /^(professor's research|iono|arven|ultra ball|nest ball|buddy-buddy poffin|rare candy|boss's orders|earthen vessel|lillie's determination|pokégear 3\.0|hilda|night stretcher|super rod|counter catcher|battle vip pass|level ball|quick ball|evolution incense|trekking shoes|dawn|carmine|research record|brilliant blender|crispin|briar|black belt's training|penny|judge|irida|colress's tenacity)$/i;
const basicEnergy = n => /^(basic )?(grass|fire|water|lightning|psychic|fighting|darkness|metal|fairy) energy$/i.test(n);
const ARCH_SKIP = new Set(['ex', 'v', 'vstar', 'vmax', 'gx', 'box', 'toolbox', 'control', 'deck', 'and', 'the', 'lost', 'zone']);
const words = s => s.toLowerCase().replace(/[’']/g, "'").split(/[^a-z0-9'é-]+/).filter(Boolean);

export function analyzePokemon(d, meta) {
  const priced = d.priced || {};
  const lines = main(d).map(c => ({ ...c, info: priced[norm(c.name)] || null }));
  const total = lines.reduce((s, l) => s + l.qty, 0);
  const sum = f => lines.filter(f).reduce((s, l) => s + l.qty, 0);
  const isEnergy = l => l.info?.cat === 'Energy' || /energy$/i.test(l.name);
  const pokes = sum(l => l.info?.cat === 'Pokemon');
  const energy = sum(isEnergy);
  const trainers = sum(l => l.info?.cat === 'Trainer');
  const split = { Supporter: 0, Item: 0, Stadium: 0, Tool: 0 };
  for (const l of lines) if (l.info?.cat === 'Trainer' && split[l.info.tt] != null) split[l.info.tt] += l.qty;
  const basics = sum(l => l.info?.cat === 'Pokemon' && /^basic$/i.test(l.info.stage || ''));
  const engine = sum(l => ENGINE.test(l.name));

  const checks = [];
  const add = (ok, label, detail = '') => checks.push({ ok, label, detail });
  add(total === 60, total === 60 ? '60 cards' : `${total} cards`, total === 60 ? '' : 'Decks are exactly 60 cards.');
  const over = lines.filter(l => l.qty > 4 && !basicEnergy(l.name));
  add(!over.length, over.length ? `${over.length} card${over.length > 1 ? 's' : ''} over 4 copies` : 'Max 4 copies', over.map(l => `${l.qty}× ${l.name}`).join(', '));
  add(basics > 0, basics ? `${basics} Basic Pokémon` : 'No Basic Pokémon', basics ? '' : 'You need at least one Basic Pokémon to start.');
  const aces = sum(l => l.info?.ace);
  add(aces <= 1, aces <= 1 ? 'ACE SPEC ok' : `${aces} ACE SPEC cards`, aces > 1 ? 'Only 1 ACE SPEC per deck.' : '');
  const rad = sum(l => l.info?.radiant);
  add(rad <= 1, rad <= 1 ? 'Radiant ok' : `${rad} Radiant Pokémon`, rad > 1 ? 'Only 1 Radiant Pokémon per deck.' : '');
  const notStd = lines.filter(l => l.info?.std === false && !basicEnergy(l.name));
  add(!notStd.length, notStd.length ? `${notStd.length} not Standard-legal` : 'Standard legal', notStd.map(l => l.name).join(', '));

  // Meta tier: does the deck's main Pokémon match a current Limitless archetype?
  const names = new Set(lines.filter(l => l.info?.cat === 'Pokemon' || !l.info).flatMap(l => words(l.name)));
  let match = null;
  (meta || []).forEach((a, rank) => {
    const key = words(a.name).filter(w => !ARCH_SKIP.has(w));
    if (key.length && key.every(w => names.has(w)) && !match) match = { ...a, rank, share: parseFloat(a.share) || null };
  });
  let tier, power;
  if (match) {
    tier = match.rank < 6 || (match.share ?? 0) >= 8 ? 1 : match.rank < 15 || (match.share ?? 0) >= 3 ? 2 : 3;
    power = { 1: 9, 2: 7.5, 3: 6 }[tier];
  } else {
    tier = null;
    power = Math.max(2, Math.min(6, 2 + engine * 0.2));
  }
  if (!checks.every(c => c.ok)) power = Math.min(power, 5);
  power = Math.round(power * 2) / 2;
  return {
    game: 'pokemon', total, pokes, trainers, energy, split, basics, engine, checks, legal: checks.every(c => c.ok),
    tier, archetype: match, power, pending: meta == null,
  };
}

// Colored mana symbols your spells need vs lands that make each color.
// Basic lands count by name; other lands by the colors Scryfall says they produce.
const BASIC_COLOR = { plains: 'W', island: 'U', swamp: 'B', mountain: 'R', forest: 'G', wastes: 'C' };
export function manaBaseOf(lines) {
  const C = ['W', 'U', 'B', 'R', 'G'];
  const sym = Object.fromEntries(C.map(c => [c, 0]));
  const src = Object.fromEntries(C.map(c => [c, 0]));
  let lands = 0, hasCosts = false;
  for (const l of lines) {
    const t = l.info?.t || '';
    const nm = l.name.toLowerCase().replace(/^snow-covered /, '');
    const isLand = BASIC_COLOR[nm] || (/\bLand\b/.test(t) && !/^(Instant|Sorcery)/.test(t));
    if (isLand) {
      lands += l.qty;
      const made = BASIC_COLOR[nm] ? [BASIC_COLOR[nm]] : (l.info?.pm || []);
      for (const c of new Set(made)) if (src[c] != null) src[c] += l.qty;
      continue;
    }
    const mc = l.info?.mc;
    if (mc) {
      hasCosts = true;
      for (const m of mc.split(' // ')[0].match(/\{[^}]+\}/g) || []) {
        const parts = m.slice(1, -1).toUpperCase().split('/').filter(x => C.includes(x));
        for (const c of parts) sym[c] += l.qty / parts.length;
      }
    }
  }
  const symTotal = C.reduce((t, c) => t + sym[c], 0);
  const rows = C.filter(c => sym[c] > 0 || src[c] > 0).map(c => {
    const share = symTotal ? sym[c] / symTotal : 0;
    // Aim for sources in proportion to symbols, and at least a third of your lands for any color you use.
    const target = sym[c] > 0 ? Math.max(Math.round(lands * share), Math.ceil(lands / 3)) : 0;
    const low = sym[c] > 0 && src[c] < target - 2;
    return { c, symbols: Math.round(sym[c]), sources: src[c], target, low, share };
  });
  return { rows, lands, hasCosts, low: rows.filter(r => r.low).map(r => r.c) };
}
