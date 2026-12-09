-- Borrower logins. A borrower account is linked to exactly one borrower record.
-- Borrowers get NO direct access to any table. They read their data only through
-- borrower_portal(), which returns their own loans with internal notes and flags removed.

create table if not exists public.borrower_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  borrower_id text not null references public.borrowers(id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.borrower_invites (
  email text primary key,
  borrower_id text not null references public.borrowers(id) on delete cascade,
  invited_by uuid default auth.uid(),
  invited_at timestamptz not null default now()
);
alter table public.borrower_users enable row level security;
alter table public.borrower_invites enable row level security;
create policy borrower_users_staff_read on public.borrower_users for select to authenticated using ((select public.staff_role()) is not null);
create policy borrower_users_staff_write on public.borrower_users for all to authenticated
  using ((select public.staff_role()) in ('admin','editor')) with check ((select public.staff_role()) in ('admin','editor'));
create policy borrower_invites_staff_read on public.borrower_invites for select to authenticated using ((select public.staff_role()) is not null);
create policy borrower_invites_staff_write on public.borrower_invites for all to authenticated
  using ((select public.staff_role()) in ('admin','editor')) with check ((select public.staff_role()) in ('admin','editor'));
revoke all on public.borrower_users, public.borrower_invites from anon;
create trigger borrower_users_audit after insert or update or delete on public.borrower_users for each row execute function public.audit();
create trigger borrower_invites_audit after insert or update or delete on public.borrower_invites for each row execute function public.audit();

-- New sign-ups: staff invites become staff; borrower invites become borrower accounts.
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
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- What a signed-in borrower may see. Returns null for anyone without a borrower account.
create or replace function public.borrower_portal() returns jsonb
language sql stable security definer set search_path = public as $$
  with me as (select borrower_id from public.borrower_users where user_id = auth.uid()),
  ml as (select * from public.loans where borrower_id in (select borrower_id from me)
           and status in ('approved','closing','active','paidoff','default','chargedoff'))
  select case when not exists (select 1 from me) then null else jsonb_build_object(
    'borrowers', (select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'contact',b.contact,'email',b.email,
                   'billing_email',b.billing_email,'phone',b.phone,'address',b.address)),'[]'::jsonb)
                  from public.borrowers b where b.id in (select borrower_id from me)),
    'loans', (select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'ref',l.ref,'borrower_id',l.borrower_id,'product_id',l.product_id,
                   'lender',l.lender,'orig_lender',l.orig_lender,'assignment',l.assignment,'status',l.status,'amount',l.amount,
                   'first_advance',l.first_advance,'rate',l.rate,'fee',l.fee,'closing_date',l.closing_date,'interest_start',l.interest_start,
                   'maturity',l.maturity,'schedule',l.schedule,'security',l.security,'purpose',l.purpose,
                   'advances',(select coalesce(jsonb_agg(jsonb_build_object('date',a->'date','amount',a->'amount')),'[]'::jsonb) from jsonb_array_elements(l.advances) a))),'[]'::jsonb)
              from ml l),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'loan_id',p.loan_id,'date',p.date,'amount',p.amount,'method',p.method) order by p.date),'[]'::jsonb)
                 from public.payments p where p.loan_id in (select id from ml)),
    'invoices', (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'number',i.number,'loan_id',i.loan_id,'due',i.due,'amount',i.amount,'sent',i.sent)),'[]'::jsonb)
                 from public.invoices i where i.loan_id in (select id from ml)),
    'lenders', (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'short',x.short,'address',x.address,'remit',x.remit)),'[]'::jsonb) from public.lenders x),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name)),'[]'::jsonb) from public.products x)
  ) end
$$;
revoke all on function public.borrower_portal() from public, anon;
grant execute on function public.borrower_portal() to authenticated;
