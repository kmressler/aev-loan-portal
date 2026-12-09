-- Loan documents: files in a private storage bucket, one row per file.
insert into storage.buckets (id, name, public, file_size_limit)
values ('loan-docs', 'loan-docs', false, 52428800)
on conflict (id) do nothing;

create table public.documents (
  id text primary key,
  loan_id text references public.loans(id) on delete set null,
  borrower_id text references public.borrowers(id) on delete set null,
  name text not null,
  path text not null unique,          -- path inside the loan-docs bucket
  kind text,                          -- agreement, note, security, guaranty, other
  size bigint,
  extracted jsonb,                    -- fields read from the document at upload
  text_excerpt text,                  -- first part of the text read from the document
  uploaded_by uuid default auth.uid(),
  uploaded_at timestamptz not null default now()
);
create index on public.documents (loan_id);
create index on public.documents (borrower_id);
create trigger documents_audit after insert or update or delete on public.documents for each row execute function public.audit();
alter table public.documents enable row level security;
create policy documents_read on public.documents for select to authenticated using ((select public.staff_role()) is not null);
create policy documents_insert on public.documents for insert to authenticated with check ((select public.staff_role()) in ('admin','editor'));
create policy documents_update on public.documents for update to authenticated using ((select public.staff_role()) in ('admin','editor')) with check ((select public.staff_role()) in ('admin','editor'));
create policy documents_delete on public.documents for delete to authenticated using ((select public.staff_role()) in ('admin','editor'));
revoke all on public.documents from anon;

create policy "loan-docs read" on storage.objects for select to authenticated
  using (bucket_id = 'loan-docs' and (select public.staff_role()) is not null);
create policy "loan-docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'loan-docs' and (select public.staff_role()) in ('admin','editor'));
create policy "loan-docs update" on storage.objects for update to authenticated
  using (bucket_id = 'loan-docs' and (select public.staff_role()) in ('admin','editor'));
create policy "loan-docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'loan-docs' and (select public.staff_role()) in ('admin','editor'));
