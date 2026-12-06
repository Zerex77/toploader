-- Toploader database schema. Paste into Supabase → SQL Editor → Run.

-- Everything a user owns (collection items, decks, daily portfolio snapshots).
create table if not exists public.toploader_records (
  user_id    uuid not null references auth.users(id) on delete cascade,
  id         text not null,
  kind       text not null check (kind in ('item', 'deck', 'snap', 'want', 'set', 'sealed')),
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  deleted    boolean not null default false,
  synced_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists toploader_records_sync_idx on public.toploader_records (user_id, synced_at);

-- Server clock stamps every write so devices never miss changes.
create or replace function public.toploader_touch_synced_at() returns trigger language plpgsql set search_path = '' as $$
begin
  new.synced_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists toploader_records_touch on public.toploader_records;
create trigger toploader_records_touch before insert or update on public.toploader_records
  for each row execute function public.toploader_touch_synced_at();

alter table public.toploader_records enable row level security;
drop policy if exists "own records" on public.toploader_records;
create policy "own records" on public.toploader_records
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Shared daily price history for every tracked card (no personal data).
create table if not exists public.toploader_prices (
  card_key text not null,          -- e.g. pokemon:sv3pt5-199 or mtg:<scryfall id>
  day      date not null,
  finish   text not null,          -- normal / holofoil / reverseHolofoil / nonfoil / foil / etched ...
  price    numeric(12, 2) not null,
  primary key (card_key, day, finish)
);
alter table public.toploader_prices enable row level security;
drop policy if exists "read prices" on public.toploader_prices;
create policy "read prices" on public.toploader_prices for select using (true);
drop policy if exists "signed-in users add prices" on public.toploader_prices;

-- Distinct cards anyone tracks; the Cloudflare Worker reads this (service key) for its daily price snapshot.
create or replace view public.toploader_tracked_cards with (security_invoker = true) as
  select distinct data->>'key' as card_key
  from public.toploader_records
  where kind in ('item', 'want') and not deleted and data ? 'key';
revoke all on public.toploader_tracked_cards from anon, authenticated;

-- ---------- hardening (v1.9) ----------
-- Shared prices are written only by the server's daily job.
revoke insert, update, delete on public.toploader_prices from anon, authenticated;

create table if not exists public.toploader_snapshot_done (
  card_key text not null,
  day date not null default current_date,
  primary key (card_key, day)
);
alter table public.toploader_snapshot_done enable row level security;
revoke all on public.toploader_snapshot_done from anon, authenticated;

create or replace function public.toploader_cards_due(p_limit int default 500)
returns setof text language sql stable security definer set search_path = '' as $$
  select t.card_key from public.toploader_tracked_cards t
  where not exists (select 1 from public.toploader_snapshot_done d where d.card_key = t.card_key and d.day = current_date)
  order by t.card_key limit greatest(1, least(p_limit, 3000));
$$;
revoke all on function public.toploader_cards_due(int) from public, anon, authenticated;
grant execute on function public.toploader_cards_due(int) to service_role;

create table if not exists public.toploader_rate (
  key text primary key,
  window_start timestamptz not null default now(),
  hits int not null default 0
);
alter table public.toploader_rate enable row level security;
revoke all on public.toploader_rate from anon, authenticated;

create or replace function public.toploader_rate_hit(p_key text, p_window_s int, p_max int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare h int;
begin
  insert into public.toploader_rate as r (key, window_start, hits) values (p_key, now(), 1)
  on conflict (key) do update set
    hits = case when r.window_start < now() - make_interval(secs => p_window_s) then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_s) then now() else r.window_start end
  returning hits into h;
  if random() < 0.01 then delete from public.toploader_rate where window_start < now() - interval '1 day'; end if;
  return h <= p_max;
end $$;
revoke all on function public.toploader_rate_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.toploader_rate_hit(text, int, int) to service_role;

create or replace function public.toploader_delete_account()
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Not signed in'; end if;
  delete from public.toploader_records where user_id = uid;
  delete from auth.users where id = uid;
end $$;
revoke all on function public.toploader_delete_account() from public, anon;
grant execute on function public.toploader_delete_account() to authenticated;
