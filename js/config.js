// Toploader configuration.
// Fill these in after following README.md. Every value is safe to ship in a public site:
// the Supabase anon key is meant to be public (row-level security protects the data).
export const CONFIG = {
  // Supabase project (Settings → API). Leave blank to run in local-only mode (no accounts/sync).
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',

  // Your Cloudflare Worker URL, e.g. https://toploader-feeds.yourname.workers.dev
  // Powers News, Hot Commanders, popular deck imports and daily price history.
  WORKER_URL: '',

  // Optional: free key from https://dev.pokemontcg.io raises Pokémon API rate limits.
  POKEMON_TCG_API_KEY: '',

  // Hours between automatic price refreshes of your collection.
  PRICE_REFRESH_HOURS: 12,
};
