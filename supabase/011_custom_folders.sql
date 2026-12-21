-- =====================================================================
--  Update 11: extra folders added by the administrator.
--  They appear in every month next to the built-in folders, for everyone.
--  Only administrators can add, rename or delete them.
--  Safe to run more than once.
-- =====================================================================

create table if not exists public.custom_folders (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique check (char_length(name) between 1 and 60 and name !~ '/'),
  created_by  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now()
);

alter table public.custom_folders enable row level security;
drop policy if exists "folders: read" on public.custom_folders;
create policy "folders: read" on public.custom_folders for select to authenticated using (public.is_active());
drop policy if exists "folders: admin add" on public.custom_folders;
create policy "folders: admin add" on public.custom_folders for insert to authenticated
  with check (public.is_admin() and created_by = auth.uid());
drop policy if exists "folders: admin delete" on public.custom_folders;
create policy "folders: admin delete" on public.custom_folders for delete to authenticated using (public.is_admin());
grant select, insert, delete on public.custom_folders to authenticated;
revoke all on public.custom_folders from anon;

do $$ begin
  alter publication supabase_realtime add table public.custom_folders;
exception when duplicate_object then null; end $$;

-- Rename an added folder and move its files and subfolders with it.
create or replace function public.rename_custom_folder(p_old text, p_new text)
returns void language plpgsql security definer set search_path = public as $$
declare n text := btrim(regexp_replace(coalesce(p_new, ''), '\s+', ' ', 'g'));
begin
  if not public.is_admin() then raise exception 'Only an administrator can rename folders'; end if;
  if n = '' or n ~ '/' or char_length(n) > 60 then raise exception 'Use a name of 1 to 60 characters, without /'; end if;
  if not exists (select 1 from public.custom_folders where name = p_old) then raise exception 'Only added folders can be renamed'; end if;
  if n <> p_old and (exists (select 1 from public.custom_folders where lower(name) = lower(n))
                     or exists (select 1 from public.documents where lower(category) = lower(n))) then
    raise exception 'A folder with that name already exists';
  end if;
  update public.custom_folders set name = n where name = p_old;
  update public.documents set category = n where category = p_old;
  update public.subfolders set category = n where category = p_old;
end;
$$;
revoke all on function public.rename_custom_folder(text, text) from public, anon;
grant execute on function public.rename_custom_folder(text, text) to authenticated;

select 'Added folders are ready' as result;
