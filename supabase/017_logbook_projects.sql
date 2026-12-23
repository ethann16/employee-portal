-- 017: Project name and a list of payments on logbook entries (both optional).
-- payments: [{ "date": "2026-10-29", "amount": 500000, "method": "Cheque", "details": "DP for PVC" }, ...]
-- When an entry has payments, the portal keeps amount_paid equal to their total,
-- so month totals and balances never count a payment twice.
alter table public.logbook_entries add column if not exists project  text not null default '';
alter table public.logbook_entries add column if not exists payments jsonb;
create index if not exists logbook_entries_project_idx on public.logbook_entries (project) where project <> '';
notify pgrst, 'reload schema';
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'logbook_entries' and column_name in ('project', 'payments');
