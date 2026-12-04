// Account sheet: sign in / sign up, sync status, backup & restore.
import { esc, modal, toast, timeAgo } from '../ui.js';
import { supaEnabled, signIn, signUp, signOut, sendReset, deleteAccount } from '../supa.js';
import { sync, push, pull, startSync, exportJSON, importJSON, state, markAllDirty, clearLocal } from '../store.js';
import { confirmBox } from '../ui.js';
import { APP_VERSION } from '../config.js';

export function openAccount() {
  const m = modal('<div id="acct"></div>');
  draw(m);
}

function backupHtml() {
  return `<h3 style="margin-top:22px">Backup</h3>
    <div class="row wrap"><button class="btn sm" id="a-export">Download backup</button>
    <label class="btn sm"><input type="file" accept="application/json" id="a-import" hidden>Restore from backup</label></div>
    <p class="small muted">Prices last refreshed ${state.meta.lastRefresh ? timeAgo(state.meta.lastRefresh) : 'never'}. · Toploader v${APP_VERSION}</p>`;
}

function wireBackup(el) {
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
    el.innerHTML = `<h3>Account <button class="btn sm" data-x>Close</button></h3>
      <div class="notice">Local mode: your collection is saved on this device only. To sign in and sync across phone, tablet and computer, add your Supabase keys to <code>js/config.js</code> (README → Accounts & sync).</div>
      ${backupHtml()}`;
  } else if (!sync.user) {
    el.innerHTML = `<h3>Sign in <button class="btn sm" data-x>Close</button></h3>
      <p class="small muted">Sync across your devices.</p>
      <label class="field"><span>Email</span><input class="input" id="a-email" type="email" autocomplete="email"></label>
      <label class="field"><span>Password</span><input class="input" id="a-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button class="btn primary block" id="a-in">Sign in</button><button class="btn block" id="a-up">Create account</button></div>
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
    el.innerHTML = `<h3>Account <button class="btn sm" data-x>Close</button></h3>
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
