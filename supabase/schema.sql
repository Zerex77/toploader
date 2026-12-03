-- Toploader database schema. Paste into Supabase → SQL Editor → Run.

-- Everything a user owns (collection items, decks, daily portfolio snapshots).
create table if not exists public.user_records (
  user_id    uuid not null references auth.users(id) on delete cascade,
  id         text not null,
  kind       text not null check (kind in ('item', 'deck', 'snap')),
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  deleted    boolean not null default false,
  synced_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists user_records_sync_idx on public.user_records (user_id, synced_at);

-- Server clock stamps every write so devices never miss changes.
create or replace function public.touch_synced_at() returns trigger language plpgsql as $$
begin
  new.synced_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists user_records_touch on public.user_records;
create trigger user_records_touch before insert or update on public.user_records
  for each row execute function public.touch_synced_at();

alter table public.user_records enable row level security;
drop policy if exists "own records" on public.user_records;
create policy "own records" on public.user_records
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Shared daily price history for every tracked card (no personal data).
create table if not exists public.price_history (
  card_key text not null,          -- e.g. pokemon:sv3pt5-199 or mtg:<scryfall id>
  day      date not null,
  finish   text not null,          -- normal / holofoil / reverseHolofoil / nonfoil / foil / etched ...
  price    numeric(12, 2) not null,
  primary key (card_key, day, finish)
);
alter table public.price_history enable row level security;
drop policy if exists "read prices" on public.price_history;
create policy "read prices" on public.price_history for select using (true);
drop policy if exists "signed-in users add prices" on public.price_history;
create policy "signed-in users add prices" on public.price_history for insert to authenticated with check (true);

-- Distinct cards anyone tracks; the Cloudflare Worker reads this (service key) for its daily price snapshot.
create or replace view public.tracked_cards as
  select distinct data->>'key' as card_key
  from public.user_records
  where kind = 'item' and not deleted and data ? 'key';
revoke all on public.tracked_cards from anon, authenticated;
