// Community decks: publish your decks with a primer; browse, like and comment on others'.
import { rpc, socialReady, myProfile, loadMe } from './social.js';
import { esc } from './ui.js';

export async function communityReady() {
  if (!(await socialReady())) return false;
  if (!myProfile()) { try { await loadMe(); } catch { return false; } }
  return !!myProfile();
}
export const listCommunity = (game, sort = 'new', q = '', offset = 0) => rpc('toploader_community_decks', { p_game: game, p_sort: sort, p_q: q, p_limit: 30, p_offset: offset });
export const communityWithCard = (game, name) => rpc('toploader_community_decks_with', { p_game: game, p_card: name, p_limit: 12 });
export const getCommunityDeck = id => rpc('toploader_community_deck', { p_id: id });
export const likeDeck = id => rpc('toploader_like_deck', { p_id: id });
export const commentDeck = (id, body) => rpc('toploader_comment_deck', { p_id: id, p_body: body });
export const deleteComment = id => rpc('toploader_delete_comment', { p_id: id });
export const unpublishDeck = sourceId => rpc('toploader_unpublish_deck', { p_source: sourceId });

// What gets published: the list (names, counts, boards, tags, chosen printings) and the primer.
export function publishDeck(sourceId, d) {
  const cmd = d.cards.find(c => c.board === 'commander');
  return rpc('toploader_publish_deck', {
    p_source: sourceId,
    p_deck: { name: d.name, game: d.game, format: d.format || (d.game === 'mtg' ? 'commander' : 'standard'), commander: d.commander || cmd?.name || null,
      image: d.image || null, primer: d.primer || '', cards: d.cards.map(c => ({ name: c.name, qty: c.qty, board: c.board || 'main', tags: c.tags, print: c.print })) },
  });
}

// Keep a published deck up to date as you edit it (quietly, a few seconds after the last change).
const timers = new Map();
export function autoRepublish(sourceId, d) {
  if (!d.publicId) return;
  clearTimeout(timers.get(sourceId));
  timers.set(sourceId, setTimeout(() => { timers.delete(sourceId); publishDeck(sourceId, d).catch(() => {}); }, 4000));
}

// A small, safe subset of Markdown for primers: headings, bold, italics, lists, links and paragraphs.
export function renderPrimer(text) {
  const inline = s => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (m, t, u) => `<a href="${u}" target="_blank" rel="noopener nofollow">${t}</a>`);
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<ul>${list.map(i => `<li>${inline(i)}</li>`).join('')}</ul>`); list = null; } };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (h) { flushPara(); flushList(); out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`); continue; }
    if (li) { flushPara(); (list ||= []).push(li[1]); continue; }
    flushList(); para.push(line);
  }
  flushPara(); flushList();
  return out.join('');
}
