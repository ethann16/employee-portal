-- 018: An expense sheet on Expense entries (laid out like the office's project expense sheet):
-- { "rows":    [{ "company", "product", "unit_price", "quantity", "total", "initial", "final", "paid": true }],
--   "sop":     { "amount", "paid" },
--   "cheques": [{ "date", "amount", "details" }] }      -- issued cheques / payments = other expenses
-- The portal keeps amount = everything the project costs and amount_paid = total budget out.
alter table public.logbook_entries add column if not exists expense_sheet jsonb;
notify pgrst, 'reload schema';
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'logbook_entries' and column_name = 'expense_sheet';
