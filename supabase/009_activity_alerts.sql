-- =====================================================================
--  Update 9: more phone alerts for administrators.
--  Uploads and new versions already send an alert (update 3). This adds:
--    * new Agency logbook entries (one alert per save or per import)
--    * logbook status changes (Awarded, Paid…)
--    * files renamed by someone
--  Alerts go to every active administrator, never to the person who did it.
--  Safe to run more than once.
-- =====================================================================

create or replace function public.actor_name(p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(full_name, ''), nullif(username, ''), 'Someone') from public.profiles where id = p_id
$$;
revoke all on function public.actor_name(uuid) from public, anon, authenticated;

-- ---- New logbook entries (grouped, so an import of 40 rows is one alert) ----
create or replace function public.notify_logbook_added()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select created_by, count(*) as n,
           min(entry_type) as t1, max(entry_type) as t2,
           (array_agg(coalesce(nullif(agency, ''), nullif(school, ''), nullif(supplier, ''), nullif(description, ''), '') order by id))[1] as who,
           (array_agg(amount order by id))[1] as amt
    from new_rows group by created_by
  loop
    insert into public.notification_queue (kind, title, body, url, tag, exclude_user)
    values ('logbook',
            coalesce(public.actor_name(r.created_by), 'Someone')
              || case when r.n = 1 then ' added a logbook entry' else ' added ' || r.n || ' logbook entries' end,
            case when r.n = 1
                 then r.t1 || coalesce(nullif(' · ' || left(r.who, 60), ' · '), '')
                      || coalesce(' · PHP ' || to_char(r.amt, 'FM999,999,999,990.00'), '')
                 else case when r.t1 = r.t2 then r.t1 || ' entries' else 'Mixed entries (' || r.t1 || ', ' || r.t2 || '…)' end
                      || '. Tap to see them.'
            end,
            './?tab=logbook', 'logbook-add-' || txid_current() || '-' || coalesce(r.created_by::text, ''), r.created_by);
  end loop;
  return null;
end;
$$;
drop trigger if exists trg_notify_logbook_added on public.logbook_entries;
create trigger trg_notify_logbook_added
  after insert on public.logbook_entries
  referencing new table as new_rows
  for each statement execute function public.notify_logbook_added();

-- ---- Logbook status changed ----------------------------------------------
create or replace function public.notify_logbook_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into public.notification_queue (kind, title, body, url, tag, exclude_user)
    values ('logbook',
            coalesce(public.actor_name(auth.uid()), 'Someone') || ' marked an entry ' || coalesce(new.status, '(no status)'),
            new.entry_type
              || coalesce(nullif(' · ' || left(coalesce(nullif(new.agency, ''), nullif(new.school, ''), nullif(new.supplier, ''), nullif(new.description, ''), ''), 60), ' · '), '')
              || coalesce(' · PHP ' || to_char(new.amount, 'FM999,999,999,990.00'), '')
              || ' (was ' || coalesce(old.status, 'blank') || ')',
            './?tab=logbook', 'logbook-status-' || new.id, auth.uid());
  end if;
  return null;
end;
$$;
drop trigger if exists trg_notify_logbook_status on public.logbook_entries;
create trigger trg_notify_logbook_status
  after update of status on public.logbook_entries
  for each row execute function public.notify_logbook_status();

-- ---- File renamed ---------------------------------------------------------
create or replace function public.notify_document_renamed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.title is distinct from old.title and new.deleted_at is null then
    insert into public.notification_queue (kind, title, body, url, tag, exclude_user)
    values ('rename',
            coalesce(public.actor_name(auth.uid()), 'Someone') || ' renamed a file',
            left(coalesce(old.title, ''), 80) || ' → ' || left(coalesce(new.title, ''), 80),
            './?tab=all', 'rename-' || new.id, auth.uid());
  end if;
  return null;
end;
$$;
drop trigger if exists trg_notify_document_renamed on public.documents;
create trigger trg_notify_document_renamed
  after update of title on public.documents
  for each row execute function public.notify_document_renamed();

select 'Activity alerts are on' as result;
