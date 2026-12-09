-- AEV Loan Portal: schema v1
-- Money is stored in integer cents. Dates are plain dates.
-- Access: only signed-in users listed in public.staff can read; editors/admins can write.

create table public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text,
  role text not null default 'viewer' check (role in ('admin','editor','viewer')),
  created_at timestamptz not null default now()
);

create or replace function public.staff_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.staff where user_id = auth.uid()
$$;
revoke all on function public.staff_role() from public, anon;
grant execute on function public.staff_role() to authenticated;

create table public.lenders (
  id text primary key,                 -- 'AEV' | 'AHE'
  name text not null,
  short text not null,
  address text,
  bank text,
  remit text
);

create table public.products (
  id text primary key,
  name text not null,
  min_amt numeric not null, max_amt numeric not null,
  min_term int not null, max_term int not null,
  rate_min numeric not null, rate_max numeric not null, rate_note text,
  fee_min_pct numeric not null, fee_max_pct numeric not null, fee_floor numeric not null default 0,
  uses text, collateral text
);

create table public.borrowers (
  id text primary key,
  name text not null,
  type text,
  contact text, email text, phone text, address text, notes text,
  created_at timestamptz not null default now()
);

create table public.loans (
  id text primary key,
  ref text not null unique,
  borrower_id text not null references public.borrowers(id),
  product_id text references public.products(id),
  lender text not null references public.lenders(id),        -- lender of record today
  orig_lender text not null references public.lenders(id),   -- who made the loan
  assignment text not null check (assignment in ('originated','pending','assigned','retained')),
  assigned_date date,
  status text not null check (status in ('inquiry','application','underwriting','approved','closing','active','paidoff','default','chargedoff')),
  amount bigint not null,              -- principal or commitment, cents
  first_advance bigint,
  rate numeric,                        -- percent
  fee bigint,
  closing_date date, interest_start date, maturity date,
  schedule jsonb not null default '{"type":"unknown"}',
  security text, purpose text,
  advances jsonb not null default '[]',   -- [{date, amount, note}]
  flags jsonb not null default '[]',      -- open items to confirm / policy exceptions
  checklist jsonb not null default '[]',  -- process steps
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.loans (borrower_id);

create table public.payments (
  id text primary key,
  loan_id text not null references public.loans(id) on delete cascade,
  date date not null,
  amount bigint not null check (amount > 0),
  method text, deposit_to text, note text,
  estimated boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index on public.payments (loan_id);

create table public.sessions (          -- development services sessions
  id text primary key,
  borrower_id text not null references public.borrowers(id) on delete cascade,
  loan_id text references public.loans(id) on delete set null,
  date date not null,
  participants text, topics text, follow_up text
);
create index on public.sessions (borrower_id);
create index on public.sessions (loan_id);

create table public.invoices (
  id text primary key,
  number text not null unique,
  loan_id text not null references public.loans(id) on delete cascade,
  sent date
);
create index on public.invoices (loan_id);

create table public.settings (
  key text primary key,
  value jsonb
);

-- audit trail of every change to financial tables
create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  table_name text not null,
  op text not null,
  row_id text,
  old_row jsonb,
  new_row jsonb
);
create index on public.audit_log (table_name, row_id);

create or replace function public.audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log(table_name, op, row_id, old_row, new_row)
  values (tg_table_name, tg_op,
          coalesce((case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null),
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return null;
end $$;

create or replace function public.touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;
create trigger loans_touch before update on public.loans for each row execute function public.touch();

do $$
declare t text;
begin
  foreach t in array array['lenders','products','borrowers','loans','payments','sessions','invoices','settings'] loop
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit()', t, t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I_read on public.%I for select to authenticated using ((select public.staff_role()) is not null)', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated with check ((select public.staff_role()) in (''admin'',''editor''))', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated using ((select public.staff_role()) in (''admin'',''editor'')) with check ((select public.staff_role()) in (''admin'',''editor''))', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated using ((select public.staff_role()) in (''admin'',''editor''))', t, t);
  end loop;
end $$;

alter table public.staff enable row level security;
create policy staff_read on public.staff for select to authenticated using ((select public.staff_role()) is not null);
create policy staff_admin on public.staff for all to authenticated
  using ((select public.staff_role()) = 'admin') with check ((select public.staff_role()) = 'admin');

alter table public.audit_log enable row level security;
create policy audit_read on public.audit_log for select to authenticated using ((select public.staff_role()) = 'admin');

revoke all on all tables in schema public from anon;
