-- Monthly statements: record what was sent, to whom, and billing contacts
alter table public.invoices
  add column if not exists due date,
  add column if not exists amount bigint,
  add column if not exists sent_to text,
  add column if not exists method text;
alter table public.borrowers add column if not exists billing_email text;
