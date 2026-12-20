-- =====================================================================
--  Update 4: PhilGEPS tools. Withheld tax, bid tracker, permits with
--  expiry dates, and reminders for both. Safe to run more than once.
-- =====================================================================

-- ---- Withheld tax and bid details on logbook entries ----------------------
alter table public.logbook_entries add column if not exists amount_withheld numeric(14, 2);
alter table public.logbook_entries add column if not exists philgeps_ref   text not null default '';
alter table public.logbook_entries add column if not exists abc            numeric(14, 2);
alter table public.logbook_entries add column if not exists bid_security   numeric(14, 2);
alter table public.logbook_entries add column if not exists prebid_at      timestamptz;
alter table public.logbook_entries add column if not exists deadline_at    timestamptz;
alter table public.logbook_entries add column if not exists opening_at     timestamptz;
alter table public.logbook_entries drop constraint if exists logbook_entries_withheld_check;
alter table public.logbook_entries add constraint logbook_entries_withheld_check
  check (amount_withheld is null or amount_withheld >= 0);
create index if not exists logbook_deadline_idx on public.logbook_entries (deadline_at) where deadline_at is not null;

-- ---- Permits, certificates and other documents that expire ----------------
create table if not exists public.permits (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) between 1 and 200),
  issuer        text not null default '',
  number        text not null default '',
  issued_on     date,
  expires_on    date,
  document_id   uuid references public.documents (id) on delete set null,
  notes         text,
  created_by    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists permits_expiry_idx on public.permits (expires_on);

create or replace function public.before_permit_write()
returns trigger language plpgsql set search_path = public as $$
begin
  new.name := trim(new.name);
  new.updated_at := now();
  if tg_op = 'UPDATE' then new.created_by := old.created_by; new.created_at := old.created_at; end if;
  return new;
end;
$$;
drop trigger if exists trg_before_permit_write on public.permits;
create trigger trg_before_permit_write before insert or update on public.permits
  for each row execute function public.before_permit_write();

alter table public.permits enable row level security;
drop policy if exists "permits: read" on public.permits;
create policy "permits: read" on public.permits for select to authenticated using (public.is_active());
drop policy if exists "permits: admin add" on public.permits;
create policy "permits: admin add" on public.permits for insert to authenticated
  with check (public.is_admin() and created_by = auth.uid());
drop policy if exists "permits: admin edit" on public.permits;
create policy "permits: admin edit" on public.permits for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "permits: admin delete" on public.permits;
create policy "permits: admin delete" on public.permits for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.permits to authenticated;
revoke all on public.permits from anon;

alter table public.permits replica identity full;
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'permits') then
    alter publication supabase_realtime add table public.permits;
  end if;
end $$;

-- ---- Daily 8:00 AM reminders (overdue payments, bid dates, expiring permits)
create or replace function public.queue_overdue_notifications()
returns void language plpgsql security definer set search_path = public as $$
declare
  n int; total numeric; today date := (now() at time zone 'Asia/Manila')::date;
  r record; lines text; cnt int;
begin
  -- 1. Overdue money owed to you (amount minus paid minus tax withheld)
  select count(*), coalesce(sum(greatest(coalesce(amount, 0) - coalesce(amount_paid, 0) - coalesce(amount_withheld, 0), 0)), 0)
    into n, total
  from public.logbook_entries
  where entry_type in ('Purchase Order', 'Delivery', 'Invoice')
    and status not in ('Paid', 'Completed', 'Cancelled', 'Lost')
    and amount is not null
    and coalesce(amount, 0) - coalesce(amount_paid, 0) - coalesce(amount_withheld, 0) > 0
    and due_date < today;
  if n > 0 then
    insert into public.notification_queue (kind, title, body, url, tag, dedupe_key)
    values ('overdue', n || case when n = 1 then ' unpaid entry is overdue' else ' unpaid entries are overdue' end,
            'PHP ' || to_char(total, 'FM999,999,999,990.00') || ' still to collect. Tap to see them.',
            './?tab=receivables', 'overdue', 'overdue-' || today)
    on conflict (dedupe_key) do nothing;
  end if;

  -- 2. Bid dates today, tomorrow or in the next 3 days
  select count(*), string_agg(label, E'\n' order by at) into cnt, lines from (
    select at, kind_label || ': ' || coalesce(nullif(philgeps_ref, ''), nullif(reference_no, ''), nullif(description, ''), nullif(agency, ''), 'Bid')
             || ' · ' || to_char(at at time zone 'Asia/Manila', 'Mon DD, HH12:MI AM') as label
    from (
      select deadline_at as at, 'Submission' as kind_label, * from public.logbook_entries where deadline_at is not null
      union all select prebid_at, 'Pre-bid', * from public.logbook_entries where prebid_at is not null
      union all select opening_at, 'Opening', * from public.logbook_entries where opening_at is not null
    ) x
    where entry_type in ('Bid', 'Quotation') and status not in ('Cancelled', 'Lost', 'Awarded', 'Completed')
      and (at at time zone 'Asia/Manila')::date between today and today + 3
  ) y;
  if cnt > 0 then
    insert into public.notification_queue (kind, title, body, url, tag, dedupe_key)
    values ('bids', cnt || case when cnt = 1 then ' bid date coming up' else ' bid dates coming up' end,
            left(lines, 400), './?tab=bids', 'bids', 'bids-' || today)
    on conflict (dedupe_key) do nothing;
  end if;

  -- 3. Permits expiring in 30, 14, 7, 3, 1 or 0 days, and every Monday once expired
  select count(*), string_agg(name || case when expires_on < today then ' (expired ' else ' (expires ' end
                                || to_char(expires_on, 'Mon DD') || ')', E'\n' order by expires_on)
    into cnt, lines
  from public.permits
  where expires_on is not null
    and ((expires_on - today) in (30, 14, 7, 3, 1, 0)
         or (expires_on < today and extract(isodow from today) = 1));
  if cnt > 0 then
    insert into public.notification_queue (kind, title, body, url, tag, dedupe_key)
    values ('permits', cnt || case when cnt = 1 then ' permit needs renewing' else ' permits need renewing' end,
            left(lines, 400), './?tab=permits', 'permits', 'permits-' || today)
    on conflict (dedupe_key) do nothing;
  end if;
end;
$$;
revoke all on function public.queue_overdue_notifications() from public, anon, authenticated;
