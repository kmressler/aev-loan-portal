-- 014: board member logins and published board reports.
--
-- AEV and the AHE Catalytic Fund are legally separate. Staff work across both, but each board
-- oversees only its own books. Board members are not staff: they never read loan, borrower or
-- payment tables. Staff publish a board report (aggregate figures only, no borrower names) for one
-- entity as of a date; a board member sees only the published reports for the boards they sit on.
-- Someone on both boards gets entities {AEV,AHE} and can switch between them.
--
-- Run after 010_roles_pipeline.sql (uses role_in(), audit(), and replaces handle_new_user()). Independent of 013_investments.sql.
-- Applied to production Dec 11, 2026 (handle_new_user() there matched 010 exactly before this replaced it).

begin;

create table if not exists public.board_invites (
  email text primary key,
  name text,
  entities text[] not null check (entities <@ array['AEV','AHE']::text[] and cardinality(entities) > 0),
  invited_by uuid default auth.uid(),
  invited_at timestamptz not null default now()
);
create table if not exists public.board_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  name text,
  entities text[] not null check (entities <@ array['AEV','AHE']::text[] and cardinality(entities) > 0),
  created_at timestamptz not null default now()
);
-- One report per entity per as-of date. data is the board report snapshot built in board.js (boardSnapshot()).
create table if not exists public.board_reports (
  id text primary key,
  entity text not null references public.lenders(id),
  period text not null,                   -- as-of date, YYYY-MM-DD
  title text,
  data jsonb not null,
  published_at timestamptz not null default now(),
  published_by uuid default auth.uid(),
  unique (entity, period)
);

do $$
declare t text;
begin
  foreach t in array array['board_invites','board_users','board_reports'] loop
    execute format('drop trigger if exists %I on public.%I', t||'_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit()', t||'_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Staff manage board logins (admins and managers) and reports (admins, managers, editors). Board members have no table access.
drop policy if exists board_invites_read on public.board_invites;
drop policy if exists board_invites_write on public.board_invites;
drop policy if exists board_users_read on public.board_users;
drop policy if exists board_users_write on public.board_users;
drop policy if exists board_reports_read on public.board_reports;
drop policy if exists board_reports_write on public.board_reports;
create policy board_invites_read on public.board_invites for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy board_invites_write on public.board_invites for all to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));
create policy board_users_read on public.board_users for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy board_users_write on public.board_users for all to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));
create policy board_reports_read on public.board_reports for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy board_reports_write on public.board_reports for all to authenticated using ((select public.role_in('admin','manager','editor'))) with check ((select public.role_in('admin','manager','editor')));

-- ---------- sign-up: staff, then borrower, then lender, then board invites ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.staff(user_id, email, full_name, role)
  select new.id, new.email, i.full_name, i.role from public.staff_invites i where lower(i.email) = lower(new.email)
  on conflict (user_id) do nothing;
  insert into public.borrower_users(user_id, borrower_id, email)
  select new.id, i.borrower_id, new.email from public.borrower_invites i
  where lower(i.email) = lower(new.email)
    and not exists (select 1 from public.staff_invites s where lower(s.email) = lower(new.email))
  on conflict (user_id) do nothing;
  insert into public.lender_users(user_id, email, name, capital_ids)
  select new.id, new.email, i.name, i.capital_ids from public.lender_invites i
  where lower(i.email) = lower(new.email)
    and not exists (select 1 from public.staff_invites s where lower(s.email) = lower(new.email))
    and not exists (select 1 from public.borrower_invites b where lower(b.email) = lower(new.email))
  on conflict (user_id) do nothing;
  insert into public.board_users(user_id, email, name, entities)
  select new.id, new.email, i.name, i.entities from public.board_invites i
  where lower(i.email) = lower(new.email)
    and not exists (select 1 from public.staff_invites s where lower(s.email) = lower(new.email))
    and not exists (select 1 from public.borrower_invites b where lower(b.email) = lower(new.email))
    and not exists (select 1 from public.lender_invites l where lower(l.email) = lower(new.email))
  on conflict (user_id) do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- What a signed-in board member may see: the boards they sit on and the published reports for those
-- entities only. Null for anyone else.
create or replace function public.board_portal() returns jsonb
language sql stable security definer set search_path = public as $$
  with me as (select * from public.board_users where user_id = auth.uid()),
  ents as (select unnest(entities) as entity from me)
  select case when not exists (select 1 from me) then null else jsonb_build_object(
    'me', (select jsonb_build_object('email', email, 'name', name, 'entities', to_jsonb(entities)) from me),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'entity',r.entity,'period',r.period,'title',r.title,'data',r.data,'published_at',r.published_at) order by r.period desc), '[]'::jsonb)
                from public.board_reports r where r.entity in (select entity from ents)),
    'lenders', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'short',short)), '[]'::jsonb) from public.lenders where id in (select entity from ents))
  ) end
$$;
revoke all on function public.board_portal() from public, anon;
grant execute on function public.board_portal() to authenticated;

commit;
