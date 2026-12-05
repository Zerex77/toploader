// Share a deck as a link. The list rides inside the link itself (compressed), so nothing is uploaded.
import { deckText, parseDecklist } from './decklist.js';
import { toast } from './ui.js';
import { WEB_URL } from './config.js';

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }

export async function encodeDeck(d) {
  const json = new TextEncoder().encode(JSON.stringify({ n: d.name, g: d.game, f: d.format || '', t: deckText(d) }));
  if (typeof CompressionStream !== 'undefined') return 'z' + b64(await pipe(json, new CompressionStream('deflate-raw')));
  return 'p' + b64(json);
}

export async function decodeDeck(code) {
  const bytes = unb64(code.slice(1));
  const raw = code[0] === 'z' ? await pipe(bytes, new DecompressionStream('deflate-raw')) : bytes;
  const o = JSON.parse(new TextDecoder().decode(raw));
  const cards = parseDecklist(o.t || '', o.g === 'pokemon' ? 'pokemon' : 'mtg');
  if (!cards.length) throw new Error('empty');
  return { name: String(o.n || 'Shared deck').slice(0, 120), game: o.g === 'pokemon' ? 'pokemon' : 'mtg', format: o.f || (o.g === 'pokemon' ? 'standard' : 'commander'), commander: cards.find(c => c.board === 'commander')?.name || '', cards, source: { type: 'shared' } };
}

export async function shareDeck(d) {
  const url = `${WEB_URL}#/shared/${await encodeDeck(d)}`;
  try {
    if (navigator.share) { await navigator.share({ title: d.name, text: `${d.name} on Toploader`, url }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Deck link copied. Anyone with it can view and save the deck.'); }
  catch { prompt('Copy this link:', url); }
}
