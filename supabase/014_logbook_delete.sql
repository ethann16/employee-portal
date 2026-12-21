-- =====================================================================
--  Update 14: logins with logbook access (e.g. Bookkeeper) can delete
--  logbook entries too, not only administrators. Safe to run again.
-- =====================================================================
drop policy if exists "logbook: admin delete" on public.logbook_entries;
drop policy if exists "logbook: delete with access" on public.logbook_entries;
create policy "logbook: delete with access" on public.logbook_entries
  for delete to authenticated using (public.has_logbook());
select 'Bookkeeper can delete logbook entries now' as result;
