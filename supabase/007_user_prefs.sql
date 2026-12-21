-- =====================================================================
-- Update 7: personal settings (folder order and sorting), saved per login
-- so the same order shows on the person's phone and computer.
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

create table if not exists public.user_prefs (
  user_id     uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  prefs       jsonb not null default '{}'::jsonb check (pg_column_size(prefs) < 65536),
  updated_at  timestamptz not null default now()
);

alter table public.user_prefs enable row level security;
drop policy if exists "user_prefs: own read" on public.user_prefs;
create policy "user_prefs: own read" on public.user_prefs for select to authenticated using (user_id = auth.uid());
drop policy if exists "user_prefs: own insert" on public.user_prefs;
create policy "user_prefs: own insert" on public.user_prefs for insert to authenticated with check (user_id = auth.uid() and public.is_active());
drop policy if exists "user_prefs: own update" on public.user_prefs;
create policy "user_prefs: own update" on public.user_prefs for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.user_prefs to authenticated;
revoke all on public.user_prefs from anon;
