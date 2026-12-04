# Toploader — Card Collector

A web app for Pokémon and Magic: The Gathering collectors. It runs on phones, tablets and computers, and you can install it to your home screen.

- **Collection:** binders, conditions, grades, cost basis, CSV export and backups.
- **Camera scanning:** hands-free auto-scan reads the card name and number as soon as a card is steady in the frame, then finds the exact printing. Rapid add mode is for working through a stack.
- **Live values:** TCGplayer market prices from the Pokémon TCG API and Scryfall, plus Cardmarket 7-day and 30-day trends for Pokémon.
- **Price history:** a daily record for every card and for your total portfolio value, plus a list of movers.
- **Deck builder:** paste a list, or import a Moxfield or Archidekt link. Load EDHREC's popular Commander decks. It shows what you own and what's missing, the cost to complete the deck, and a one-tap TCGplayer cart.
- **News and releases:** a set release calendar for both games, a merged news feed, and the Pokémon meta from Limitless.
- **Accounts:** sync your collection across all your devices (Supabase).

It's plain HTML, CSS and JavaScript with no build step. Your collection is saved in the browser first, then synced to the cloud when you're signed in.

---

## 1. Put it online (GitHub Pages, free)

1. Create a new GitHub repo (for example `toploader`) and upload everything in this folder **except** `worker/` and `supabase/`. Uploading those two folders as well does no harm.
2. In the repo, go to **Settings → Pages**. Set Source to *Deploy from a branch*, choose `main`, and set the folder to `/ (root)`.
3. Open `https://<your-username>.github.io/toploader/` on your phone. In Safari tap **Share → Add to Home Screen**. In Chrome tap **⋮ → Install app**.

The camera only works over **https**, and GitHub Pages provides https. With no further setup, the app runs in *local mode*: it saves on that device only.

## 2. Accounts & sync (Supabase, free)

> **Already done:** Toploader uses the existing *sproutle* Supabase project (tables prefixed `toploader_`), and the keys are in `js/config.js`. The one remaining step is **Authentication → URL Configuration → Redirect URLs → add `https://zerex77.github.io/toploader/**`** so sign-up and password-reset emails link back to Toploader. The steps below are for setting it up in a different project.

1. Create a project at https://supabase.com.
2. Go to **SQL Editor → New query**, paste in all of `supabase/schema.sql`, and click **Run**.
3. Go to **Authentication → URL Configuration** and set **Site URL** to your GitHub Pages URL.
4. Go to **Project Settings → API** and copy the **Project URL** and the **anon public** key into `js/config.js`:
   ```js
   SUPABASE_URL: 'https://xxxx.supabase.co',
   SUPABASE_ANON_KEY: 'eyJ…',
   ```
5. Commit the change. In the app, tap the account icon and choose **Create account**. Sign in with the same account on every device.

Cards you added before signing in are uploaded automatically the first time you sign in.

## 3. Feeds server (Supabase Edge Function — already deployed)

News, popular Commander decks, the Pokémon meta, Moxfield/Archidekt imports and the daily price snapshot run in the
`toploader-feeds` Edge Function (`supabase/functions/toploader-feeds/index.ts`) on the same Supabase project.
A pg_cron job (`supabase/cron.sql`) calls `/snapshot` every day at 09:17 UTC to record prices for every tracked card.

To redeploy after editing: `supabase functions deploy toploader-feeds` (or paste the file into Dashboard → Edge Functions).

*Alternative:* `worker/` holds the same server as a Cloudflare Worker if you ever want to move it off Supabase —
set `WORKER_URL` in `js/config.js` to the Worker URL.

## 4. Optional

- **Updates:** after you change files, bump `VERSION` in `sw.js` so installed copies pick up the new version.

---

## How values work

- **Raw cards** are priced at the TCGplayer market price for the finish you own (Normal, Holo, Reverse Holo, Foil and so on). Pokémon prices come from TCGdex and MTG prices from Scryfall. Both update about once a day.
- **Graded slabs** aren't covered by these price sources. Set **My value** on the card, using recent sold listings (the card page links to eBay sold listings and PriceCharting).
- **Trends:** Pokémon cards also show Cardmarket's 7-day and 30-day averages straight away. For both games, Toploader records a daily price, so charts and movers fill in over time.
- **Deck costs** use the cheapest finish of a common printing. Basic lands and basic energy count as owned.

## Scanning tips

- Fill the frame with the card and tilt it slightly to avoid glare on the name and number.
- Toggle **Pokémon / MTG** before scanning.
- For Pokémon, the number at the bottom (e.g. `199/165`) is what pins down the exact printing.
- For MTG, the set code and collector number at the bottom-left do the same job.
- If no match is found, use the **Search** button. If the match is wrong, pick the right one from the list.
- Text recognition runs on your device (Tesseract.js). Expect the first scan to take a few seconds while it loads.

## Turning it into an iOS app later

The app is built as a single-page web app, so it can be wrapped with **Capacitor** (https://capacitorjs.com) without a rewrite:
`npm i @capacitor/core @capacitor/cli @capacitor/ios`, then `npx cap init Toploader com.yourname.toploader --web-dir .`, then `npx cap add ios`, then `npx cap open ios`.
You'll need a Mac with Xcode and an Apple Developer account ($99/yr) to publish. Add an `NSCameraUsageDescription` to `Info.plist` for the scanner.

## Project layout

```
index.html, css/app.css, manifest.webmanifest, sw.js, icons/
js/config.js        ← your keys go here
js/app.js           router + startup
js/store.js         local data + cloud sync + portfolio math
js/supa.js          Supabase auth client
js/scanner.js       camera crop + OCR + card matching
js/decklist.js      decklist parsing, ownership, deck pricing
js/api/             pokemon.js (pokemontcg.io), mtg.js (Scryfall), cards.js, feeds.js (Worker)
js/views/           home, collection, card, scan, add, decks, deck, news, account
supabase/schema.sql database tables + security rules
worker/             Cloudflare Worker (news, EDHREC, imports, Limitless, daily prices)
```

## Data sources

TCGdex (Pokémon cards; prices from TCGplayer and Cardmarket), Scryfall (MTG data and prices), EDHREC (popular Commander decks), Limitless TCG (Pokémon meta), and news from PokeBeach, MTGGoldfish, EDHREC and Reddit. Toploader isn't affiliated with any of these services. Card names and images belong to their respective owners.

## Importing a collection

Binder → **Import** reads the CSV export from Collectr, the TCGplayer app, ManaBox, Moxfield,
Archidekt, Deckbox, Dragon Shield or Delver Lens (other CSVs with a name column usually work too),
or a pasted card list. Columns are detected automatically; each line is matched against Scryfall
(by Scryfall ID, then set + number, then name) or TCGdex (name + number + set). You review
matches, best guesses and misses before anything is added. Code: `js/importer.js`, `js/views/import.js`.

## Wishlist, sets and deck power (v1.7)

- **Storage** is IndexedDB (moved automatically from localStorage on first launch), so large collections fit.
- **Wishlist**: ♡ Want on any card page, "Want missing" on decks and sets. A target price shows a price alert on
  Home (and a notification, if turned on) when the card hits it. Wishlist cards are priced by the daily snapshot too.
- **Sets** (Binder → Sets): completion for every set you own cards from or track — Set, + Secrets, and Master
  (every finish) modes, cost to finish, want-missing. Code: `js/sets.js`, `js/views/sets.js`, `js/views/set.js`.
- **Deck power** (`js/power.js`): Commander bracket per the official Commander Brackets rules (Game Changers,
  mass land denial, extra turns, two-card combos via Commander Spellbook through `POST /bracket` on the feeds
  server), a 1–10 power estimate, mana curve, types, roles and Commander legality. Pokémon decks get a meta tier
  from Limitless, deck makeup and Standard legality. The Cloudflare worker does not have `/bracket` yet.

## Bulk scanning (v1.8)

Scanner → **Bulk**: every card goes into a tray (no pop-ups); duplicates stack; unsure reads are flagged
(tap to fix); unreadable cards are saved with their photo. **Review** adds the pile to a binder with one condition.
**Set lock** (suggested after 3 cards from the same set) reads only the card number and matches it against the
set's card list on the device. The name and number are read in parallel by two OCR workers.
The **Reverse / Foil** chip applies that finish to the next cards scanned.

## Running it for other people (v1.9)

- **Prices**: only the server's daily job writes the shared price history; the app can't.
- **Daily job** (`GET /snapshot`, started by pg_cron at 09:17 UTC): prices every card that anyone owns or has
  wishlisted, ~100 s per batch, then starts the next batch itself until nothing is due
  (`toploader_snapshot_done` records what's finished each day). It also refreshes the Pokémon names list weekly.
- **Feeds server limits**: per caller per 10 minutes (bracket 40, import 20, other uncached 90), counted in
  `toploader_rate`; browser calls are only accepted from `https://zerex77.github.io` (set `ALLOWED_ORIGINS` to change).
- **Delete account**: Account → Delete account removes the login and all synced data (`toploader_delete_account()`).
- Still needed before a public launch: custom SMTP for sign-up emails, Toploader's own Supabase project
  (it shares Sproutle's), and a privacy policy.

## v2.0 polish

Shared UI building blocks in `js/ui.js`: swipe-to-dismiss sheets with focus trapping, toasts with actions (Undo),
`pageHeader`, `errorState` (with retry), `pullToRefresh`. App shell (`js/app.js`): screen transitions, scroll
restoration on Back, "update ready" prompt instead of a forced reload, offline banner, global error reporting,
keyboard shortcuts (`/` search, `s` scan), sync status on the account button. Binder renders in chunks of 80.
Desktop (≥1000px) uses a left navigation rail. Motion respects "reduce motion".

## v2.1: light theme and privacy policy

- Account → **Appearance**: System / Dark / Light. Colors are CSS variables (`:root[data-theme="light"]` in
  `css/app.css`); the scanner always uses the dark palette. The choice is mirrored to localStorage and applied
  by an inline script in `index.html` before first paint.
- **`privacy.html`**: what's stored on the device and in Supabase, the services the app contacts, camera
  processing, rate-limit counters, deletion. Linked from the account sheet and the sign-up form.

## v2.2: easier to use

- **Navigation**: Collection (was Binder) with a Cards / Sets / Wishlist switcher; Home search covers your
  collection and every card (`js/views/usearch.js`); the gear icon opens Settings.
- **Adding**: one *Add cards* menu (scan / search / import); **+** on any search result adds a copy instantly
  (Undo); the add form is finish + quantity + condition, with the rest under *More details*.
- **Card page**: price first (with an explainer), what you own, Add / Want / Buy; full price table folded away.
- **Deck page**: one-line summary, cards grouped by type with Owned / Missing marks, secondary actions in ⋯,
  card removal behind *Remove cards from the list*.
- **Scanner**: *One card* / *Pile* modes with a line of explanation, *Same set?* lock, *Review & add*,
  first-time guide (also behind **?**).
- Sheets now close when you change screens.

## v2.3: scanner rebuilt

- **Card finding** (`js/detect.js`): the whole camera view is searched for a card-shaped rectangle whose
  edge looks like a card border (solid color band that differs from what's outside it), trying small
  rotations; the card is then straightened to 630×880 before reading. Works through toploaders/sleeves and
  doesn't need precise lining up. Uploaded photos use the same finder.
- **Reading**: the Pokémon name line is located (first name-sized line of dark text in the top quarter)
  and read as one line; the number tolerates a missing/misread "/" by matching the name's printings.
- **Screen**: full-screen camera (tab bar hidden), card-shaped frame sized in JS with real corners, a live
  outline on the found card, status above the frame, round capture button in the dock.
- **Auto-capture**: captures when the card is found in the same place twice; keeps retrying while you hold
  still; after 3 failed tries shows exactly what it captured. Pile mode waits for the card to really leave.
- Tested with a simulated camera feed made from a real phone screenshot (card in a toploader).
