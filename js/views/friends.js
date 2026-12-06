// Friends hub: your profile card + invite link, privacy, requests, friends, and what they've pulled lately.
import { esc, pageHeader, toast, timeAgo } from '../ui.js';
import { supaEnabled } from '../supa.js';
import { activeGame, GET_APP_URL } from '../config.js';
import {
  socialReady, loadMe, myProfile, saveProfile, friendsList, addFriend, respondFriend,
  friendFeed, inviteLink, avatar, updateBadge,
} from '../social.js';

let root, pendingAdd = '';

export async function render(el, param = '') {
  root = el;
  pendingAdd = param.startsWith('add/') ? param.slice(4).toLowerCase() : '';
  root.innerHTML = pageHeader('Friends', { back: '#/home' }) + '<div id="fr-body"><div class="skeleton" style="height:140px"></div></div>';
  await draw();
}

export const refresh = () => {};

async function draw() {
  const body = root.querySelector('#fr-body');
  if (!supaEnabled() || !(await socialReady())) {
    body.innerHTML = `<div class="fr-hero">
      <div class="fr-art" aria-hidden="true">${avatar({ handle: 'a', name: 'P' })}${avatar({ handle: 'zz', name: 'M' })}${avatar({ handle: 'q', name: 'C' })}</div>
      <h2>Show off your collection</h2>
      <p class="muted">Sign in to add friends, see each other's binders, decks and latest pulls, and spot trades.</p>
      <button class="btn primary" id="fr-signin">Sign in or create an account</button></div>`;
    body.querySelector('#fr-signin').onclick = async () => (await import('./account.js')).openAccount();
    return;
  }
  let me;
  try { me = await loadMe(); } catch (e) { body.innerHTML = `<div class="empty err"><b>Couldn't load friends</b><span>${esc(e.message)}</span><button class="btn sm" id="fr-retry">Try again</button></div>`; body.querySelector('#fr-retry').onclick = draw; return; }
  if (!me) return setup(body);
  if (pendingAdd && pendingAdd !== me.handle) {
    const h = pendingAdd; pendingAdd = '';
    history.replaceState(null, '', '#/friends');
    try {
      const r = await addFriend(h);
      toast(r === 'friends' ? `You and @${h} are now friends` : `Friend request sent to @${h}`);
    } catch (e) { toast(e.message); }
  }
  let list = [];
  try { list = await friendsList(); } catch (e) { toast(e.message); }
  const friends = list.filter(f => f.status === 'friend');
  const incoming = list.filter(f => f.status === 'incoming');
  const sent = list.filter(f => f.status === 'sent');
  const sh = me.share || {};
  body.innerHTML = `
    <section class="fr-me">
      ${avatar(me, 'lg')}
      <div class="grow"><div class="t">${esc(me.name || me.handle)}</div><div class="mono small muted">@${esc(me.handle)}</div></div>
      <a class="btn sm" href="#/friend/${encodeURIComponent(me.handle)}">My page</a>
    </section>
    <div class="row" style="gap:8px;margin-top:10px">
      <button class="btn primary grow" id="fr-invite">Invite a friend</button>
      <button class="btn" id="fr-edit">Edit</button>
    </div>

    <form class="fr-add" id="fr-add" autocomplete="off">
      <span class="at">@</span><input id="fr-h" placeholder="Add by handle" autocapitalize="off" spellcheck="false" maxlength="20" aria-label="Friend's handle">
      <button class="btn sm primary">Add</button>
    </form>

    ${incoming.length ? `<h2>Requests <small>${incoming.length}</small></h2><div class="list">${incoming.map(f => `<div class="li fr-row">${avatar(f)}
      <div class="grow"><div class="t">${esc(f.name || f.handle)}</div><div class="s">@${esc(f.handle)} wants to be friends</div></div>
      <button class="btn sm primary" data-accept="${esc(f.handle)}">Accept</button><button class="btn sm" data-decline="${esc(f.handle)}" aria-label="Decline">✕</button></div>`).join('')}</div>` : ''}

    <h2>Friends ${friends.length ? `<small>${friends.length}</small>` : ''}</h2>
    ${friends.length ? `<div class="list">${friends.map(f => `<a class="li fr-row" href="#/friend/${encodeURIComponent(f.handle)}">
      ${f.cover ? `<img class="thumb" src="${esc(f.cover)}" alt="">` : avatar(f)}
      <div class="grow"><div class="t">${esc(f.name || f.handle)}</div><div class="s">@${esc(f.handle)}${f.cards != null ? ` · ${Number(f.cards).toLocaleString()} cards` : ''}</div></div>
      <span class="chev">›</span></a>`).join('')}</div>`
    : '<div class="empty"><b>No friends yet</b>Send your invite link, or add someone by their handle.</div>'}

    ${sent.length ? `<h2 class="muted-h">Waiting on</h2><div class="list">${sent.map(f => `<div class="li fr-row">${avatar(f)}
      <div class="grow"><div class="t">${esc(f.name || f.handle)}</div><div class="s">@${esc(f.handle)} · sent ${esc(timeAgo(f.since))}</div></div>
      <button class="btn sm" data-decline="${esc(f.handle)}">Cancel</button></div>`).join('')}</div>` : ''}

    <div id="fr-feed"></div>

    <h2>What friends can see</h2>
    <div class="fr-privacy">
      ${[['collection', 'Your collection', 'Cards, sets and latest pulls'], ['decks', 'Your decks', 'Decklists they can view and copy'], ['wants', 'Your wishlist', 'So they can spot trades'], ['values', 'Card values', 'Off by default. What you paid is never shared.']]
        .map(([k, t, s]) => `<label class="switch-row"><span><b>${t}</b><small>${s}</small></span>
          <input type="checkbox" role="switch" data-share="${k}" ${(k === 'values' ? sh[k] === true : sh[k] !== false) ? 'checked' : ''}><i></i></label>`).join('')}
    </div>
    <p class="small muted">Only people you've accepted as friends can see your page.</p>`;

  body.querySelector('#fr-invite').onclick = () => invite(me);
  body.querySelector('#fr-edit').onclick = () => setup(body, me);
  body.querySelector('#fr-add').onsubmit = async e => {
    e.preventDefault();
    const inp = body.querySelector('#fr-h');
    const h = inp.value.trim().replace(/^@/, '').toLowerCase();
    if (!h) return inp.focus();
    try {
      const r = await addFriend(h);
      toast(r === 'friends' ? `You and @${h} are now friends` : `Friend request sent to @${h}`);
      draw();
    } catch (err) { toast(err.message); }
  };
  body.onclick = async e => {
    const a = e.target.closest('[data-accept]'), d = e.target.closest('[data-decline]');
    if (a) { a.disabled = true; try { await respondFriend(a.dataset.accept, true); toast(`You and @${a.dataset.accept} are now friends`); } catch (err) { toast(err.message); } draw(); }
    if (d) { d.disabled = true; await respondFriend(d.dataset.decline, false).catch(err => toast(err.message)); draw(); }
  };
  body.querySelectorAll('[data-share]').forEach(inp => inp.onchange = async () => {
    const share = { ...(myProfile()?.share || {}), [inp.dataset.share]: inp.checked };
    try { await saveProfile({ share }); toast('Saved'); } catch (err) { inp.checked = !inp.checked; toast(err.message); }
  });
  updateBadge();
  if (friends.length) drawFeed();
}

async function drawFeed() {
  const box = root.querySelector('#fr-feed');
  try {
    const feed = (await friendFeed(60)).filter(i => i.game === activeGame()).slice(0, 24);
    if (!box?.isConnected || !feed.length) return;
    box.innerHTML = `<h2>Latest pulls from friends</h2><div class="fr-feed">${feed.map(feedTile).join('')}</div>`;
  } catch { /* the feed is optional */ }
}

export const feedTile = i => `<a class="fpull" href="#/friend/${encodeURIComponent(i.handle)}" title="${esc(i.name)}">
  <span class="im">${i.image ? `<img loading="lazy" src="${esc(i.image)}" alt="${esc(i.name)}">` : `<span class="ph">${esc(i.name)}</span>`}</span>
  <span class="who">${avatar({ handle: i.handle, name: i.who }, 'xs')}<span>${esc(i.who || i.handle)}</span></span>
  <span class="when">${i.addedAt ? esc(timeAgo(i.addedAt)) : ''}</span></a>`;

// Pick (or change) your handle and display name.
function setup(body, me = null) {
  body.innerHTML = `<section class="fr-setup">
    <h2>${me ? 'Edit your profile' : 'Pick your handle'}</h2>
    <p class="muted small">${me ? '' : 'Friends find you by this. You can change it later.'}</p>
    <label class="fld"><span>Handle</span><div class="fr-add"><span class="at">@</span><input id="su-h" value="${esc(me?.handle || '')}" placeholder="cardshark" maxlength="20" autocapitalize="off" spellcheck="false" required></div>
      <small class="muted">3–20 letters, numbers or _</small></label>
    <label class="fld"><span>Display name</span><input id="su-n" value="${esc(me?.name || '')}" placeholder="Your name" maxlength="40"></label>
    <div class="row" style="gap:8px">${me ? '<button class="btn" id="su-cancel">Cancel</button>' : ''}<button class="btn primary grow" id="su-go">${me ? 'Save' : 'Continue'}</button></div>
  </section>`;
  const h = body.querySelector('#su-h');
  h.oninput = () => { h.value = h.value.toLowerCase().replace(/[^a-z0-9_]/g, ''); };
  body.querySelector('#su-cancel')?.addEventListener('click', draw);
  body.querySelector('#su-go').onclick = async e => {
    const btn = e.currentTarget;
    if (!/^[a-z0-9_]{3,20}$/.test(h.value)) { toast('Handles are 3–20 letters, numbers or _'); return h.focus(); }
    btn.disabled = true;
    try { await saveProfile({ handle: h.value, name: body.querySelector('#su-n').value.trim() }); draw(); }
    catch (err) { toast(err.message); btn.disabled = false; }
  };
  if (!me) setTimeout(() => h.focus(), 50);
}

async function invite(me) {
  const url = inviteLink(me.handle);
  const text = `Add me on Toploader so we can see each other's collections: @${me.handle}\n\nNo app yet? Get it on iPhone first: ${GET_APP_URL}\nThen tap my invite link:`;
  try { if (navigator.share) { await navigator.share({ title: 'Toploader', text, url }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Invite link copied'); } catch { prompt('Copy your invite link:', url); }
}

