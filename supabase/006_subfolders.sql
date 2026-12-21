-- =====================================================================
-- Update 6: subfolders inside folders (e.g. Schools / South Cotabato / Koronadal CES)
-- Run once in Supabase → SQL Editor. Safe to run again.
-- A subfolder is a path inside a folder, levels separated by "/".
-- Subfolders appear in every month, like the folders themselves.
-- =====================================================================

alter table public.documents add column if not exists subfolder text not null default '';
do $$ begin
  alter table public.documents add constraint documents_subfolder_len check (char_length(subfolder) <= 300);
exception when duplicate_object then null; end $$;

create table if not exists public.subfolders (
  id          uuid primary key default gen_random_uuid(),
  category    text not null check (char_length(category) between 1 and 100),
  path        text not null check (char_length(path) between 1 and 300 and path !~ '(^/|/$|//)'),
  created_by  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  unique (category, path)
);

alter table public.subfolders enable row level security;
drop policy if exists "subfolders: read" on public.subfolders;
create policy "subfolders: read" on public.subfolders for select to authenticated using (public.is_active());
drop policy if exists "subfolders: add" on public.subfolders;
create policy "subfolders: add" on public.subfolders for insert to authenticated
  with check (public.is_active() and created_by = auth.uid());
drop policy if exists "subfolders: admin rename" on public.subfolders;
create policy "subfolders: admin rename" on public.subfolders for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "subfolders: admin delete" on public.subfolders;
create policy "subfolders: admin delete" on public.subfolders for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.subfolders to authenticated;
revoke all on public.subfolders from anon;

do $$ begin
  alter publication supabase_realtime add table public.subfolders;
exception when duplicate_object then null; end $$;
