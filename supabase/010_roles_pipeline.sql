-- 010: role-based views. New staff roles (manager, collections, bdo), lender logins,
-- business development pipeline with client notes, collections log, and the cost of
-- doing business (cost items + blind salaries) for the profitability dashboard.
--
-- Roles after this migration
--   admin        everything, including users and individual salaries
--   manager      management view: everything editors can do, plus individual salaries and costs
--   editor       loans, borrowers, payments, statements, pipeline; may ENTER a salary but not read salaries back
--   viewer       reads everything except individual salaries
--   accountant   CAS: reads loan data, records payments, QuickBooks mapping (007)
--   collections  past-due queue: reads borrowers, loans, payments, statements; writes the collections log and client notes
--   bdo          business development officer: pipeline, intake, client notes, sessions; early-stage loans only
--   lender logins are not staff: lender_users + lender_portal() return only their capital and published reports

begin;

-- ---------- roles ----------
alter table public.staff drop constraint if exists staff_role_check;
alter table public.staff add constraint staff_role_check check (role in ('admin','manager','editor','viewer','accountant','collections','bdo'));
alter table public.staff_invites drop constraint if exists staff_invites_role_check;
alter table public.staff_invites add constraint staff_invites_role_check check (role in ('admin','manager','editor','viewer','accountant','collections','bdo'));

create or replace function public.role_in(variadic r text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.staff where user_id = auth.uid()) = any(r), false)
$$;
revoke all on function public.role_in(text[]) from public, anon;
grant execute on function public.role_in(text[]) to authenticated;

-- ---------- re-scope existing policies: "any staff role" no longer means "read everything" ----------
do $$
declare
  t text; rd text; wr text;
  full_r constant text := '''admin'',''manager'',''editor'',''viewer'',''accountant''';
  w constant text := '''admin'',''manager'',''editor''';
  spec text[][] := array[
    -- table,       extra readers beyond the full-read roles
    array['lenders',   ',''collections'',''bdo'''],
    array['products',  ',''collections'',''bdo'''],
    array['settings',  ',''collections'',''bdo'''],
    array['borrowers', ',''collections'',''bdo'''],
    array['loans',     ',''collections'',''bdo'''],
    array['sessions',  ',''collections'',''bdo'''],
    array['payments',  ',''collections'',''bdo'''],
    array['invoices',  ',''collections'''],
    array['documents', ',''bdo'''],
    array['capital',   ''],
    array['reserve',   '']
  ];
  i int;
begin
  for i in 1 .. array_length(spec, 1) loop
    t := spec[i][1]; rd := full_r || spec[i][2];
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format('drop policy if exists %I on public.%I', t||'_insert', t);
    execute format('drop policy if exists %I on public.%I', t||'_update', t);
    execute format('drop policy if exists %I on public.%I', t||'_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.role_in(%s)))', t||'_read', t, rd);
    wr := w || case when t = 'payments' then ',''accountant''' else '' end;
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.role_in(%s)))', t||'_insert', t, wr);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.role_in(%s))) with check ((select public.role_in(%s)))', t||'_update', t, wr, wr);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.role_in(%s)))', t||'_delete', t, w);
  end loop;
end $$;

-- BDOs: intake creates borrowers, logs development sessions, and may create or edit loans only while in the early pipeline
create policy borrowers_bdo_insert on public.borrowers for insert to authenticated with check ((select public.role_in('bdo')));
create policy borrowers_bdo_update on public.borrowers for update to authenticated using ((select public.role_in('bdo'))) with check ((select public.role_in('bdo')));
create policy sessions_bdo_insert on public.sessions for insert to authenticated with check ((select public.role_in('bdo')));
create policy sessions_bdo_update on public.sessions for update to authenticated using ((select public.role_in('bdo'))) with check ((select public.role_in('bdo')));
create policy loans_bdo_insert on public.loans for insert to authenticated
  with check ((select public.role_in('bdo')) and status in ('inquiry','application','underwriting'));
create policy loans_bdo_update on public.loans for update to authenticated
  using ((select public.role_in('bdo')) and status in ('inquiry','application','underwriting'))
  with check ((select public.role_in('bdo')) and status in ('inquiry','application','underwriting'));
create policy documents_bdo_insert on public.documents for insert to authenticated with check ((select public.role_in('bdo')));

-- loan documents in storage follow the documents table
drop policy if exists "loan-docs read" on storage.objects;
drop policy if exists "loan-docs insert" on storage.objects;
drop policy if exists "loan-docs update" on storage.objects;
drop policy if exists "loan-docs delete" on storage.objects;
create policy "loan-docs read" on storage.objects for select to authenticated
  using (bucket_id = 'loan-docs' and (select public.role_in('admin','manager','editor','viewer','accountant','bdo')));
create policy "loan-docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'loan-docs' and (select public.role_in('admin','manager','editor','bdo')));
create policy "loan-docs update" on storage.objects for update to authenticated
  using (bucket_id = 'loan-docs' and (select public.role_in('admin','manager','editor')));
create policy "loan-docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'loan-docs' and (select public.role_in('admin','manager','editor')));

-- borrower logins: only full-read staff see them; admins, managers and editors manage them
drop policy if exists borrower_users_staff_read on public.borrower_users;
drop policy if exists borrower_users_staff_write on public.borrower_users;
drop policy if exists borrower_invites_staff_read on public.borrower_invites;
drop policy if exists borrower_invites_staff_write on public.borrower_invites;
create policy borrower_users_staff_read on public.borrower_users for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','accountant')));
create policy borrower_users_staff_write on public.borrower_users for all to authenticated
  using ((select public.role_in('admin','manager','editor'))) with check ((select public.role_in('admin','manager','editor')));
create policy borrower_invites_staff_read on public.borrower_invites for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','accountant')));
create policy borrower_invites_staff_write on public.borrower_invites for all to authenticated
  using ((select public.role_in('admin','manager','editor'))) with check ((select public.role_in('admin','manager','editor')));

-- ---------- business development pipeline ----------
create table if not exists public.prospects (
  id text primary key,
  name text not null,                     -- business (or person)
  contact text, email text, phone text, address text,
  sector text,                            -- service sector
  stage text not null default 'lead' check (stage in ('lead','contacted','intake','application','underwriting','approved','closed','nurture','declined','withdrawn')),
  source text,                            -- referral source
  product_id text references public.products(id),
  amount bigint,                          -- requested, cents
  purpose text,
  probability int check (probability between 0 and 100),
  expected_close date,
  next_step text, next_date date,
  owner uuid references auth.users(id) on delete set null,   -- BDO responsible
  owner_name text,
  borrower_id text references public.borrowers(id) on delete set null,
  loan_id text references public.loans(id) on delete set null,
  intake jsonb not null default '{}',     -- intake form answers
  lost_reason text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists prospects_stage on public.prospects (stage);

create table if not exists public.client_notes (
  id text primary key,
  prospect_id text references public.prospects(id) on delete cascade,
  borrower_id text references public.borrowers(id) on delete cascade,
  loan_id text references public.loans(id) on delete set null,
  date date not null default current_date,
  kind text not null default 'note' check (kind in ('note','call','meeting','email','site_visit','referral','ta')),
  body text not null,
  follow_up date,
  author uuid default auth.uid(),
  author_name text,
  created_at timestamptz not null default now(),
  check (prospect_id is not null or borrower_id is not null)
);
create index if not exists client_notes_prospect on public.client_notes (prospect_id);
create index if not exists client_notes_borrower on public.client_notes (borrower_id);

-- ---------- collections ----------
create table if not exists public.collection_actions (
  id text primary key,
  loan_id text not null references public.loans(id) on delete cascade,
  date date not null default current_date,
  kind text not null check (kind in ('call','text','email','letter','visit','promise','plan','notice','note')),
  contact text,                           -- who was reached
  outcome text check (outcome in ('reached','left_message','no_answer','wrong_number','promise','dispute','paid','other')),
  note text,
  promise_date date,
  promise_amount bigint,
  promise_status text check (promise_status in ('open','kept','broken','cancelled')),
  next_date date,
  author uuid default auth.uid(),
  author_name text,
  created_at timestamptz not null default now()
);
create index if not exists collection_actions_loan on public.collection_actions (loan_id);

-- ---------- cost of doing business ----------
create table if not exists public.cost_items (
  id text primary key,
  entity text not null references public.lenders(id),
  category text not null check (category in ('occupancy','technology','professional','insurance','marketing','travel','training','supplies','dev_services','contract_staff','other')),
  name text not null,
  annual bigint not null default 0,       -- cents per year
  lending_pct numeric not null default 100 check (lending_pct between 0 and 100),   -- share charged to the lending program
  start_date date, end_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Blind salaries: admins and managers see individual figures. Editors may enter a salary
-- but cannot read any back. Everyone else sees only totals through salary_totals().
create table if not exists public.salaries (
  id text primary key,
  entity text not null references public.lenders(id),
  position text not null,                 -- job title; a name is optional
  person text,
  annual bigint not null check (annual >= 0),           -- base salary, cents per year
  benefits_pct numeric not null default 0,              -- payroll taxes and benefits, % of salary
  fte numeric not null default 1 check (fte > 0 and fte <= 1.5),
  lending_pct numeric not null default 100 check (lending_pct between 0 and 100),
  start_date date, end_date date,
  notes text,
  entered_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Prorated, loaded and allocated personnel cost per entity for one calendar year.
create or replace function public.salary_totals(p_year int) returns jsonb
language sql stable security definer set search_path = public as $$
  with y as (select make_date(p_year,1,1) a, make_date(p_year,12,31) b),
  s as (
    select x.entity, x.annual, x.benefits_pct, x.fte, x.lending_pct,
      greatest(0, (least(coalesce(x.end_date, y.b), y.b) - greatest(coalesce(x.start_date, y.a), y.a) + 1))::numeric / (y.b - y.a + 1) as share
    from public.salaries x, y
  )
  select case when not (select public.role_in('admin','manager','editor','viewer')) then null else coalesce(jsonb_object_agg(entity, t), '{}'::jsonb) end
  from (
    select entity, jsonb_build_object(
      'positions', count(*) filter (where share > 0),
      'fte', round(sum(fte * share), 2),
      'salary', round(sum(annual * fte * share)),
      'loaded', round(sum(annual * fte * (1 + benefits_pct/100) * share)),
      'allocated', round(sum(annual * fte * (1 + benefits_pct/100) * lending_pct/100 * share))) t
    from s group by entity
  ) z
$$;
revoke all on function public.salary_totals(int) from public, anon;
grant execute on function public.salary_totals(int) to authenticated;

-- ---------- lender logins ----------
create table if not exists public.lender_invites (
  email text primary key,
  name text,
  capital_ids text[] not null default '{}',   -- capital sources this lender may see
  invited_by uuid default auth.uid(),
  invited_at timestamptz not null default now()
);
create table if not exists public.lender_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  name text,
  capital_ids text[] not null default '{}',
  created_at timestamptz not null default now()
);
-- Reports staff publish for lenders: aggregate portfolio figures only, no borrower names.
create table if not exists public.lender_reports (
  id text primary key,
  entity text not null references public.lenders(id),
  period text not null,                   -- e.g. 2026-11 (month-end) or 2026-Q4
  title text,
  data jsonb not null,
  published_at timestamptz not null default now(),
  published_by uuid default auth.uid(),
  unique (entity, period)
);

-- ---------- triggers, RLS for the new tables ----------
create trigger prospects_touch before update on public.prospects for each row execute function public.touch();
create trigger cost_items_touch before update on public.cost_items for each row execute function public.touch();
create trigger salaries_touch before update on public.salaries for each row execute function public.touch();

do $$
declare t text;
begin
  foreach t in array array['prospects','client_notes','collection_actions','cost_items','salaries','lender_invites','lender_users','lender_reports'] loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit()', t||'_audit', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- prospects: full-read staff read; admins, managers, editors and BDOs write
create policy prospects_read on public.prospects for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','accountant','bdo')));
create policy prospects_insert on public.prospects for insert to authenticated with check ((select public.role_in('admin','manager','editor','bdo')));
create policy prospects_update on public.prospects for update to authenticated using ((select public.role_in('admin','manager','editor','bdo'))) with check ((select public.role_in('admin','manager','editor','bdo')));
create policy prospects_delete on public.prospects for delete to authenticated using ((select public.role_in('admin','manager','editor','bdo')));

-- client notes: BDOs and collections add notes; authors can fix their own; admins/managers/editors any
create policy client_notes_read on public.client_notes for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','bdo','collections')));
create policy client_notes_insert on public.client_notes for insert to authenticated with check ((select public.role_in('admin','manager','editor','bdo','collections')));
create policy client_notes_update on public.client_notes for update to authenticated
  using ((select public.role_in('admin','manager','editor')) or (author = auth.uid() and (select public.role_in('bdo','collections'))))
  with check ((select public.role_in('admin','manager','editor')) or (author = auth.uid() and (select public.role_in('bdo','collections'))));
create policy client_notes_delete on public.client_notes for delete to authenticated
  using ((select public.role_in('admin','manager','editor')) or (author = auth.uid() and (select public.role_in('bdo','collections'))));

-- collections log
create policy collection_actions_read on public.collection_actions for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','accountant','collections')));
create policy collection_actions_insert on public.collection_actions for insert to authenticated with check ((select public.role_in('admin','manager','editor','collections')));
create policy collection_actions_update on public.collection_actions for update to authenticated using ((select public.role_in('admin','manager','editor','collections'))) with check ((select public.role_in('admin','manager','editor','collections')));
create policy collection_actions_delete on public.collection_actions for delete to authenticated using ((select public.role_in('admin','manager','editor')));

-- cost items: management writes; editors and viewers can read (not sensitive)
create policy cost_items_read on public.cost_items for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy cost_items_write on public.cost_items for all to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));

-- salaries: blind
create policy salaries_read on public.salaries for select to authenticated using ((select public.role_in('admin','manager')));
create policy salaries_insert on public.salaries for insert to authenticated with check ((select public.role_in('admin','manager','editor')));
create policy salaries_update on public.salaries for update to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));
create policy salaries_delete on public.salaries for delete to authenticated using ((select public.role_in('admin','manager')));

-- lender logins and reports
create policy lender_invites_read on public.lender_invites for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy lender_invites_write on public.lender_invites for all to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));
create policy lender_users_read on public.lender_users for select to authenticated using ((select public.role_in('admin','manager','editor','viewer')));
create policy lender_users_write on public.lender_users for all to authenticated using ((select public.role_in('admin','manager'))) with check ((select public.role_in('admin','manager')));
create policy lender_reports_read on public.lender_reports for select to authenticated using ((select public.role_in('admin','manager','editor','viewer','accountant')));
create policy lender_reports_write on public.lender_reports for all to authenticated using ((select public.role_in('admin','manager','editor'))) with check ((select public.role_in('admin','manager','editor')));

-- ---------- sign-up: staff invites, then borrower invites, then lender invites ----------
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
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- What a signed-in lender may see: their own capital records (no internal notes) and
-- the published reports for the books they invested in. Null for anyone else.
create or replace function public.lender_portal() returns jsonb
language sql stable security definer set search_path = public as $$
  with me as (select * from public.lender_users where user_id = auth.uid()),
  caps as (select c.* from public.capital c where c.id = any(coalesce((select capital_ids from me), '{}'))),
  ents as (select distinct entity from caps)
  select case when not exists (select 1 from me) then null else jsonb_build_object(
    'me', (select jsonb_build_object('email', email, 'name', name) from me),
    'capital', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'entity',entity,'name',name,'funder',funder,'type',type,'amount',amount,
                 'received',received,'rate',rate,'maturity',maturity,'repayment',repayment,'restriction',restriction,'status',status,'flows',flows)), '[]'::jsonb) from caps),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'entity',r.entity,'period',r.period,'title',r.title,'data',r.data,'published_at',r.published_at) order by r.period desc), '[]'::jsonb)
                from public.lender_reports r where r.entity in (select entity from ents)),
    'lenders', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'short',short)), '[]'::jsonb) from public.lenders)
  ) end
$$;
revoke all on function public.lender_portal() from public, anon;
grant execute on function public.lender_portal() to authenticated;

commit;
