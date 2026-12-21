-- =====================================================================
--  Update 12: Activity history (administrators only).
--  One list of who did what and when. Filled in automatically by the
--  database, so nobody can skip it or change it from the website.
--  Kept for 2 years. Safe to run more than once.
-- =====================================================================

create table if not exists public.activity_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       uuid references public.profiles (id) on delete set null,
  actor_name  text not null default '',
  area        text not null,          -- files, logbook, people, folders, directory, permits, sign-in
  action      text not null,          -- short verb, e.g. "Uploaded", "Renamed"
  summary     text not null default '',
  details     text not null default ''
);
create index if not exists activity_log_at_idx on public.activity_log (at desc);
alter table public.activity_log enable row level security;
drop policy if exists "activity: admin read" on public.activity_log;
create policy "activity: admin read" on public.activity_log for select to authenticated using (public.is_admin());
grant select on public.activity_log to authenticated;
revoke all on public.activity_log from anon;
do $$ begin
  alter publication supabase_realtime add table public.activity_log;
exception when duplicate_object then null; end $$;

create or replace function public.log_activity(p_area text, p_action text, p_summary text, p_details text default '', p_actor uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare a uuid := coalesce(p_actor, auth.uid());
begin
  insert into public.activity_log (actor, actor_name, area, action, summary, details)
  values (a, coalesce((select coalesce(nullif(full_name, ''), nullif(username, ''), email) from public.profiles where id = a), 'System'),
          p_area, p_action, left(coalesce(p_summary, ''), 300), left(coalesce(p_details, ''), 500));
end;
$$;
revoke all on function public.log_activity(text, text, text, text, uuid) from public, anon, authenticated;

create or replace function public.folder_label(p_category text, p_sub text, p_month date)
returns text language sql immutable as $$
  select concat_ws(' › ', nullif(p_category, ''), nullif(replace(coalesce(p_sub, ''), '/', ' › '), ''))
         || coalesce(', ' || to_char(p_month, 'FMMonth YYYY'), '')
$$;

-- ---- Files ----------------------------------------------------------------
create or replace function public.act_version()
returns trigger language plpgsql security definer set search_path = public as $$
declare d record;
begin
  select title, category, subfolder, period_month into d from public.documents where id = new.document_id;
  perform public.log_activity('files', case when new.version > 1 then 'New version' else 'Uploaded' end,
    new.original_filename || case when new.version > 1 then ' (v' || new.version || ')' else '' end,
    public.folder_label(d.category, d.subfolder, d.period_month), coalesce(auth.uid(), new.owner_id));
  return null;
end;
$$;
drop trigger if exists trg_act_version on public.document_versions;
create trigger trg_act_version after insert on public.document_versions for each row execute function public.act_version();

create or replace function public.act_document()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform public.log_activity('files', 'Deleted forever', old.title, public.folder_label(old.category, old.subfolder, old.period_month));
    return null;
  end if;
  if new.title is distinct from old.title then
    perform public.log_activity('files', 'Renamed', old.title || ' → ' || new.title, public.folder_label(new.category, new.subfolder, new.period_month));
  end if;
  if new.deleted_at is not null and old.deleted_at is null then
    perform public.log_activity('files', 'Moved to Trash', new.title, public.folder_label(new.category, new.subfolder, new.period_month));
  elsif new.deleted_at is null and old.deleted_at is not null then
    perform public.log_activity('files', 'Restored', new.title, public.folder_label(new.category, new.subfolder, new.period_month));
  end if;
  if new.status is distinct from old.status and new.latest_version = old.latest_version then
    perform public.log_activity('files', 'Marked ' || replace(initcap(replace(new.status, '_', ' ')), 'Needs Changes', 'Needs changes'), new.title,
      coalesce(nullif(new.admin_note, ''), ''));
  end if;
  if new.category is distinct from old.category or new.subfolder is distinct from old.subfolder or new.period_month is distinct from old.period_month then
    perform public.log_activity('files', 'Moved', new.title,
      public.folder_label(old.category, old.subfolder, old.period_month) || ' → ' || public.folder_label(new.category, new.subfolder, new.period_month));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_act_document on public.documents;
create trigger trg_act_document after update or delete on public.documents for each row execute function public.act_document();

-- ---- Agency logbook -----------------------------------------------------------
create or replace function public.lb_label(e public.logbook_entries)
returns text language sql stable as $$
  select e.entry_type
    || coalesce(nullif(' · ' || left(coalesce(nullif(e.agency, ''), nullif(e.school, ''), nullif(e.description, ''), ''), 60), ' · '), '')
    || coalesce(' · PHP ' || to_char(e.amount, 'FM999,999,999,990.00'), '')
$$;

create or replace function public.act_logbook_added()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select created_by, count(*) n, (array_agg(public.lb_label(x) order by x.id))[1] lbl from new_rows x group by created_by loop
    perform public.log_activity('logbook', case when r.n = 1 then 'Added entry' else 'Added ' || r.n || ' entries' end,
      case when r.n = 1 then r.lbl else 'Import or several entries at once' end, '', r.created_by);
  end loop;
  return null;
end;
$$;
drop trigger if exists trg_act_logbook_added on public.logbook_entries;
create trigger trg_act_logbook_added after insert on public.logbook_entries
  referencing new table as new_rows for each statement execute function public.act_logbook_added();

create or replace function public.act_logbook_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare changed text;
begin
  if tg_op = 'DELETE' then
    perform public.log_activity('logbook', 'Deleted entry', public.lb_label(old), to_char(old.entry_date, 'Mon FMDD, YYYY'));
    return null;
  end if;
  if new.status is distinct from old.status then
    perform public.log_activity('logbook', 'Status: ' || new.status, public.lb_label(new), 'was ' || coalesce(old.status, 'blank'));
  end if;
  select string_agg(replace(key, '_', ' '), ', ' order by key) into changed
  from jsonb_each(to_jsonb(new)) n
  where key not in ('updated_at', 'status', 'period_month', 'created_by_name')
    and n.value is distinct from (to_jsonb(old) -> key);
  if changed is not null then
    perform public.log_activity('logbook', 'Edited entry', public.lb_label(new), 'Changed: ' || changed);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_act_logbook_changed on public.logbook_entries;
create trigger trg_act_logbook_changed after update or delete on public.logbook_entries for each row execute function public.act_logbook_changed();

-- ---- People and logins ------------------------------------------------------
create or replace function public.act_profile()
returns trigger language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if tg_op = 'INSERT' then
    perform public.log_activity('people', 'New login', coalesce(nullif(new.full_name, ''), new.email), new.role);
    return null;
  end if;
  who := coalesce(nullif(new.full_name, ''), nullif(new.username, ''), new.email);
  if new.status is distinct from old.status then
    perform public.log_activity('people', case new.status when 'active' then 'Approved' when 'disabled' then 'Disabled' else 'Status: ' || new.status end, who, '');
  end if;
  if new.role is distinct from old.role then
    perform public.log_activity('people', case when new.role = 'admin' then 'Made admin' else 'Removed admin' end, who, '');
  end if;
  if new.can_logbook is distinct from old.can_logbook then
    perform public.log_activity('people', case when new.can_logbook then 'Gave logbook access' else 'Removed logbook access' end, who, '');
  end if;
  return null;
end;
$$;
drop trigger if exists trg_act_profile on public.profiles;
create trigger trg_act_profile after insert or update on public.profiles for each row execute function public.act_profile();

-- Sign-ins (Supabase updates last_sign_in_at on each sign-in).
create or replace function public.act_sign_in()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.last_sign_in_at is distinct from old.last_sign_in_at and new.last_sign_in_at is not null
     and exists (select 1 from public.profiles where id = new.id) then
    perform public.log_activity('sign-in', 'Signed in', '', '', new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists on_auth_user_signed_in on auth.users;
create trigger on_auth_user_signed_in after update of last_sign_in_at on auth.users for each row execute function public.act_sign_in();

-- ---- Folders, directory, permits -------------------------------------------------
create or replace function public.act_named()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  area text := case tg_table_name when 'contacts' then 'directory' when 'permits' then 'permits' else 'folders' end;
  thing text := case tg_table_name when 'contacts' then 'contact' when 'permits' then 'permit' when 'subfolders' then 'subfolder' else 'folder' end;
  r jsonb := to_jsonb(coalesce(new, old));
  label text := coalesce(r ->> 'name', concat_ws(' › ', r ->> 'category', replace(r ->> 'path', '/', ' › ')));
begin
  if tg_op = 'UPDATE' and tg_table_name in ('contacts', 'permits') and (to_jsonb(new) - 'updated_at') = (to_jsonb(old) - 'updated_at') then return null; end if;
  if tg_op = 'UPDATE' and tg_table_name = 'custom_folders' then
    perform public.log_activity(area, 'Renamed folder', old.name || ' → ' || new.name, '');
    return null;
  end if;
  perform public.log_activity(area, case tg_op when 'INSERT' then 'Added ' when 'UPDATE' then 'Edited ' else 'Deleted ' end || thing, label, '');
  return null;
end;
$$;
drop trigger if exists trg_act_contacts on public.contacts;
create trigger trg_act_contacts after insert or update or delete on public.contacts for each row execute function public.act_named();
drop trigger if exists trg_act_permits on public.permits;
create trigger trg_act_permits after insert or update or delete on public.permits for each row execute function public.act_named();
drop trigger if exists trg_act_subfolders on public.subfolders;
create trigger trg_act_subfolders after insert or delete on public.subfolders for each row execute function public.act_named();
drop trigger if exists trg_act_custom_folders on public.custom_folders;
create trigger trg_act_custom_folders after insert or update or delete on public.custom_folders for each row execute function public.act_named();

-- ---- Fill in what we already know (uploads and logbook entries so far) ---------
insert into public.activity_log (at, actor, actor_name, area, action, summary, details)
select v.uploaded_at, v.owner_id, coalesce(nullif(v.uploaded_by_name, ''), p.full_name, ''), 'files',
       case when v.version > 1 then 'New version' else 'Uploaded' end,
       v.original_filename || case when v.version > 1 then ' (v' || v.version || ')' else '' end,
       public.folder_label(d.category, d.subfolder, d.period_month)
from public.document_versions v
join public.documents d on d.id = v.document_id
left join public.profiles p on p.id = v.owner_id
where not exists (select 1 from public.activity_log);

insert into public.activity_log (at, actor, actor_name, area, action, summary)
select e.created_at, e.created_by, e.created_by_name, 'logbook', 'Added entry', public.lb_label(e)
from public.logbook_entries e
where not exists (select 1 from public.activity_log where area = 'logbook');

-- Keep two years.
select cron.schedule('imes-activity-cleanup', '45 0 * * *',
  $$delete from public.activity_log where at < now() - interval '2 years'$$);

select count(*) as history_rows from public.activity_log;
