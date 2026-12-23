-- 015: Quantity, unit and unit price on logbook entries (all optional).
alter table public.logbook_entries add column if not exists quantity   numeric(14, 2);
alter table public.logbook_entries add column if not exists unit       text not null default '';
alter table public.logbook_entries add column if not exists unit_price numeric(14, 2);
notify pgrst, 'reload schema';
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'logbook_entries' and column_name in ('quantity', 'unit', 'unit_price');
