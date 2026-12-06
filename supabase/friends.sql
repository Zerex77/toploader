-- ---------- Friends (v3.9) ----------
-- A public handle per user, friend links, and read-only views of a friend's collection.
-- Friends never see what you paid, your notes, your price history or anything you turned off.

create table if not exists public.toploader_profiles (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  handle     text not null unique check (handle ~ '^[a-z0-9_]{3,20}$'),
  name       text not null default '' check (char_length(name) <= 40),
  share      jsonb not null default '{"collection": true, "decks": true, "wants": true, "values": false}'::jsonb,
  showcase   text[] not null default '{}' check (cardinality(showcase) <= 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.toploader_profiles enable row level security;
drop policy if exists "own profile" on public.toploader_profiles;
create policy "own profile" on public.toploader_profiles for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- One row per pair, stored low id first. status: pending until the other person accepts.
create table if not exists public.toploader_friends (
  user_lo      uuid not null references auth.users(id) on delete cascade,
  user_hi      uuid not null references auth.users(id) on delete cascade,
  requested_by uuid not null references auth.users(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  primary key (user_lo, user_hi),
  check (user_lo < user_hi)
);
create index if not exists toploader_friends_hi_idx on public.toploader_friends (user_hi);
create index if not exists toploader_friends_req_idx on public.toploader_friends (requested_by);
alter table public.toploader_friends enable row level security;
-- No direct table access; everything goes through the functions below.
revoke all on public.toploader_friends from anon, authenticated;

create or replace function public.toploader_are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.toploader_friends f
    where f.user_lo = least(a, b) and f.user_hi = greatest(a, b) and f.status = 'accepted');
$$;
revoke all on function public.toploader_are_friends(uuid, uuid) from public, anon, authenticated;

-- What a friend may see of one item / want (no paid price, notes or binder names).
create or replace function public.toploader_public_item(d jsonb, with_value boolean) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'key', d->'key', 'game', d->'game', 'name', d->'name', 'set', d->'set', 'setCode', d->'setCode',
    'number', d->'number', 'rarity', d->'rarity', 'image', d->'image', 'finish', d->'finish',
    'condition', d->'condition', 'grade', nullif(d->>'grade', ''), 'qty', d->'qty', 'addedAt', d->'addedAt',
    'trade', case when (d->>'trade')::boolean then true end,
    'lang', nullif(d->>'lang', ''),
    'signed', case when (d->>'signed')::boolean then true end,
    'altered', case when (d->>'altered')::boolean then true end,
    'value', case when with_value then d->'value' end));
$$;

-- Price lookup for friends who chose to show values: latest shared market price per card+finish.
create or replace function public.toploader_latest_price(k text, fin text) returns numeric
language sql stable security definer set search_path = '' as $$
  select p.price from public.toploader_prices p where p.card_key = k and (fin is null or p.finish = fin)
  order by p.day desc limit 1;
$$;
revoke all on function public.toploader_latest_price(text, text) from public, anon, authenticated;

-- Your own profile (null if you haven't picked a handle yet).
create or replace function public.toploader_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(p) - 'user_id' from public.toploader_profiles p where p.user_id = (select auth.uid());
$$;

create or replace function public.toploader_save_profile(p_handle text, p_name text, p_share jsonb, p_showcase text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); h text := lower(trim(p_handle));
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if h !~ '^[a-z0-9_]{3,20}$' then raise exception 'Handles are 3-20 letters, numbers or _'; end if;
  if exists (select 1 from public.toploader_profiles where handle = h and user_id <> uid) then raise exception 'That handle is taken'; end if;
  insert into public.toploader_profiles as p (user_id, handle, name, share, showcase)
  values (uid, h, left(coalesce(p_name, ''), 40),
          coalesce(p_share, '{"collection": true, "decks": true, "wants": true, "values": false}'::jsonb),
          coalesce(p_showcase[1:8], '{}'))
  on conflict (user_id) do update set handle = excluded.handle, name = excluded.name,
    share = coalesce(p_share, p.share), showcase = coalesce(p_showcase[1:8], p.showcase), updated_at = now();
  return public.toploader_me();
end $$;

-- Send a request by handle. If they already asked you, this accepts it.
create or replace function public.toploader_add_friend(p_handle text) returns text
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); other uuid; fr public.toploader_friends;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.toploader_profiles where user_id = uid) then raise exception 'Pick your handle first'; end if;
  select user_id into other from public.toploader_profiles where handle = lower(trim(p_handle));
  if other is null then raise exception 'No one has that handle'; end if;
  if other = uid then raise exception 'That''s you!'; end if;
  if (select count(*) from public.toploader_friends where requested_by = uid and status = 'pending') >= 50 then
    raise exception 'Too many pending requests'; end if;
  select * into fr from public.toploader_friends where user_lo = least(uid, other) and user_hi = greatest(uid, other);
  if not found then
    insert into public.toploader_friends (user_lo, user_hi, requested_by) values (least(uid, other), greatest(uid, other), uid);
    return 'requested';
  elsif fr.status = 'accepted' then return 'friends';
  elsif fr.requested_by = uid then return 'requested';
  else
    update public.toploader_friends set status = 'accepted' where user_lo = fr.user_lo and user_hi = fr.user_hi;
    return 'friends';
  end if;
end $$;

create or replace function public.toploader_respond_friend(p_handle text, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); other uuid;
begin
  select user_id into other from public.toploader_profiles where handle = lower(trim(p_handle));
  if uid is null or other is null then return; end if;
  if p_accept then
    update public.toploader_friends set status = 'accepted'
      where user_lo = least(uid, other) and user_hi = greatest(uid, other) and requested_by = other;
  else
    delete from public.toploader_friends where user_lo = least(uid, other) and user_hi = greatest(uid, other);
  end if;
end $$;

-- Everyone you're linked to, with direction for pending requests and a few counts.
create or replace function public.toploader_friends_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x->>'status', x->>'handle'), '[]'::jsonb) from (
    select jsonb_build_object(
      'handle', p.handle, 'name', p.name,
      'status', case when f.status = 'accepted' then 'friend' when f.requested_by = (select auth.uid()) then 'sent' else 'incoming' end,
      'since', f.created_at,
      'cards', case when f.status = 'accepted' and coalesce((p.share->>'collection')::boolean, true) then
        (select coalesce(sum(coalesce((r.data->>'qty')::int, 1)), 0) from public.toploader_records r
          where r.user_id = p.user_id and r.kind = 'item' and not r.deleted) end,
      'cover', case when f.status = 'accepted' then
        (select r.data->>'image' from public.toploader_records r where r.user_id = p.user_id and r.kind = 'item'
           and not r.deleted and r.data->>'key' = p.showcase[1] limit 1) end
    ) x
    from public.toploader_friends f
    join public.toploader_profiles p on p.user_id = case when f.user_lo = (select auth.uid()) then f.user_hi else f.user_lo end
    where (select auth.uid()) in (f.user_lo, f.user_hi)
  ) s;
$$;

-- A friend's page: profile, showcase, collection, decks and wishlist, as their settings allow.
create or replace function public.toploader_friend_view(p_handle text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); p public.toploader_profiles; vals boolean;
begin
  select * into p from public.toploader_profiles where handle = lower(trim(p_handle));
  if not found then return null; end if;
  if uid is null or (p.user_id <> uid and not public.toploader_are_friends(uid, p.user_id)) then
    return jsonb_build_object('handle', p.handle, 'name', p.name, 'locked', true);
  end if;
  vals := coalesce((p.share->>'values')::boolean, false);
  return jsonb_build_object(
    'handle', p.handle, 'name', p.name, 'showcase', to_jsonb(p.showcase), 'values', vals,
    'share', p.share,
    'items', case when coalesce((p.share->>'collection')::boolean, true) then (
      select coalesce(jsonb_agg(
        public.toploader_public_item(r.data, vals)
        || case when vals and r.data->'value' is null then jsonb_strip_nulls(jsonb_build_object('market', public.toploader_latest_price(r.data->>'key', r.data->>'finish'))) else '{}'::jsonb end
        order by r.data->>'addedAt' desc), '[]'::jsonb)
      from public.toploader_records r where r.user_id = p.user_id and r.kind = 'item' and not r.deleted) else '[]'::jsonb end,
    'decks', case when coalesce((p.share->>'decks')::boolean, true) then (
      select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.data->'name', 'game', r.data->'game',
        'format', r.data->'format', 'commander', r.data->'commander', 'image', r.data->'image', 'cards', r.data->'cards') order by r.updated_at desc), '[]'::jsonb)
      from public.toploader_records r where r.user_id = p.user_id and r.kind = 'deck' and not r.deleted) else '[]'::jsonb end,
    'wants', case when coalesce((p.share->>'wants')::boolean, true) then (
      select coalesce(jsonb_agg(public.toploader_public_item(r.data, false) order by r.data->>'addedAt' desc), '[]'::jsonb)
      from public.toploader_records r where r.user_id = p.user_id and r.kind = 'want' and not r.deleted) else '[]'::jsonb end
  );
end $$;

-- Latest pulls from all your friends (who share their collection).
create or replace function public.toploader_friend_feed(p_limit int default 30) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select public.toploader_public_item(r.data, false) || jsonb_build_object('handle', p.handle, 'who', coalesce(nullif(p.name, ''), p.handle)) x
    from public.toploader_friends f
    join public.toploader_profiles p on p.user_id = case when f.user_lo = (select auth.uid()) then f.user_hi else f.user_lo end
    join public.toploader_records r on r.user_id = p.user_id and r.kind = 'item' and not r.deleted
    where (select auth.uid()) in (f.user_lo, f.user_hi) and f.status = 'accepted'
      and coalesce((p.share->>'collection')::boolean, true)
    order by r.data->>'addedAt' desc nulls last
    limit greatest(1, least(p_limit, 100))
  ) s;
$$;

revoke all on function public.toploader_me() from public, anon;
revoke all on function public.toploader_save_profile(text, text, jsonb, text[]) from public, anon;
revoke all on function public.toploader_add_friend(text) from public, anon;
revoke all on function public.toploader_respond_friend(text, boolean) from public, anon;
revoke all on function public.toploader_friends_list() from public, anon;
revoke all on function public.toploader_friend_view(text) from public, anon;
revoke all on function public.toploader_friend_feed(int) from public, anon;
grant execute on function public.toploader_me(), public.toploader_save_profile(text, text, jsonb, text[]),
  public.toploader_add_friend(text), public.toploader_respond_friend(text, boolean), public.toploader_friends_list(),
  public.toploader_friend_view(text), public.toploader_friend_feed(int) to authenticated;
