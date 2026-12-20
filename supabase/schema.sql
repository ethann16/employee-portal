-- =====================================================================
--  Employee Document Portal — Supabase setup
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It is safe to run more than once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- One row per person who has signed in with Google.
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  full_name   text not null default '',
  avatar_url  text,
  role        text not null default 'employee' check (role in ('employee', 'admin')),
  status      text not null default 'pending'  check (status in ('pending', 'active', 'disabled')),
  created_at  timestamptz not null default now()
);

-- A "document" is one logical file (e.g. "Weekly timesheet").
-- Every upload of it is stored as a new row in document_versions.
create table if not exists public.documents (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles (id) on delete cascade,
  title           text not null check (char_length(title) between 1 and 200),
  status          text not null default 'submitted'
                    check (status in ('submitted', 'reviewed', 'approved', 'needs_changes')),
  admin_note      text,
  latest_version  int  not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz           -- set when the admin moves it to the trash
);

create table if not exists public.document_versions (
  id                uuid primary key default gen_random_uuid(),
  document_id       uuid not null references public.documents (id) on delete cascade,
  owner_id          uuid not null references public.profiles (id) on delete cascade,
  version           int  not null default 0,
  storage_path      text not null unique,
  original_filename text not null,
  file_ext          text not null,
  mime_type         text,
  size_bytes        bigint not null default 0,
  uploaded_by_name  text not null default '',
  note              text,
  uploaded_at       timestamptz not null default now(),
  unique (document_id, version)
);

create index if not exists documents_owner_idx   on public.documents (owner_id);
create index if not exists documents_updated_idx on public.documents (updated_at desc);
create index if not exists versions_doc_idx      on public.document_versions (document_id, version desc);

-- ---------------------------------------------------------------------
-- 2. Helper functions (security definer so RLS policies can call them
--    without recursion)
-- ---------------------------------------------------------------------

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'active'
  );
$$;

create or replace function public.is_active()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'active'
  );
$$;

-- ---------------------------------------------------------------------
-- 3. Triggers
-- ---------------------------------------------------------------------

-- Create a profile automatically the first time someone signs in.
-- New people start as 'pending' until the admin approves them.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Number each new version (1, 2, 3 …), stamp the uploader's name,
-- and bump the parent document.
create or replace function public.before_version_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  next_v int;
begin
  -- Lock the parent row so two uploads at once can't get the same number.
  update public.documents
     set latest_version = latest_version + 1,
         updated_at     = now(),
         status         = 'submitted'
   where id = new.document_id
  returning latest_version into next_v;

  if next_v is null then
    raise exception 'Document % not found', new.document_id;
  end if;

  new.version := next_v;
  new.uploaded_at := now();
  new.file_ext := lower(new.file_ext);
  select full_name into new.uploaded_by_name from public.profiles where id = new.owner_id;
  return new;
end;
$$;

drop trigger if exists trg_before_version_insert on public.document_versions;
create trigger trg_before_version_insert
  before insert on public.document_versions
  for each row execute function public.before_version_insert();

-- Employees may only change a document's title. Everything else on that
-- row is controlled by the system or the admin.
-- Runs as the caller (not security definer) so current_user is meaningful.
create or replace function public.guard_document_update()
returns trigger language plpgsql set search_path = public as $$
begin
  if public.is_admin() then
    new.updated_at := now();
    return new;
  end if;
  -- Allow the internal version-numbering trigger (runs as table owner).
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.owner_id   is distinct from old.owner_id
  or new.status     is distinct from old.status
  or new.admin_note is distinct from old.admin_note
  or new.latest_version is distinct from old.latest_version
  or new.deleted_at is distinct from old.deleted_at
  or new.created_at is distinct from old.created_at then
    raise exception 'Only the administrator can change that.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_guard_document_update on public.documents;
create trigger trg_guard_document_update
  before update on public.documents
  for each row execute function public.guard_document_update();

-- People can't promote or approve themselves.
-- Runs as the caller (not security definer) so current_user is meaningful.
create or replace function public.guard_profile_update()
returns trigger language plpgsql set search_path = public as $$
begin
  if public.is_admin() then
    -- Stop the admin from accidentally locking themselves out.
    if old.id = auth.uid() and (new.role <> 'admin' or new.status <> 'active') then
      raise exception 'You cannot remove your own administrator access.';
    end if;
    return new;
  end if;
  if current_user not in ('authenticated', 'anon') then
    return new;   -- SQL editor / service role
  end if;
  if new.role is distinct from old.role
  or new.status is distinct from old.status
  or new.email is distinct from old.email
  or new.id is distinct from old.id then
    raise exception 'Only the administrator can change that.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_update on public.profiles;
create trigger trg_guard_profile_update
  before update on public.profiles
  for each row execute function public.guard_profile_update();

-- ---------------------------------------------------------------------
-- 4. Row Level Security (who can see and change what)
-- ---------------------------------------------------------------------

alter table public.profiles          enable row level security;
alter table public.documents         enable row level security;
alter table public.document_versions enable row level security;

-- profiles
drop policy if exists "profiles: read own or admin" on public.profiles;
create policy "profiles: read own or admin" on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists "profiles: update own name or admin" on public.profiles;
create policy "profiles: update own name or admin" on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- documents
drop policy if exists "documents: read own or admin" on public.documents;
create policy "documents: read own or admin" on public.documents
  for select to authenticated
  using ((owner_id = auth.uid() and deleted_at is null and public.is_active()) or public.is_admin());

drop policy if exists "documents: create own" on public.documents;
create policy "documents: create own" on public.documents
  for insert to authenticated
  with check (owner_id = auth.uid() and public.is_active() and deleted_at is null);

drop policy if exists "documents: update own title or admin" on public.documents;
create policy "documents: update own title or admin" on public.documents
  for update to authenticated
  using ((owner_id = auth.uid() and deleted_at is null and public.is_active()) or public.is_admin())
  with check ((owner_id = auth.uid() and public.is_active()) or public.is_admin());

-- Only the admin can permanently delete (employees never can).
drop policy if exists "documents: admin delete" on public.documents;
create policy "documents: admin delete" on public.documents
  for delete to authenticated
  using (public.is_admin());

-- document_versions (versions are never edited — only added)
drop policy if exists "versions: read own or admin" on public.document_versions;
create policy "versions: read own or admin" on public.document_versions
  for select to authenticated
  using ((owner_id = auth.uid() and public.is_active()) or public.is_admin());

drop policy if exists "versions: add to own document" on public.document_versions;
create policy "versions: add to own document" on public.document_versions
  for insert to authenticated
  with check (
    owner_id = auth.uid()
    and public.is_active()
    and storage_path like auth.uid()::text || '/%'
    and exists (
      select 1 from public.documents d
      where d.id = document_id and d.owner_id = auth.uid() and d.deleted_at is null
    )
  );

drop policy if exists "versions: admin delete" on public.document_versions;
create policy "versions: admin delete" on public.document_versions
  for delete to authenticated
  using (public.is_admin());

-- Table access for signed-in users (rows are still filtered by the rules above).
-- Needed when "Grant API access to new tables automatically" was left off.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.documents, public.document_versions to authenticated;
revoke all on public.profiles, public.documents, public.document_versions from anon;
grant execute on function public.is_admin(), public.is_active() to authenticated;

-- ---------------------------------------------------------------------
-- 5. File storage bucket (private) and its rules
--    Files are stored as:  <employee id>/<document id>/<random id>.<ext>
--    so a new upload can never overwrite an old one.
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit)
values ('submissions', 'submissions', false, 52428800)   -- 50 MB (free-plan max)
on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists "submissions: employee upload to own folder" on storage.objects;
create policy "submissions: employee upload to own folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'submissions'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.is_active()
    and lower(storage.extension(name)) in
        ('xlsx','xls','xlsm','csv','pdf','docx','doc','txt','png','jpg','jpeg')
  );

drop policy if exists "submissions: read own or admin" on storage.objects;
create policy "submissions: read own or admin" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'submissions'
    and (((storage.foldername(name))[1] = auth.uid()::text and public.is_active()) or public.is_admin())
  );

-- No update policy at all: stored files can never be overwritten.

drop policy if exists "submissions: admin delete" on storage.objects;
create policy "submissions: admin delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'submissions' and public.is_admin());

-- ---------------------------------------------------------------------
-- 6. Live updates: let the dashboard subscribe to changes
-- ---------------------------------------------------------------------

alter table public.documents         replica identity full;
alter table public.document_versions replica identity full;
alter table public.profiles          replica identity full;

do $$
declare t text;
begin
  foreach t in array array['documents', 'document_versions', 'profiles'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
--  Update 2: months, folders, the agency logbook and the directory.
--  Safe to run more than once. (Same as supabase/002_months_and_logbook.sql.)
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
  entry_type       text not null default 'Collection',
  agency           text not null default '',
  school           text not null default '',
  city             text not null default '',
  contact_number   text not null default '',
  reference_no     text not null default '',
  description      text not null default '',
  amount           numeric(14, 2),
  bid_price        numeric(14, 2),
  status           text not null default 'Open',
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
-- Supplier-business fields (added in update 3; safe to re-run).
alter table public.logbook_entries add column if not exists supplier    text not null default '';
alter table public.logbook_entries add column if not exists due_date    date;
alter table public.logbook_entries add column if not exists amount_paid numeric(14, 2);
alter table public.logbook_entries drop constraint if exists logbook_entries_entry_type_check;
alter table public.logbook_entries add constraint logbook_entries_entry_type_check
  check (entry_type in ('Collection', 'Procurement', 'Bid', 'Quotation', 'Purchase Order', 'Delivery', 'Invoice', 'Expense', 'Other'));
alter table public.logbook_entries drop constraint if exists logbook_entries_status_check;
alter table public.logbook_entries add constraint logbook_entries_status_check
  check (status in ('Open', 'Pending', 'Awarded', 'Lost', 'Delivered', 'Billed', 'Paid', 'Completed', 'Cancelled'));
alter table public.logbook_entries drop constraint if exists logbook_entries_paid_check;
alter table public.logbook_entries add constraint logbook_entries_paid_check
  check (amount_paid is null or amount_paid >= 0);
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

-- ---- Directory of agencies, schools, suppliers and customers -------------
create table if not exists public.contacts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(trim(name)) between 1 and 200),
  kind            text not null default 'Agency'
                    check (kind in ('Agency', 'School', 'Supplier', 'Customer', 'Other')),
  contact_person  text not null default '',
  phone           text not null default '',
  email           text not null default '',
  city            text not null default '',
  address         text not null default '',
  tin             text not null default '',
  notes           text,
  created_by      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists contacts_kind_idx on public.contacts (kind, name);

create or replace function public.before_contact_write()
returns trigger language plpgsql set search_path = public as $$
begin
  new.name := trim(new.name);
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_before_contact_write on public.contacts;
create trigger trg_before_contact_write
  before insert or update on public.contacts
  for each row execute function public.before_contact_write();

alter table public.contacts enable row level security;

-- The directory is shared: every approved person can see and maintain it.
drop policy if exists "contacts: read" on public.contacts;
create policy "contacts: read" on public.contacts
  for select to authenticated using (public.is_active());

drop policy if exists "contacts: add" on public.contacts;
create policy "contacts: add" on public.contacts
  for insert to authenticated with check (created_by = auth.uid() and public.is_active());

drop policy if exists "contacts: edit" on public.contacts;
create policy "contacts: edit" on public.contacts
  for update to authenticated using (public.is_active()) with check (public.is_active());

drop policy if exists "contacts: admin delete" on public.contacts;
create policy "contacts: admin delete" on public.contacts
  for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.contacts to authenticated;
revoke all on public.contacts from anon;

alter table public.contacts replica identity full;
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'contacts'
  ) then
    alter publication supabase_realtime add table public.contacts;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 7. Make yourself the administrator
--    AFTER you have signed in to the website once, run this line
--    (with your own Google email) in a new SQL query:
--
--    update public.profiles set role = 'admin', status = 'active'
--    where email = 'you@example.com';
-- ---------------------------------------------------------------------
