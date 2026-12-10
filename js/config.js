// Toploader configuration.
// Fill these in after following README.md. Every value is safe to ship in a public site:
// the Supabase anon key is meant to be public (row-level security protects the data).
export const APP_VERSION = '3.30';

// True inside the iOS app (Capacitor injects window.Capacitor).
// Toploader has two sides, Magic and Pokémon, switched from the top bar. Each side only shows its
// own game; the other game's cards, decks and wishlist stay saved and synced.
export const GAMES = ['mtg', 'pokemon'];
let current = (() => { try { return localStorage.getItem('toploader:mode'); } catch { return null; } })();
if (!GAMES.includes(current)) current = 'mtg';
export const activeGame = () => current;
export const gameOn = g => g === current;
export function setActiveGame(g) {
  if (!GAMES.includes(g)) return;
  current = g;
  try { localStorage.setItem('toploader:mode', g); } catch { /* private mode: lasts for this visit */ }
  if (typeof document !== 'undefined') document.documentElement.dataset.mode = g;
}
export const gameName = g => (g === 'pokemon' ? 'Pokémon' : 'Magic');

export const NATIVE = !!(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.());
// Public web address, used for links that leave the app (email confirmations, password resets).
// Public site: landing page, privacy/support, and the hand-off page for links that open the app.
export const WEB_URL = 'https://toploader.dev/';
// Public TestFlight link for friends who don't have the app yet.
export const GET_APP_URL = 'https://testflight.apple.com/join/4SW2ANn9';

export const CONFIG = {
  // Supabase project (Settings → API). Leave blank to run in local-only mode (no accounts/sync).
  SUPABASE_URL: 'https://eiftinbzwcuxalnnmjra.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVpZnRpbmJ6d2N1eGFsbm5tanJhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE4OTg2MDQsImV4cCI6MjEwNzQ3NDYwNH0.Jf6X047-EfWm3EUxkCIX4YLACZLmrnqXFzOAwQrlNEg',

  // Feeds server: the toploader-feeds Supabase Edge Function (or a Cloudflare Worker URL).
  // Powers News, Hot Commanders, popular deck imports and daily price history.
  WORKER_URL: 'https://eiftinbzwcuxalnnmjra.supabase.co/functions/v1/toploader-feeds',

  // Optional: free key from https://dev.pokemontcg.io raises Pokémon API rate limits.
  POKEMON_TCG_API_KEY: '',

  // Hours between automatic price refreshes of your collection.
  PRICE_REFRESH_HOURS: 12,
};
