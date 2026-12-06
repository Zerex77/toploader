// "Add to deck" from a card page: pick one of your decks for this game.
import { esc, modal, toast } from '../ui.js';
import { decks, items } from '../store.js';
import { norm } from '../decklist.js';
import { addToDeck, saveDeckRecord, infoFor, printFromItem, countInDeck } from '../deckops.js';

export function openToDeck(c, { finish } = {}) {
  const list = () => decks().filter(d => d.game === c.game).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  // If you own this printing, the deck uses your copy's art and price.
  const mine = items().filter(i => i.key === c.key);
  const own = mine.find(i => i.finish === finish) || mine[0] || null;
  const asCommander = c.game === 'mtg' && (c.isCommander ?? /Legendary.*Creature/i.test(c.type || ''));
  const m = modal(`<h3>Add ${esc(c.name)} to… <button class="btn sm" data-close>Done</button></h3>
    ${list().length ? '' : `<p class="muted" style="margin-top:0">You don't have any ${c.game === 'mtg' ? 'Magic' : 'Pokémon'} decks yet.</p>`}
    <div class="list" id="td-list"></div>
    <button class="btn block${list().length ? '' : ' primary'}" id="td-new" style="margin-top:12px">${asCommander ? `New deck with ${esc(c.name)} as commander` : 'New deck with this card'}</button>
    ${c.game === 'mtg' && own ? '<p class="small muted" style="margin-top:8px">Uses your copy’s printing.</p>' : ''}`);
  m.el.querySelector('#td-new').onclick = async () => {
    const { startDeck } = await import('./decks.js');
    const print = c.game === 'mtg' && own ? printFromItem(own) : null;
    const info = infoFor(c.game, c);
    m.close();
    if (asCommander) return startDeck({ name: '', game: 'mtg', commander: { name: c.name, info, print } });
    startDeck({ name: '', game: c.game, first: { name: c.name, info, print } });
  };
  const out = m.el.querySelector('#td-list');
  const draw = () => {
    out.innerHTML = list().map(d => {
      const n = countInDeck(d, c.name);
      const maybe = d.cards.some(x => x.board === 'maybe' && norm(x.name) === norm(c.name));
      const total = d.cards.filter(x => x.board !== 'maybe' && x.board !== 'side').reduce((t, x) => t + x.qty, 0);
      return `<div class="li td-row" data-id="${esc(d.id)}">
        <div class="grow"><div class="t">${esc(d.name || 'Deck')}</div><div class="s">${total} cards${n ? ` · <b class="own">${n} in deck</b>` : maybe ? ' · on maybeboard' : ''}</div></div>
        <div class="b-acts">
          <button class="btn sm${maybe ? ' on' : ''}" data-act="maybe" ${maybe || n ? 'disabled' : ''}>Maybe</button>
          <button class="btn sm primary" data-act="add">${n ? `+ (${n})` : '+'}</button>
        </div></div>`;
    }).join('');
  };
  out.addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const d = list().find(x => x.id === btn.closest('.td-row').dataset.id); if (!d) return;
    btn.disabled = true;
    const board = btn.dataset.act === 'maybe' ? 'maybe' : 'main';
    const r = await addToDeck(d, c.name, { board, info: infoFor(d.game, c), print: c.game === 'mtg' && own ? printFromItem(own) : null });
    if (r.error) { btn.disabled = false; return toast(r.error); }
    saveDeckRecord(d.id, r.deck);
    navigator.vibrate?.(10);
    toast(board === 'maybe' ? `Added to ${d.name || 'the deck'}’s maybeboard` : `Added to ${d.name || 'the deck'}`);
    draw();
  });
  draw();
  return m;
}
