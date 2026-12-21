-- =====================================================================
--  Update 13: every approved login can add folders (not only admins).
--  Renaming stays admin-only. A folder can be deleted by an admin, or by
--  the person who made it (the website only offers this while it's empty).
--  Safe to run more than once.
-- =====================================================================
drop policy if exists "folders: admin add" on public.custom_folders;
drop policy if exists "folders: add" on public.custom_folders;
create policy "folders: add" on public.custom_folders for insert to authenticated
  with check (public.is_active() and created_by = auth.uid());
drop policy if exists "folders: admin delete" on public.custom_folders;
drop policy if exists "folders: delete" on public.custom_folders;
create policy "folders: delete" on public.custom_folders for delete to authenticated
  using (public.is_admin() or (public.is_active() and created_by = auth.uid()));
select 'Everyone can add folders now' as result;
