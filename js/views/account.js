// Account sheet: sign in / sign up, sync status, backup & restore.
import { esc, modal, toast, timeAgo, applyTheme } from '../ui.js';
import { supaEnabled, signIn, signUp, signOut, sendReset, deleteAccount } from '../supa.js';
import { sync, push, pull, startSync, exportJSON, importJSON, state, save, markAllDirty, clearLocal } from '../store.js';
import { confirmBox } from '../ui.js';
import { APP_VERSION, WEB_URL } from '../config.js';

import { splashOn, setSplash } from '../splash.js';

export function openAccount() {
  const m = modal('<div id="acct"></div>');
  draw(m);
}

function appearanceHtml() {
  const t = state.settings.theme || 'system';
  return `<h3 style="margin-top:22px">Appearance</h3>
    <div class="seg" id="a-theme" role="group" aria-label="Theme">${[['system', 'System'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) => `<button data-t="${v}" class="${t === v ? 'on' : ''}" aria-pressed="${t === v}">${l}</button>`).join('')}</div>
    <label class="switch-row" style="margin-top:10px"><span><b>Show prices on cards</b><small>Values on tiles, lists and your home screen. Card pages always show prices.</small></span><input type="checkbox" id="a-prices" ${state.settings.prices === true ? 'checked' : ''}><i aria-hidden="true"></i></label>
    <label class="switch-row" style="margin-top:10px"><span><b>Title screen</b><small>The greeting when Toploader opens</small></span><input type="checkbox" id="a-splash" ${splashOn() ? 'checked' : ''}><i aria-hidden="true"></i></label>`;
}

function wireAppearance(el) {
  el.querySelector('#a-splash')?.addEventListener('change', e => setSplash(e.target.checked));
  el.querySelector('#a-prices')?.addEventListener('change', e => { state.settings.prices = e.target.checked; save(); document.body.classList.toggle('quiet-prices', !e.target.checked); });
  el.querySelector('#a-theme')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.settings.theme = b.dataset.t; save();
    applyTheme(b.dataset.t);
    el.querySelectorAll('#a-theme button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
  });
}

function backupHtml() {
  return `${appearanceHtml()}
    <h3 style="margin-top:22px">Backup</h3>
    <div class="row wrap"><button class="btn sm" id="a-export">Download backup</button>
    <label class="btn sm"><input type="file" accept="application/json" id="a-import" hidden>Restore from backup</label></div>
    <p class="small muted">Prices last refreshed ${state.meta.lastRefresh ? timeAgo(state.meta.lastRefresh) : 'never'}. · Toploader v${APP_VERSION} · <a href="${WEB_URL}privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="${WEB_URL}support.html" target="_blank" rel="noopener">Help</a></p>`;
}

function wireBackup(el) {
  wireAppearance(el);
  el.querySelector('#a-export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportJSON()], { type: 'application/json' }));
    a.download = `toploader-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  el.querySelector('#a-import').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const n = importJSON(await f.text()); toast(`Restored ${n} records`); } catch (err) { toast(err.message); }
  };
}

function draw(m) {
  const el = m.el.querySelector('#acct');
  if (!supaEnabled()) {
    el.innerHTML = `<h3>Settings <button class="btn sm" data-x>Close</button></h3>
      <div class="notice">Local mode: your collection is saved on this device only. To sign in and sync across phone, tablet and computer, add your Supabase keys to <code>js/config.js</code> (README → Accounts & sync).</div>
      ${backupHtml()}`;
  } else if (!sync.user) {
    el.innerHTML = `<h3>Settings <button class="btn sm" data-x>Close</button></h3>
      <h3 style="margin-top:4px;font-size:16px">Account</h3>
      <p class="small muted">Sign in to keep your collection in sync on your phone, tablet and computer.</p>
      <label class="field"><span>Email</span><input class="input" id="a-email" type="email" autocomplete="email"></label>
      <label class="field"><span>Password</span><input class="input" id="a-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button class="btn primary block" id="a-in">Sign in</button><button class="btn block" id="a-up">Create account</button></div>
      <p class="small muted" style="margin:8px 0 0">Creating an account means your collection is stored with our database provider. See the <a href="${WEB_URL}privacy.html" target="_blank" rel="noopener">privacy policy</a>.</p>
      <p class="small"><a href="#" id="a-reset">Forgot password?</a></p>
      ${backupHtml()}`;
    const email = () => el.querySelector('#a-email').value.trim();
    const pass = () => el.querySelector('#a-pass').value;
    el.querySelector('#a-in').onclick = async () => {
      try { const { user } = await signIn(email(), pass()); await startSync(user); toast('Signed in — syncing'); draw(m); }
      catch (e) { toast(e.message); }
    };
    el.querySelector('#a-up').onclick = async () => {
      if (pass().length < 8) return toast('Use a password of at least 8 characters');
      try {
        const { user, session } = await signUp(email(), pass());
        if (session) { await startSync(user); toast('Account created'); draw(m); }
        else toast('Check your email to confirm your account, then sign in.', 5000);
      } catch (e) { toast(e.message); }
    };
    el.querySelector('#a-reset').onclick = async e => {
      e.preventDefault();
      if (!email()) return toast('Enter your email first');
      try { await sendReset(email()); toast('Password reset email sent'); } catch (err) { toast(err.message); }
    };
  } else {
    el.innerHTML = `<h3>Settings <button class="btn sm" data-x>Close</button></h3>
      <p>Signed in as <b>${esc(sync.user.email)}</b></p>
      <p class="small muted">${sync.error ? 'Sync error: ' + esc(sync.error) : 'Synced'}</p>
      <div class="row"><button class="btn" id="a-sync">Sync now</button><span class="spacer"></span><button class="btn danger" id="a-out">Sign out</button></div>
      ${backupHtml()}
      <p class="small" style="margin-top:22px"><a href="#" id="a-del" style="color:var(--down)">Delete account</a></p>`;
    el.querySelector('#a-del').onclick = e => { e.preventDefault(); confirmDelete(m); };
    el.querySelector('#a-sync').onclick = async () => { try { await push(); await pull(); toast('Synced'); draw(m); } catch (e) { toast(e.message); } };
    el.querySelector('#a-out').onclick = async () => { await signOut(); await startSync(null); toast('Signed out'); draw(m); };
  }
  el.querySelector('[data-x]').onclick = m.close;
  wireBackup(el);
}

function confirmDelete(parent) {
  const m = modal(`<h3>Delete account <button class="btn sm" data-close>Cancel</button></h3>
    <p>This permanently deletes <b>${esc(sync.user.email)}</b> and every card, deck, wishlist and set synced to it. It can't be undone.</p>
    <p class="small muted">Download a backup first if you might want your collection later.</p>
    <label class="field"><span>Type DELETE to confirm</span><input class="input" id="d-confirm" autocomplete="off" autocapitalize="characters"></label>
    <button class="btn danger block" id="d-go" disabled>Delete my account</button>`);
  const input = m.el.querySelector('#d-confirm'), go = m.el.querySelector('#d-go');
  input.oninput = () => { go.disabled = input.value.trim().toUpperCase() !== 'DELETE'; };
  go.onclick = async () => {
    go.disabled = true; go.textContent = 'Deleting…';
    try {
      await deleteAccount();
      await startSync(null);
      m.close();
      const wipe = await confirmBox('Account deleted. Also remove the cards saved on this phone?', 'Remove from this phone');
      if (wipe) clearLocal(); else markAllDirty();
      toast(wipe ? 'Account and local data deleted' : 'Account deleted · cards kept on this phone', 3500);
      draw(parent);
    } catch (e) { toast('Could not delete: ' + e.message, 4000); go.disabled = false; go.textContent = 'Delete my account'; }
  };
}
