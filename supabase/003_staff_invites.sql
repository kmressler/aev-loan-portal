-- Pre-approved staff: when someone with a listed email signs up or accepts an invite, they get that role.
create table public.staff_invites (
  email text primary key,
  role text not null check (role in ('admin','editor','viewer')),
  full_name text
);
alter table public.staff_invites enable row level security;
create policy invites_admin on public.staff_invites for all to authenticated
  using ((select public.staff_role()) = 'admin') with check ((select public.staff_role()) = 'admin');
revoke all on public.staff_invites from anon;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.staff(user_id, email, full_name, role)
  select new.id, new.email, i.full_name, i.role from public.staff_invites i where lower(i.email) = lower(new.email)
  on conflict (user_id) do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

insert into public.staff_invites(email, role, full_name) values ('admin@example.org','admin','First Admin');  -- put the real first admin here when running; do not commit it
