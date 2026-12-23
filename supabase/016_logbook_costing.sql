-- 016: Item no. and an optional costing breakdown on logbook entries
-- (canvas price, tax, net, capital, royalty, interest, resibo, SOP, other expenses, income).
alter table public.logbook_entries add column if not exists item_no text not null default '';
alter table public.logbook_entries add column if not exists costing jsonb;
notify pgrst, 'reload schema';
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'logbook_entries' and column_name in ('item_no', 'costing');
