-- ---------- Community decks (v3.12) ----------
-- Published copies of decks with primers, likes and comments. Readable by any signed-in user.
create table if not exists public.toploader_public_decks (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  source_id    text not null,
  game         text not null check (game in ('mtg', 'pokemon')),
  format       text not null default 'commander',
  name         text not null check (char_length(name) between 1 and 80),
  commander    text check (char_length(commander) <= 160),
  image        text check (char_length(image) <= 500),
  cards        jsonb not null default '[]'::jsonb,
  card_count   int not null default 0,
  primer       text not null default '' check (char_length(primer) <= 20000),
  likes        int not null default 0,
  comments     int not null default 0,
  published_at timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, source_id)
);
create index if not exists toploader_public_decks_new_idx on public.toploader_public_decks (game, published_at desc);
create index if not exists toploader_public_decks_top_idx on public.toploader_public_decks (game, likes desc);
alter table public.toploader_public_decks enable row level security;
revoke all on public.toploader_public_decks from anon, authenticated;

create table if not exists public.toploader_deck_likes (
  deck_id uuid not null references public.toploader_public_decks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (deck_id, user_id)
);
create index if not exists toploader_deck_likes_user_idx on public.toploader_deck_likes (user_id);
alter table public.toploader_deck_likes enable row level security;
revoke all on public.toploader_deck_likes from anon, authenticated;

create table if not exists public.toploader_deck_comments (
  id         uuid primary key default gen_random_uuid(),
  deck_id    uuid not null references public.toploader_public_decks(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists toploader_deck_comments_deck_idx on public.toploader_deck_comments (deck_id, created_at);
create index if not exists toploader_deck_comments_user_idx on public.toploader_deck_comments (user_id, created_at);
alter table public.toploader_deck_comments enable row level security;
revoke all on public.toploader_deck_comments from anon, authenticated;

-- Publish (or update) one of your decks. Only names, counts, boards, tags and chosen printings are kept.
create or replace function public.toploader_publish_deck(p_source text, p_deck jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); cards jsonb; out_id uuid;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.toploader_profiles where user_id = uid) then raise exception 'Pick a Friends handle first, so people know whose deck it is'; end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', left(c->>'name', 160), 'qty', least(greatest(coalesce((c->>'qty')::int, 1), 1), 99), 'board', left(coalesce(c->>'board', 'main'), 12),
      'tags', case when jsonb_typeof(c->'tags') = 'array' then c->'tags' end,
      'print', case when jsonb_typeof(c->'print') = 'object' then jsonb_strip_nulls(jsonb_build_object(
        'key', c->'print'->'key', 'setCode', c->'print'->'setCode', 'number', c->'print'->'number', 'image', c->'print'->'image',
        'finish', c->'print'->'finish', 'finishLabel', c->'print'->'finishLabel', 'treat', c->'print'->'treat', 'price', c->'print'->'price')) end))), '[]'::jsonb)
    into cards
    from (select value c from jsonb_array_elements(coalesce(p_deck->'cards', '[]'::jsonb)) limit 400) s
    where c ? 'name';
  insert into public.toploader_public_decks as d (user_id, source_id, game, format, name, commander, image, cards, card_count, primer)
  values (uid, left(p_source, 80), coalesce(p_deck->>'game', 'mtg'), coalesce(p_deck->>'format', 'commander'),
          left(coalesce(nullif(trim(p_deck->>'name'), ''), 'Untitled deck'), 80), left(p_deck->>'commander', 160), left(p_deck->>'image', 500),
          cards, (select coalesce(sum((x->>'qty')::int), 0) from jsonb_array_elements(cards) x where x->>'board' not in ('maybe', 'side')),
          left(coalesce(p_deck->>'primer', ''), 20000))
  on conflict (user_id, source_id) do update set game = excluded.game, format = excluded.format, name = excluded.name,
    commander = excluded.commander, image = excluded.image, cards = excluded.cards, card_count = excluded.card_count,
    primer = excluded.primer, updated_at = now()
  returning d.id into out_id;
  return out_id;
end $$;

create or replace function public.toploader_unpublish_deck(p_source text) returns void
language sql security definer set search_path = '' as $$
  delete from public.toploader_public_decks where user_id = (select auth.uid()) and source_id = p_source;
$$;

-- Browse: newest or most liked, optionally searching deck names and commanders.
create or replace function public.toploader_community_decks(p_game text, p_sort text default 'new', p_q text default '', p_limit int default 30, p_offset int default 0)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('id', d.id, 'name', d.name, 'commander', d.commander, 'image', d.image, 'game', d.game,
      'cards', d.card_count, 'likes', d.likes, 'comments', d.comments, 'at', d.updated_at,
      'handle', p.handle, 'who', coalesce(nullif(p.name, ''), p.handle), 'mine', d.user_id = (select auth.uid()),
      'liked', exists (select 1 from public.toploader_deck_likes l where l.deck_id = d.id and l.user_id = (select auth.uid()))) x
    from public.toploader_public_decks d join public.toploader_profiles p on p.user_id = d.user_id
    where (select auth.uid()) is not null and d.game = p_game
      and (coalesce(p_q, '') = '' or d.name ilike '%' || p_q || '%' or d.commander ilike '%' || p_q || '%' or p.handle ilike '%' || p_q || '%')
    order by case when p_sort = 'top' then d.likes end desc nulls last, d.updated_at desc
    limit greatest(1, least(p_limit, 60)) offset greatest(0, p_offset)
  ) s;
$$;

create or replace function public.toploader_community_deck(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is null then null else (
    select jsonb_build_object('id', d.id, 'source', case when d.user_id = (select auth.uid()) then d.source_id end,
      'name', d.name, 'commander', d.commander, 'image', d.image, 'game', d.game, 'format', d.format, 'cards', d.cards,
      'primer', d.primer, 'likes', d.likes, 'at', d.updated_at, 'published', d.published_at,
      'handle', p.handle, 'who', coalesce(nullif(p.name, ''), p.handle), 'mine', d.user_id = (select auth.uid()),
      'liked', exists (select 1 from public.toploader_deck_likes l where l.deck_id = d.id and l.user_id = (select auth.uid())),
      'comments', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'at', c.created_at,
          'handle', cp.handle, 'who', coalesce(nullif(cp.name, ''), cp.handle),
          'canDelete', c.user_id = (select auth.uid()) or d.user_id = (select auth.uid())) order by c.created_at)
        from public.toploader_deck_comments c left join public.toploader_profiles cp on cp.user_id = c.user_id
        where c.deck_id = d.id), '[]'::jsonb))
    from public.toploader_public_decks d join public.toploader_profiles p on p.user_id = d.user_id where d.id = p_id) end;
$$;

create or replace function public.toploader_like_deck(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); n int; liked boolean;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  delete from public.toploader_deck_likes where deck_id = p_id and user_id = uid;
  if found then liked := false;
  else insert into public.toploader_deck_likes (deck_id, user_id) values (p_id, uid); liked := true; end if;
  update public.toploader_public_decks set likes = (select count(*) from public.toploader_deck_likes where deck_id = p_id) where id = p_id returning likes into n;
  return jsonb_build_object('liked', liked, 'likes', coalesce(n, 0));
end $$;

create or replace function public.toploader_comment_deck(p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); b text := trim(p_body);
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.toploader_profiles where user_id = uid) then raise exception 'Pick a Friends handle first, so people know who''s commenting'; end if;
  if char_length(b) < 1 or char_length(b) > 1000 then raise exception 'Comments are 1 to 1000 characters'; end if;
  if (select count(*) from public.toploader_deck_comments where user_id = uid and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You''re commenting a lot. Try again in a bit.'; end if;
  insert into public.toploader_deck_comments (deck_id, user_id, body) values (p_id, uid, b);
  update public.toploader_public_decks set comments = comments + 1 where id = p_id;
end $$;

create or replace function public.toploader_delete_comment(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); did uuid;
begin
  delete from public.toploader_deck_comments c using public.toploader_public_decks d
    where c.id = p_id and d.id = c.deck_id and (c.user_id = uid or d.user_id = uid)
    returning c.deck_id into did;
  if did is not null then update public.toploader_public_decks set comments = greatest(comments - 1, 0) where id = did; end if;
end $$;

revoke all on function public.toploader_publish_deck(text, jsonb) from public, anon;
revoke all on function public.toploader_unpublish_deck(text) from public, anon;
revoke all on function public.toploader_community_decks(text, text, text, int, int) from public, anon;
revoke all on function public.toploader_community_deck(uuid) from public, anon;
revoke all on function public.toploader_like_deck(uuid) from public, anon;
revoke all on function public.toploader_comment_deck(uuid, text) from public, anon;
revoke all on function public.toploader_delete_comment(uuid) from public, anon;
grant execute on function public.toploader_publish_deck(text, jsonb), public.toploader_unpublish_deck(text),
  public.toploader_community_decks(text, text, text, int, int), public.toploader_community_deck(uuid),
  public.toploader_like_deck(uuid), public.toploader_comment_deck(uuid, text), public.toploader_delete_comment(uuid) to authenticated;

-- Community decks that run a given card (main deck or commander), most liked first.
create or replace function public.toploader_community_decks_with(p_game text, p_card text, p_limit int default 12)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('id', d.id, 'name', d.name, 'commander', d.commander, 'image', d.image, 'game', d.game,
      'cards', d.card_count, 'likes', d.likes, 'comments', d.comments, 'at', d.updated_at,
      'handle', p.handle, 'who', coalesce(nullif(p.name, ''), p.handle), 'mine', d.user_id = (select auth.uid())) x
    from public.toploader_public_decks d join public.toploader_profiles p on p.user_id = d.user_id
    where (select auth.uid()) is not null and d.game = p_game and length(coalesce(p_card, '')) between 1 and 200
      and exists (select 1 from jsonb_array_elements(d.cards) c
                  where lower(c->>'name') = lower(p_card) and coalesce(c->>'board', 'main') in ('main', 'commander'))
    order by d.likes desc, d.updated_at desc
    limit greatest(1, least(p_limit, 30))
  ) s;
$$;
revoke execute on function public.toploader_community_decks_with(text, text, int) from public, anon;
grant execute on function public.toploader_community_decks_with(text, text, int) to authenticated;
