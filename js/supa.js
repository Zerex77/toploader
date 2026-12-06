// Supabase client (accounts + cloud sync). Loaded lazily so the app still runs without it.
import { CONFIG, NATIVE, WEB_URL } from './config.js';

let clientPromise = null;

export const supaEnabled = () => Boolean(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY);

export function getClient() {
  if (!supaEnabled()) return Promise.resolve(null);
  if (!clientPromise) {
    clientPromise = import('https://esm.sh/@supabase/supabase-js@2')
      .then(({ createClient }) => createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      }))
      .catch(err => { console.error('Supabase failed to load', err); clientPromise = null; return null; });
  }
  return clientPromise;
}

export async function getUser() {
  const sb = await getClient();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user ?? null;
}

export async function signUp(email, password) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: NATIVE ? WEB_URL : location.origin + location.pathname } });
  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function sendReset(email) {
  const sb = await getClient();
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: NATIVE ? WEB_URL : location.origin + location.pathname });
  if (error) throw error;
}

export async function signOut() {
  const sb = await getClient();
  if (sb) await sb.auth.signOut();
}

export async function onAuthChange(fn) {
  const sb = await getClient();
  if (!sb) return;
  sb.auth.onAuthStateChange((_evt, session) => fn(session?.user ?? null));
}

// Permanently delete the signed-in account and all of its synced data (server function), then sign out.
export async function deleteAccount() {
  const sb = await getClient();
  const { error } = await sb.rpc('toploader_delete_account');
  if (error) throw error;
  await sb.auth.signOut().catch(() => {});
}
