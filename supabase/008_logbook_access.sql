-- =====================================================================
-- Update 8: make the Agency logbook private.
-- Only the administrator and accounts given "Logbook access" (for example
-- the Bookkeeper) can see, add or edit logbook entries. Everyone else
-- still uploads and sees only their own files.
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

alter table public.profiles add column if not exists can_logbook boolean not null default false;

-- Only the administrator can turn logbook access on or off.
create or replace function public.guard_can_logbook()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.can_logbook is distinct from old.can_logbook
     and current_user in ('authenticated', 'anon')
     and not public.is_admin() then
    raise exception 'Only the administrator can change logbook access.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_can_logbook on public.profiles;
create trigger trg_guard_can_logbook before update on public.profiles
  for each row execute function public.guard_can_logbook();

-- True for the administrator and for active accounts with logbook access.
create or replace function public.has_logbook()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'active' and (role = 'admin' or can_logbook)
  );
$$;
revoke all on function public.has_logbook() from public, anon;
grant execute on function public.has_logbook() to authenticated;

drop policy if exists "logbook: read own or admin" on public.logbook_entries;
drop policy if exists "logbook: read with access" on public.logbook_entries;
create policy "logbook: read with access" on public.logbook_entries
  for select to authenticated using (public.has_logbook());

drop policy if exists "logbook: add own" on public.logbook_entries;
drop policy if exists "logbook: add with access" on public.logbook_entries;
create policy "logbook: add with access" on public.logbook_entries
  for insert to authenticated with check (created_by = auth.uid() and public.has_logbook());

drop policy if exists "logbook: edit own or admin" on public.logbook_entries;
drop policy if exists "logbook: edit with access" on public.logbook_entries;
create policy "logbook: edit with access" on public.logbook_entries
  for update to authenticated using (public.has_logbook()) with check (public.has_logbook());

-- (Deleting entries stays admin-only: policy "logbook: admin delete".)

-- ---- Fix: username logins created before this update had no username saved.
-- Supabase adds the server-set username a moment after the account row is
-- created, so copy it over whenever it appears.
create or replace function public.sync_portal_username()
returns trigger language plpgsql security definer set search_path = public as $$
declare uname text := new.raw_app_meta_data ->> 'portal_username';
begin
  if uname is not null and uname is distinct from (old.raw_app_meta_data ->> 'portal_username') then
    update public.profiles
       set username = uname,
           status = case when status = 'pending' then 'active' else status end
     where id = new.id and username is null;
  end if;
  return new;
end;
$$;
drop trigger if exists on_auth_user_meta_updated on auth.users;
create trigger on_auth_user_meta_updated after update of raw_app_meta_data on auth.users
  for each row execute function public.sync_portal_username();

-- Fill in the usernames of logins made so far.
update public.profiles p
   set username = u.raw_app_meta_data ->> 'portal_username'
  from auth.users u
 where u.id = p.id and p.username is null and u.raw_app_meta_data ? 'portal_username';

-- Give the Bookkeeper login access now (the username is lower case).
update public.profiles set can_logbook = true where username = 'bookkeeper';

select username, full_name, role, can_logbook from public.profiles order by role, username;
