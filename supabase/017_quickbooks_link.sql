-- 017: direct QuickBooks Online link (used by the "quickbooks" edge function).
--
--   qb_connections  one QuickBooks company per lender (AEV, AHE). Holds the encrypted sign-in tokens.
--                   No browser role can read or write it; only the edge function (service role) can.
--   qb_auth_states  one-time codes that tie a "Connect" click to the person who clicked it.
--   qb_posts        one row per journal entry sent to QuickBooks. The unique key is what stops a payment
--                   or advance from being posted twice. Accounting roles can read it; nobody can edit it by hand.
--
-- Safe to run before the feature is used: nothing changes in existing tables.

begin;

create table public.qb_connections (
  lender text primary key references public.lenders(id),
  env text not null check (env in ('production','sandbox')),
  realm_id text not null,
  company_name text,
  status text not null default 'connected' check (status in ('connected','expired')),
  access_enc text not null,                 -- AES-GCM, key derived from the Intuit client secret
  refresh_enc text not null,
  access_expires timestamptz not null,
  refresh_expires timestamptz,
  lock_until timestamptz,                   -- one token refresh at a time
  last_error text,
  connected_by text,
  connected_at timestamptz not null default now(),
  unique (env, realm_id)                    -- AEV and AHE can never share a company by mistake
);

create table public.qb_auth_states (
  state_hash text primary key,
  user_id uuid not null,
  lender text not null references public.lenders(id),
  expires_at timestamptz not null
);

create table public.qb_posts (
  id bigint generated always as identity primary key,
  env text not null check (env in ('production','sandbox')),
  key text not null,                        -- pay:<payment id> or adv:<loan id>:<date>:<cents>:<n>
  kind text not null check (kind in ('payment','advance')),
  loan_id text not null,                    -- no foreign keys: this record must outlive edits and deletions
  payment_id text,
  lender text not null references public.lenders(id),
  realm_id text not null,
  status text not null check (status in ('pending','posted','failed','removed')),
  doc_number text not null,
  request_id text not null,                 -- Intuit request id: resending it cannot create a second entry
  entry jsonb not null,                     -- { date, amount, lines: { cash, interest, ... } } in cents, as posted
  body jsonb,                               -- the exact journal entry sent
  qb_id text,
  sync_token text,
  bank_status text check (bank_status in ('cleared','reconciled')),
  checked_at timestamptz,
  error text,
  posted_by text,
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (env, key)
);
create index on public.qb_posts (loan_id);

create trigger qb_posts_touch before update on public.qb_posts for each row execute function public.touch();
create trigger qb_posts_audit after insert or update or delete on public.qb_posts for each row execute function public.audit();
-- qb_connections is deliberately not audited: the audit log would keep copies of the encrypted tokens.

alter table public.qb_connections enable row level security;
alter table public.qb_auth_states enable row level security;
alter table public.qb_posts enable row level security;

revoke all on public.qb_connections, public.qb_auth_states, public.qb_posts from public, anon, authenticated;
grant select on public.qb_posts to authenticated;
create policy qb_posts_read on public.qb_posts for select to authenticated
  using ((select public.role_in('admin','manager','editor','viewer','accountant')));

commit;
