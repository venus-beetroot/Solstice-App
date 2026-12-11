-- Solstice: holiday plan sync and push reminders
-- Run once in the Supabase SQL Editor of Orbit's project. Safe to run again.
-- Contains no secrets: the push signing key and the cron password are generated
-- inside your project and kept in Supabase Vault.

-- 1. Holiday plan sync (skipped if it already exists)
create table if not exists public.solstice_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.solstice_profiles enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'solstice_profiles' and policyname = 'Users manage own holiday plan') then
    create policy "Users manage own holiday plan" on public.solstice_profiles
      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;
end $$;

-- 2. Devices that receive push reminders (one row per phone, tablet or browser)
create table if not exists public.solstice_push (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  tz text not null default 'Australia/Sydney',
  created_at timestamptz not null default now(),
  last_ok timestamptz
);
create index if not exists solstice_push_user on public.solstice_push(user_id);
alter table public.solstice_push enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'solstice_push' and policyname = 'Users manage own push devices') then
    create policy "Users manage own push devices" on public.solstice_push
      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;
end $$;

-- 3. Reminders already sent, so none goes out twice. Only the server touches it.
create table if not exists public.solstice_push_sent (
  user_id uuid not null,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.solstice_push_sent enable row level security;

-- 4. Which reminders are due right now.
-- A reminder is due at the activity's date and start time in the device's time
-- zone, minus its reminder minutes. A ten minute window means a skipped minute
-- still sends, but nothing older than that goes out.
create or replace function public.solstice_local_ts(d text, t text, tz text)
returns timestamptz language plpgsql immutable as $$
begin
  return (d || ' ' || t)::timestamp at time zone tz;
exception when others then
  return null;
end $$;

create or replace function public.solstice_due(window_minutes int default 10)
returns table(user_id uuid, act_id text, key text, title text, start_t text, remind int)
language sql stable security definer set search_path = public, pg_temp as $$
  with users as (
    select p.user_id, p.data,
      coalesce((select s.tz from public.solstice_push s
                where s.user_id = p.user_id and s.tz in (select name from pg_timezone_names)
                order by s.created_at desc limit 1), 'Australia/Sydney') as tz
    from public.solstice_profiles p
    where exists (select 1 from public.solstice_push s where s.user_id = p.user_id)
  ), acts as (
    select u.user_id, u.tz, a
    from users u
    cross join lateral jsonb_array_elements(case when jsonb_typeof(u.data->'acts') = 'array' then u.data->'acts' else '[]'::jsonb end) a
    where coalesce(a->>'done', 'false') <> 'true'
      and coalesce(a->>'start', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      and coalesce(a->>'date', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and jsonb_typeof(a->'remind') = 'number'
      and (a->>'date') between to_char(now() - interval '2 days', 'YYYY-MM-DD') and to_char(now() + interval '2 days', 'YYYY-MM-DD')
  ), timed as (
    select user_id, a,
      (a->>'id') || '|' || (a->>'date') || '|' || (a->>'start') || '|' || (a->>'remind') as k,
      public.solstice_local_ts(a->>'date', a->>'start', tz) - make_interval(mins => round((a->>'remind')::numeric)::int) as due_at
    from acts
  )
  select t.user_id, t.a->>'id', t.k, coalesce(nullif(t.a->>'title', ''), 'Activity'), t.a->>'start', round((t.a->>'remind')::numeric)::int
  from timed t
  where t.due_at is not null
    and t.due_at <= now()
    and t.due_at > now() - make_interval(mins => window_minutes)
    and not exists (select 1 from public.solstice_push_sent x where x.user_id = t.user_id and x.key = t.k);
$$;

-- Marks due reminders as sent and returns one row per device to push to.
create or replace function public.solstice_claim_due()
returns table(user_id uuid, act_id text, title text, start_t text, remind int, endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  delete from public.solstice_push_sent where sent_at < now() - interval '3 days';
  return query
  with due as (select * from public.solstice_due(10)),
  claimed as (
    insert into public.solstice_push_sent as x (user_id, key)
    select d.user_id, d.key from due d
    on conflict do nothing
    returning x.user_id, x.key
  )
  select d.user_id, d.act_id, d.title, d.start_t, d.remind, s.endpoint, s.p256dh, s.auth
  from claimed c
  join due d on d.user_id = c.user_id and d.key = c.key
  join public.solstice_push s on s.user_id = d.user_id;
end $$;

revoke execute on function public.solstice_due(int) from public, anon, authenticated;
revoke execute on function public.solstice_claim_due() from public, anon, authenticated;
grant execute on function public.solstice_due(int) to service_role;
grant execute on function public.solstice_claim_due() to service_role;

-- 5. Secrets, generated here and kept in Vault. Only the push function can use them.
create or replace function public.solstice_cron_ok(candidate text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select decrypted_secret = candidate from vault.decrypted_secrets where name = 'solstice_cron_secret'), false);
$$;
create or replace function public.solstice_vapid_get() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select (select decrypted_secret::jsonb from vault.decrypted_secrets where name = 'solstice_vapid');
$$;
-- The function makes its signing key on first run and stores it once; later calls return the stored key.
create or replace function public.solstice_vapid_set(k jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from vault.secrets where name = 'solstice_vapid') then
    begin
      perform vault.create_secret(k::text, 'solstice_vapid');
    exception when unique_violation then null;
    end;
  end if;
  return (select decrypted_secret::jsonb from vault.decrypted_secrets where name = 'solstice_vapid');
end $$;
revoke execute on function public.solstice_cron_ok(text) from public, anon, authenticated;
revoke execute on function public.solstice_vapid_get() from public, anon, authenticated;
revoke execute on function public.solstice_vapid_set(jsonb) from public, anon, authenticated;
grant execute on function public.solstice_cron_ok(text) to service_role;
grant execute on function public.solstice_vapid_get() to service_role;
grant execute on function public.solstice_vapid_set(jsonb) to service_role;
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'solstice_cron_secret') then
    perform vault.create_secret(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'solstice_cron_secret');
  end if;
  if not exists (select 1 from vault.secrets where name = 'solstice_push_url') then
    perform vault.create_secret('https://dchnvymaskgkuimimbdg.supabase.co/functions/v1/solstice-push', 'solstice_push_url');
  end if;
end $$;

-- 6. Every minute: if any reminder is due, call the solstice-push function.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('solstice-reminders', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'solstice_push_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'solstice_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 8000)
  where exists (select 1 from public.solstice_due(10));
$job$);
