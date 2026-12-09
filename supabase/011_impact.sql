-- AEV Loan Portal: impact reporting (run after 010_roles_pipeline.sql, which defines public.role_in()).
-- impact_profiles: one row per borrower (id = borrower id). Sector, location, ownership, voluntary owner demographics.
-- impact_checkins: dated impact snapshots per loan (intake, closing, annual, payoff, other): jobs, wages, revenue.
-- credit_scores: score history per borrower person. Restricted to admin, manager, editor and bdo.
-- Qualifying criteria, wage tiers and FTE rules live in settings key 'impact'.
-- None of this is returned by borrower_portal() or lender_portal().

create table if not exists public.impact_profiles (
  id text primary key references public.borrowers(id) on delete cascade,
  data jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.impact_checkins (
  id text primary key,
  loan_id text not null references public.loans(id) on delete cascade,
  borrower_id text references public.borrowers(id) on delete cascade,
  date date not null,
  kind text not null default 'annual' check (kind in ('intake','closing','annual','payoff','other')),
  data jsonb not null default '{}',     -- {jobs:[{category,tier|wage,ft,count,benefits,owner}], revenue, operating, projected1, projected3, leveraged, profile:{...overrides}, notes}
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists impact_checkins_loan on public.impact_checkins (loan_id);

create table if not exists public.credit_scores (
  id text primary key,
  borrower_id text not null references public.borrowers(id) on delete cascade,
  person text not null,                 -- owner or guarantor name
  date date not null,
  score int check (score is null or score between 300 and 900),   -- null = no score (credit invisible)
  model text,                           -- e.g. FICO 8, VantageScore 3.0
  source text,                          -- e.g. Underwriting pull (Experian), Annual soft pull, Borrower provided
  consent_date date not null,           -- signed authorization on file; no score without it
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists credit_scores_borrower on public.credit_scores (borrower_id);

create trigger impact_profiles_touch before update on public.impact_profiles for each row execute function public.touch();
create trigger impact_checkins_touch before update on public.impact_checkins for each row execute function public.touch();

do $$
declare t text;
begin
  foreach t in array array['impact_profiles','impact_checkins','credit_scores'] loop
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit()', t, t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Impact profile and check-ins: readable by staff who work with impact data (not accountant or collections).
create policy impact_profiles_read on public.impact_profiles for select to authenticated
  using ((select public.role_in('admin','manager','editor','viewer','bdo')));
create policy impact_profiles_write on public.impact_profiles for all to authenticated
  using ((select public.role_in('admin','manager','editor','bdo')))
  with check ((select public.role_in('admin','manager','editor','bdo')));

create policy impact_checkins_read on public.impact_checkins for select to authenticated
  using ((select public.role_in('admin','manager','editor','viewer','bdo')));
create policy impact_checkins_write on public.impact_checkins for all to authenticated
  using ((select public.role_in('admin','manager','editor','bdo')))
  with check ((select public.role_in('admin','manager','editor','bdo')));

-- Credit scores: admin, manager, editor and bdo only, read and write. Viewers, accountant, collections,
-- lenders and borrowers see nothing.
create policy credit_scores_rw on public.credit_scores for all to authenticated
  using ((select public.role_in('admin','manager','editor','bdo')))
  with check ((select public.role_in('admin','manager','editor','bdo')));

-- Settings key 'impact' (criteria, tiers): default settings policy already allows staff read, admin/editor write.
insert into public.settings(key, value) values ('impact', '{}'::jsonb) on conflict (key) do nothing;
