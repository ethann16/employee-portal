-- =====================================================================
--  Update 10: choose who gets which phone alerts.
--  Each login has a list of alert types it wants. Administrators can
--  change anyone's list; everyone can change their own. A login only ever
--  gets alerts it is allowed to see:
--    upload, rename, signup        administrators only (other people's files)
--    logbook, status, overdue, bids administrators + logins with logbook access
--    permits                        everyone
--  Defaults: administrators get everything, employees get nothing until
--  someone turns alerts on for them.
--  Safe to run more than once.
-- =====================================================================

-- Status changes now have their own type (was part of "logbook").
create or replace function public.notify_logbook_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into public.notification_queue (kind, title, body, url, tag, exclude_user)
    values ('status',
            coalesce(public.actor_name(auth.uid()), 'Someone') || ' marked an entry ' || coalesce(new.status, '(no status)'),
            new.entry_type
              || coalesce(nullif(' · ' || left(coalesce(nullif(new.agency, ''), nullif(new.school, ''), nullif(new.supplier, ''), nullif(new.description, ''), ''), 60), ' · '), '')
              || coalesce(' · PHP ' || to_char(new.amount, 'FM999,999,999,990.00'), '')
              || ' (was ' || coalesce(old.status, 'blank') || ')',
            './?tab=logbook', 'logbook-status-' || new.id, auth.uid());
  end if;
  return null;
end;
$$;

create or replace function public.alert_allowed(p_role text, p_can_logbook boolean)
returns text[] language sql immutable as $$
  select case
    when p_role = 'admin' then array['upload','rename','signup','logbook','status','overdue','bids','permits']
    when coalesce(p_can_logbook, false) then array['logbook','status','overdue','bids','permits']
    else array['permits'] end
$$;

create table if not exists public.notification_prefs (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  kinds      text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.notification_prefs enable row level security;   -- read and write through the functions below
revoke all on public.notification_prefs from anon, authenticated;
grant select on public.notification_prefs to service_role;

-- The alert types a login gets right now (its choice, limited to what it may see).
create or replace function public.alert_kinds_for(p_id uuid)
returns text[] language sql stable security definer set search_path = public as $$
  select array(
    select k from unnest(public.alert_allowed(p.role, p.can_logbook)) k
    where k = any(coalesce(np.kinds, case when p.role = 'admin' then public.alert_allowed('admin', true) else '{}'::text[] end)))
  from public.profiles p left join public.notification_prefs np on np.user_id = p.id
  where p.id = p_id
$$;
revoke all on function public.alert_kinds_for(uuid) from public, anon, authenticated;

-- Settings screen: everyone for an admin, only yourself for others.
create or replace function public.get_alert_settings()
returns table (user_id uuid, kinds text[], allowed text[], devices int)
language sql stable security definer set search_path = public as $$
  select p.id, public.alert_kinds_for(p.id), public.alert_allowed(p.role, p.can_logbook),
         (select count(*)::int from public.push_subscriptions s where s.user_id = p.id)
  from public.profiles p
  where public.is_active() and p.status = 'active' and (p.id = auth.uid() or public.is_admin())
$$;
revoke all on function public.get_alert_settings() from public, anon;
grant execute on function public.get_alert_settings() to authenticated;

create or replace function public.set_alert_settings(p_user uuid, p_kinds text[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active() or (p_user <> auth.uid() and not public.is_admin()) then
    raise exception 'Not allowed';
  end if;
  insert into public.notification_prefs (user_id, kinds, updated_at)
  values (p_user, array(select distinct k from unnest(coalesce(p_kinds, '{}')) k
                        where k = any(public.alert_allowed('admin', true))), now())
  on conflict (user_id) do update set kinds = excluded.kinds, updated_at = now();
end;
$$;
revoke all on function public.set_alert_settings(uuid, text[]) from public, anon;
grant execute on function public.set_alert_settings(uuid, text[]) to authenticated;

-- Fan out: an alert meant for "the office" becomes one alert per login that
-- wants it. Alerts for one person (like the test button) pass straight through.
create or replace function public.fan_out_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.target_user is not null then return new; end if;
  insert into public.notification_queue (kind, title, body, url, tag, target_user, exclude_user, dedupe_key)
  select new.kind, new.title, new.body, new.url, new.tag, p.id, new.exclude_user,
         case when new.dedupe_key is null then null else new.dedupe_key || ':' || p.id end
  from public.profiles p
  where p.status = 'active'
    and p.id is distinct from new.exclude_user
    and new.kind = any(public.alert_kinds_for(p.id))
  on conflict (dedupe_key) do nothing;
  return null;
end;
$$;
drop trigger if exists trg_fan_out_notification on public.notification_queue;
create trigger trg_fan_out_notification
  before insert on public.notification_queue
  for each row execute function public.fan_out_notification();

select p.full_name, p.role, public.alert_kinds_for(p.id) as alerts
from public.profiles p where p.status = 'active' order by p.role, p.full_name;
