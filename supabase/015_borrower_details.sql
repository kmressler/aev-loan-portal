-- AEV Loan Portal: fuller borrower records (Dec 12, 2026).
-- Legal name and entity as signed, mailing address, website, what the business does,
-- the people on the loan (signers, guarantors, owners, contacts) and which documents the details came from.
-- Independent of 013 and 014. Run BEFORE deploying the matching index.html, because the app writes these columns.
-- No SSNs or other personal tax IDs go in these fields.

alter table public.borrowers add column if not exists legal_name text;
alter table public.borrowers add column if not exists entity_type text;      -- e.g. 'Pennsylvania limited liability company'
alter table public.borrowers add column if not exists mailing_address text;
alter table public.borrowers add column if not exists website text;
alter table public.borrowers add column if not exists description text;
alter table public.borrowers add column if not exists people jsonb not null default '[]';   -- [{name, role, contact, address}]
alter table public.borrowers add column if not exists sources text;
