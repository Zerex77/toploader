// Links from account emails (confirm sign-up, reset password).
// Supabase sends people back with the session in the URL hash (#access_token=...&type=signup).
// That hash would confuse the router, so it's captured here before the app starts.
// On an iPhone the link opens in Safari, so we offer to hand it over to the installed app
// (toploader:// link), and the app signs in from it.
import { getClient } from './supa.js';
import { NATIVE } from './config.js';
import { modal, toast, esc } from './ui.js';

const parse = hash => {
  const raw = String(hash || '').replace(/^#/, '');
  if (!/(^|&)(access_token|error_code|error)=/.test(raw)) return null;
  return { raw, ...Object.fromEntries(new URLSearchParams(raw)) };
};

// Grab it now, before anything else reads location.hash.
let pending = parse(location.hash);
if (pending) history.replaceState(null, '', location.pathname + location.search + '#/home');

const isIOSWeb = () => !NATIVE && /iPhone|iPad|iPod/.test(navigator.userAgent);

async function use(link) {
  if (!link) return;
  if (link.error || link.error_code) {
    const expired = /expired/i.test(link.error_code || link.error_description || '');
    toast(expired ? 'That email link has expired. Request a new one from the account screen.' : 'That email link didn\'t work. Try requesting a new one.');
    return;
  }
  const sb = await getClient();
  if (!sb) return;
  const { error } = await sb.auth.setSession({ access_token: link.access_token, refresh_token: link.refresh_token });
  if (error) { toast('That email link didn\'t work. Try signing in instead.'); return; }
  if (link.type === 'recovery') return newPassword(sb);
  if (isIOSWeb()) return offerApp(link);
  toast(link.type === 'signup' ? 'Email confirmed. You\'re signed in.' : 'You\'re signed in.');
}

// Safari on iPhone: the person probably signed up in the app.
function offerApp(link) {
  const m = modal(`<div class="al-card">
    <div class="al-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    <h3 style="justify-content:center">Email confirmed</h3>
    <p class="muted">Your account is ready. Head back to the Toploader app to start syncing.</p>
    <a class="btn primary" id="al-open" href="toploader://auth#${esc(link.raw)}">Open the Toploader app</a>
    <button class="btn" data-close>Keep using the web version</button>
  </div>`);
  m.el.classList.add('al-sheet');
}

// Reset-password link: let them pick the new password right away.
function newPassword(sb) {
  const m = modal(`<h3>Set a new password <button class="btn sm" data-close>Later</button></h3>
    <form id="al-pw" class="al-form">
      <input type="password" id="al-p1" autocomplete="new-password" placeholder="New password (8+ characters)" minlength="8" required>
      <input type="password" id="al-p2" autocomplete="new-password" placeholder="Type it again" minlength="8" required>
      <button class="btn primary">Save password</button>
    </form>`);
  m.el.querySelector('#al-pw').onsubmit = async e => {
    e.preventDefault();
    const a = m.el.querySelector('#al-p1').value, b = m.el.querySelector('#al-p2').value;
    if (a.length < 8) return toast('Use at least 8 characters.');
    if (a !== b) return toast('Those passwords don\'t match.');
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) return toast(error.message || 'Couldn\'t save that password. Try again.');
    m.close();
    toast('Password updated. You\'re signed in.');
  };
}

export function handleAuthLinks() {
  const link = pending; pending = null;
  use(link);
  // In the iOS app: links opened from Safari arrive as toploader://auth#...
  const App = window.Capacitor?.Plugins?.App;
  if (NATIVE && App?.addListener) {
    App.addListener('appUrlOpen', ({ url }) => {
      // toploader://open#access_token=... (account emails) or toploader://open#/friends/add/zach (invites, shared decks)
      const i = String(url || '').indexOf('#');
      if (i < 0) return;
      const hash = url.slice(i);
      if (hash.startsWith('#/')) { location.hash = hash; return; }
      use(parse(hash));
    });
  }
}
