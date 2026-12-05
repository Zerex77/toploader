// Friends: your public handle, friend requests, and read-only views of friends' collections.
// Everything goes through server functions that only return what each person chose to share
// (never what you paid, your notes or binder names).
import { getClient, getUser, supaEnabled } from './supa.js';
import { state, save, emit } from './store.js';
import { NATIVE, WEB_URL } from './config.js';
import { esc } from './ui.js';

async function rpc(fn, args = {}) {
  const sb = await getClient();
  if (!sb) throw new Error("Accounts aren't available right now.");
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message || 'Something went wrong. Try again.');
  return data;
}

export const socialReady = async () => supaEnabled() && !!(await getUser());
export const myProfile = () => state.settings.profile || null;

export async function loadMe() {
  const p = await rpc('toploader_me');
  state.settings.profile = p || null; save();
  return p;
}

export async function saveProfile({ handle, name, share, showcase } = {}) {
  const cur = myProfile() || {};
  const p = await rpc('toploader_save_profile', {
    p_handle: handle ?? cur.handle, p_name: name ?? cur.name ?? '',
    p_share: share ?? null, p_showcase: showcase ?? null,
  });
  state.settings.profile = p; save(); emit();
  return p;
}

export const addFriend = handle => rpc('toploader_add_friend', { p_handle: handle });
export const respondFriend = (handle, accept) => rpc('toploader_respond_friend', { p_handle: handle, p_accept: accept });
export const friendView = handle => rpc('toploader_friend_view', { p_handle: handle });
export const friendFeed = (n = 30) => rpc('toploader_friend_feed', { p_limit: n });

export async function friendsList() {
  const list = (await rpc('toploader_friends_list')) || [];
  state.settings.friendReqs = list.filter(f => f.status === 'incoming').length;
  save(); updateBadge();
  return list;
}

// Showcase: up to 8 cards you pin to the top of your profile.
export const inShowcase = key => (myProfile()?.showcase || []).includes(key);
export async function toggleShowcase(key) {
  const cur = myProfile()?.showcase || [];
  const next = cur.includes(key) ? cur.filter(k => k !== key) : [key, ...cur];
  if (next.length > 8) throw new Error('Your showcase holds 8 cards. Unpin one first.');
  await saveProfile({ showcase: next });
  return next.includes(key);
}

const base = () => (NATIVE ? WEB_URL : location.origin + location.pathname);
export const inviteLink = handle => `${base()}#/friends/add/${encodeURIComponent(handle)}`;

// Red dot on the Friends button when someone is waiting on you.
export function updateBadge() {
  document.querySelector('#friends-btn')?.classList.toggle('has-dot', (state.settings.friendReqs || 0) > 0);
}

// Quietly check for new requests (on launch and when the app comes back to the front).
export async function checkRequests() {
  try {
    if (!(await socialReady())) return updateBadge();
    if (!myProfile()) await loadMe();
    if (myProfile()) await friendsList();
  } catch { /* offline: try later */ }
  updateBadge();
}

export const initials = f => ((f.name || f.handle || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase();
// A steady color per person, from the Jaguars-ish palette.
const HUES = ['#006778', '#D7A22A', '#9F792C', '#0B8A9C', '#C8102E', '#4B7F52', '#6C4BA6'];
export const avatarColor = h => HUES[[...String(h || '')].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % HUES.length];
export const avatar = (f, cls = '') => `<span class="av ${cls}" style="--av:${avatarColor(f.handle)}" aria-hidden="true">${esc(initials(f))}</span>`;
