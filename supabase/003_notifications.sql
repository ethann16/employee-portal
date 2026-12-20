-- =====================================================================
--  Update 3: phone notifications (web push).
--  Safe to run more than once. Needs the "send-notifications" Edge
--  Function from supabase/functions/send-notifications (see README).
-- =====================================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---- Settings used by the sender (readable only by the server) -----------
create table if not exists public.push_config (
  id           int primary key default 1 check (id = 1),
  function_url text not null default '',
  public_key   text,
  private_key  text,
  updated_at   timestamptz not null default now()
);
alter table public.push_config enable row level security;   -- no policies: hidden from the website
revoke all on public.push_config from anon, authenticated;
insert into public.push_config (id, function_url)
values (1, 'https://eomstklegvljsbncvpdx.supabase.co/functions/v1/send-notifications')
on conflict (id) do update set function_url = excluded.function_url;

-- ---- Phones and browsers that turned notifications on ---------------------
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push: read own" on public.push_subscriptions;
create policy "push: read own" on public.push_subscriptions
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "push: delete own" on public.push_subscriptions;
create policy "push: delete own" on public.push_subscriptions
  for delete to authenticated using (user_id = auth.uid());
grant select, delete on public.push_subscriptions to authenticated;
revoke all on public.push_subscriptions from anon;

-- Save this device for the signed-in person (a shared phone moves to whoever turned it on last).
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default '')
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active() then
    raise exception 'Only approved people can turn on notifications';
  end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or length(p_p256dh) > 200 or length(p_auth) > 100 then
    raise exception 'Invalid subscription';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(coalesce(p_user_agent, ''), 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
end;
$$;
revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- ---- Outbox: rows here are sent by the Edge Function ---------------------
create table if not exists public.notification_queue (
  id            bigserial primary key,
  kind          text not null,
  title         text not null,
  body          text not null default '',
  url           text not null default './',
  tag           text,
  target_user   uuid,          -- null = every active administrator
  exclude_user  uuid,          -- don't notify the person who caused it
  dedupe_key    text unique,   -- stops the same reminder being queued twice
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  result        text
);
alter table public.notification_queue enable row level security;   -- server only
revoke all on public.notification_queue from anon, authenticated;

-- Wake the sender whenever something is queued.
create or replace function public.kick_notification_sender()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare u text;
begin
  select function_url into u from public.push_config where id = 1;
  if coalesce(u, '') <> '' then
    perform net.http_post(url := u, body := '{}'::jsonb, headers := '{"Content-Type": "application/json"}'::jsonb);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_kick_sender on public.notification_queue;
create trigger trg_kick_sender
  after insert on public.notification_queue
  for each statement execute function public.kick_notification_sender();

-- New upload or new version.
create or replace function public.notify_new_version()
returns trigger language plpgsql security definer set search_path = public as $$
declare d record;
begin
  select title, category, period_month into d from public.documents where id = new.document_id;
  insert into public.notification_queue (kind, title, body, url, tag, exclude_user)
  values ('upload',
          coalesce(nullif(new.uploaded_by_name, ''), 'An employee') || case when new.version > 1 then ' updated a file' else ' uploaded a file' end,
          new.original_filename || case when new.version > 1 then ' (version ' || new.version || ')' else '' end
            || coalesce(' · ' || d.category || ', ' || to_char(d.period_month, 'FMMonth YYYY'), ''),
          './?tab=all', 'upload-' || new.document_id, new.owner_id);
  return null;
end;
$$;
drop trigger if exists trg_notify_new_version on public.document_versions;
create trigger trg_notify_new_version
  after insert on public.document_versions
  for each row execute function public.notify_new_version();

-- Someone new signed in and is waiting for approval.
create or replace function public.notify_new_signup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'pending' then
    insert into public.notification_queue (kind, title, body, url, tag)
    values ('signup', 'New sign-in waiting for approval',
            coalesce(nullif(new.full_name, ''), new.email) || ' wants access. Open Employees to approve.',
            './?tab=employees', 'signup-' || new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_notify_new_signup on public.profiles;
create trigger trg_notify_new_signup
  after insert on public.profiles
  for each row execute function public.notify_new_signup();

-- Daily summary of overdue unpaid invoices, POs and deliveries.
create or replace function public.queue_overdue_notifications()
returns void language plpgsql security definer set search_path = public as $$
declare n int; total numeric;
begin
  select count(*), coalesce(sum(greatest(coalesce(amount, 0) - coalesce(amount_paid, 0), 0)), 0)
    into n, total
  from public.logbook_entries
  where entry_type in ('Purchase Order', 'Delivery', 'Invoice')
    and status not in ('Paid', 'Completed', 'Cancelled', 'Lost')
    and amount is not null and coalesce(amount, 0) > coalesce(amount_paid, 0)
    and due_date < (now() at time zone 'Asia/Manila')::date;
  if n > 0 then
    insert into public.notification_queue (kind, title, body, url, tag, dedupe_key)
    values ('overdue', n || case when n = 1 then ' unpaid entry is overdue' else ' unpaid entries are overdue' end,
            'PHP ' || to_char(total, 'FM999,999,999,990.00') || ' still to collect. Tap to see them.',
            './?tab=receivables', 'overdue',
            'overdue-' || (now() at time zone 'Asia/Manila')::date)
    on conflict (dedupe_key) do nothing;
  end if;
end;
$$;
revoke all on function public.queue_overdue_notifications() from public, anon, authenticated;

-- Every day at 8:00 AM Philippine time (00:00 UTC).
select cron.schedule('imes-overdue-reminder', '0 0 * * *', 'select public.queue_overdue_notifications()');

-- "Send me a test notification" button.
create or replace function public.send_test_notification()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active() then raise exception 'Not allowed'; end if;
  if exists (select 1 from public.notification_queue
             where kind = 'test' and target_user = auth.uid() and created_at > now() - interval '20 seconds') then
    raise exception 'Please wait a few seconds before sending another test';
  end if;
  insert into public.notification_queue (kind, title, body, url, tag, target_user)
  values ('test', 'Notifications are on', 'This is how alerts from the IMES portal will look.', './', 'test', auth.uid());
end;
$$;
revoke all on function public.send_test_notification() from public, anon;
grant execute on function public.send_test_notification() to authenticated;

-- The sender runs with the server key; give it access (this project does
-- not grant table access automatically).
grant usage on schema public to service_role;
grant select, insert, update on public.push_config to service_role;
grant select, delete on public.push_subscriptions to service_role;
grant select, update on public.notification_queue to service_role;
grant select on public.profiles to service_role;

-- Tidy up: forget sent notifications after 60 days.
select cron.schedule('imes-notification-cleanup', '30 0 * * *',
  $$delete from public.notification_queue where sent_at < now() - interval '60 days'$$);
