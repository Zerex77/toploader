-- Daily price snapshot: pg_cron calls the toploader-feeds Edge Function at 09:17 UTC.
-- (Already applied to the sproutle project. Replace the URL/key if you move projects.)
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
select cron.schedule('toploader-daily-prices', '17 9 * * *', $$
  select net.http_get(
    url := 'https://eiftinbzwcuxalnnmjra.supabase.co/functions/v1/toploader-feeds/snapshot',
    headers := jsonb_build_object('Authorization', 'Bearer <SUPABASE_ANON_KEY>'),
    timeout_milliseconds := 120000
  );
$$);
