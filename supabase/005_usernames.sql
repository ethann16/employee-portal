-- =====================================================================
-- Update 5: username and password accounts (Bookkeeper, POs, ...)
-- Run once in Supabase → SQL Editor. Safe to run again.
--
-- The administrator creates these accounts from the Employees page.
-- The "manage-users" Edge Function makes them with the server key and
-- marks them in app_metadata, which only the server can set. Those
-- accounts start approved; everyone else still waits for approval.
-- =====================================================================

alter table public.profiles add column if not exists username text;
do $$ begin
  alter table public.profiles add constraint profiles_username_format
    check (username is null or username ~ '^[a-z0-9][a-z0-9._-]{2,29}$');
exception when duplicate_object then null; end $$;
create unique index if not exists profiles_username_key on public.profiles (username);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  uname text := new.raw_app_meta_data ->> 'portal_username';   -- only the server can set this
begin
  insert into public.profiles (id, email, full_name, avatar_url, username, status)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url',
    uname,
    case when uname is not null then 'active' else 'pending' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- People can't change their own username either.
create or replace function public.guard_profile_update()
returns trigger language plpgsql set search_path = public as $$
begin
  if public.is_admin() then
    if old.id = auth.uid() and (new.role <> 'admin' or new.status <> 'active') then
      raise exception 'You cannot remove your own administrator access.';
    end if;
    return new;
  end if;
  if current_user not in ('authenticated', 'anon') then
    return new;   -- SQL editor / service role
  end if;
  if new.role is distinct from old.role
  or new.status is distinct from old.status
  or new.email is distinct from old.email
  or new.username is distinct from old.username
  or new.id is distinct from old.id then
    raise exception 'Only the administrator can change that.';
  end if;
  return new;
end;
$$;

-- The Edge Function checks that the caller is an active administrator.
grant select, update on public.profiles to service_role;
