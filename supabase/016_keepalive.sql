-- 016: tiny read-only function the scheduled keep-alive calls through the REST API,
-- so the free-plan project sees real app traffic. Returns only the server time; reads no data.
-- Applied to production Dec 21, 2026. Drop it once the keep-alive is retired:
--   drop function if exists public.keepalive();
create or replace function public.keepalive()
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$ select now() $$;
revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;
