-- 019: A list of items on a logbook entry (Collections, Quotations, POs, Deliveries, Invoices):
-- items: [{ "item_no", "description", "quantity", "unit", "unit_price", "amount" }]
-- items_total: a total the person typed over (null = add up the items).
alter table public.logbook_entries add column if not exists items jsonb;
alter table public.logbook_entries add column if not exists items_total numeric(14, 2);
notify pgrst, 'reload schema';
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'logbook_entries' and column_name in ('items', 'items_total');
