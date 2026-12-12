-- 013: impact investments (convertible notes, SAFEs, equity), loan participations,
-- pledge collateral, donation links, and documents that attach to any record.
-- Run after 010 (uses public.role_in). Safe to re-run.

-- ---------- investments: notes and equity held by the Catalytic Fund (not loans) ----------
create table if not exists public.investments (
  id text primary key,
  entity text not null references public.lenders(id),          -- whose books (AHE today)
  fund text not null default 'Catalytic Fund',
  company text not null,                                        -- investee name
  borrower_id text references public.borrowers(id) on delete set null,  -- set when the company also borrows (H2O), for concentration
  type text not null check (type in ('convertible_note','note','safe','equity','other')),
  series text, note_number text,
  principal bigint not null default 0,                          -- cents, amount invested
  rate numeric not null default 0,                              -- percent a year; 0 for SAFEs and equity
  day_count text not null default 'act365' check (day_count in ('act365','30360','none')),
  interest_terms text,                                          -- e.g. 'Paid at maturity or converted'
  issue_date date,
  maturity date,
  valuation_cap bigint,                                         -- cents
  discount_pct numeric,                                         -- e.g. 20 for an 80% conversion price
  qualified_financing bigint,                                   -- cents, round size that triggers conversion
  ranking text,                                                 -- pari passu, subordinated (intercreditor), etc.
  status text not null default 'outstanding' check (status in ('outstanding','extended','converted','repaid','written_off')),
  units text,                                                   -- what was received on conversion
  fair_value bigint, fair_value_date date,                      -- latest mark, cents
  impact text, notes text,
  flags jsonb not null default '[]',                            -- [{kind, text, resolved}]
  events jsonb not null default '[]',                           -- [{date, kind:'fund'|'interest'|'repay'|'extend'|'convert'|'mark'|'writedown', amount, note}]
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists investments_borrower on public.investments (borrower_id);

-- ---------- pledges and other collateral held against a loan (BVAA's assigned pledges) ----------
create table if not exists public.loan_collateral (
  id text primary key,
  loan_id text not null references public.loans(id) on delete cascade,
  kind text not null default 'pledge' check (kind in ('pledge','receivable','other')),
  donor text,                                                   -- pledgor or obligor
  amount bigint not null default 0,                             -- cents, total pledged
  expected jsonb not null default '[]',                         -- [{date, amount}]
  received jsonb not null default '[]',                         -- [{date, amount, note}]
  status text not null default 'expected' check (status in ('expected','partly','collected','released','written_off')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists loan_collateral_loan on public.loan_collateral (loan_id);

-- ---------- loans: participations ----------
alter table public.loans add column if not exists kind text not null default 'loan';
do $$ begin
  alter table public.loans add constraint loans_kind_check check (kind in ('loan','participation'));
exception when duplicate_object then null; end $$;
alter table public.loans add column if not exists lead_lender text;     -- e.g. CCEDC / PA Catalyst Loan Fund
alter table public.loans add column if not exists servicer text;
alter table public.loans add column if not exists share_pct numeric;    -- our share of the lead loan, percent
alter table public.loans add column if not exists lead_amount bigint;   -- whole loan, cents
alter table public.loans add column if not exists remit_days int;       -- servicer must remit within N business days

-- ---------- capital: donations linked to what they fund ----------
alter table public.capital add column if not exists release_condition text;   -- when a restriction lifts
alter table public.capital add column if not exists ops_amount bigint;        -- cents of the gift for operations
alter table public.capital add column if not exists investment_id text references public.investments(id) on delete set null;

-- ---------- documents: attach to investments and capital, tag drafts ----------
alter table public.documents add column if not exists investment_id text references public.investments(id) on delete set null;
alter table public.documents add column if not exists capital_id text references public.capital(id) on delete set null;
alter table public.documents add column if not exists status text;
do $$ begin
  alter table public.documents add constraint documents_status_check check (status is null or status in ('executed','draft','reference'));
exception when duplicate_object then null; end $$;
create index if not exists documents_investment on public.documents (investment_id);

-- ---------- triggers and access ----------
do $$
declare t text;
begin
  foreach t in array array['investments','loan_collateral'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch()', t, t);
    execute format('drop trigger if exists %I_audit on public.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit()', t, t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format('drop policy if exists %I on public.%I', t||'_insert', t);
    execute format('drop policy if exists %I on public.%I', t||'_update', t);
    execute format('drop policy if exists %I on public.%I', t||'_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.role_in(''admin'',''manager'',''editor'',''viewer'',''accountant'')))', t||'_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.role_in(''admin'',''manager'',''editor'')))', t||'_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.role_in(''admin'',''manager'',''editor''))) with check ((select public.role_in(''admin'',''manager'',''editor'')))', t||'_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.role_in(''admin'',''manager'',''editor'')))', t||'_delete', t);
  end loop;
end $$;
revoke all on public.investments, public.loan_collateral from anon;
