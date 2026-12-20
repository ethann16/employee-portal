-- =====================================================================
--  Update 2: months, categories and the agency logbook.
--  Safe to run more than once. (Already included at the end of schema.sql.)
-- =====================================================================

-- ---- Month + category on every document ------------------------------
alter table public.documents add column if not exists period_month date not null default (date_trunc('month', now())::date);
alter table public.documents add column if not exists category text not null default 'Other';
create index if not exists documents_period_idx on public.documents (period_month, category);

create or replace function public.normalize_document()
returns trigger language plpgsql set search_path = public as $$
begin
  new.period_month := date_trunc('month', coalesce(new.period_month, now()))::date;
  new.category := coalesce(nullif(trim(new.category), ''), 'Other');
  return new;
end;
$$;

drop trigger if exists trg_normalize_document on public.documents;
create trigger trg_normalize_document
  before insert or update on public.documents
  for each row execute function public.normalize_document();

-- ---- Agency logbook ---------------------------------------------------
create table if not exists public.logbook_entries (
  id               uuid primary key default gen_random_uuid(),
  created_by       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_by_name  text not null default '',
  entry_date       date not null default current_date,
  period_month     date not null default (date_trunc('month', current_date)::date),
  entry_type       text not null default 'Collection'
                     check (entry_type in ('Collection', 'Procurement', 'Bid', 'Delivery', 'Other')),
  agency           text not null default '',
  school           text not null default '',
  city             text not null default '',
  contact_number   text not null default '',
  reference_no     text not null default '',
  description      text not null default '',
  amount           numeric(14, 2),
  bid_price        numeric(14, 2),
  status           text not null default 'Open'
                     check (status in ('Open', 'Pending', 'Completed', 'Cancelled')),
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists logbook_period_idx on public.logbook_entries (period_month, entry_type);
create index if not exists logbook_owner_idx  on public.logbook_entries (created_by);

create or replace function public.before_logbook_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.period_month := date_trunc('month', new.entry_date)::date;
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.created_at := now();
    select full_name into new.created_by_name from public.profiles where id = new.created_by;
  else
    -- Nobody can reassign who encoded an entry.
    new.created_by := old.created_by;
    new.created_by_name := old.created_by_name;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_before_logbook_write on public.logbook_entries;
create trigger trg_before_logbook_write
  before insert or update on public.logbook_entries
  for each row execute function public.before_logbook_write();

alter table public.logbook_entries enable row level security;

drop policy if exists "logbook: read own or admin" on public.logbook_entries;
create policy "logbook: read own or admin" on public.logbook_entries
  for select to authenticated
  using ((created_by = auth.uid() and public.is_active()) or public.is_admin());

drop policy if exists "logbook: add own" on public.logbook_entries;
create policy "logbook: add own" on public.logbook_entries
  for insert to authenticated
  with check (created_by = auth.uid() and public.is_active());

drop policy if exists "logbook: edit own or admin" on public.logbook_entries;
create policy "logbook: edit own or admin" on public.logbook_entries
  for update to authenticated
  using ((created_by = auth.uid() and public.is_active()) or public.is_admin())
  with check ((created_by = auth.uid() and public.is_active()) or public.is_admin());

drop policy if exists "logbook: admin delete" on public.logbook_entries;
create policy "logbook: admin delete" on public.logbook_entries
  for delete to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.logbook_entries to authenticated;
revoke all on public.logbook_entries from anon;

alter table public.logbook_entries replica identity full;
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'logbook_entries'
  ) then
    alter publication supabase_realtime add table public.logbook_entries;
  end if;
end $$;
