-- The cloud worker's own schema in First Ballot's Supabase (CLOUD.md). Its raw tables (games,
-- weekly scores, crawl queue) live here, apart from `public` (First Ballot) and `sleeper_rank` (the
-- serving copy, written by the `sleeper_rank` role through the cloud sync).
--
-- The role logs in only once a password is set, on the Mac by scripts/worker-credentials.js, so
-- the password never appears in SQL, chat or logs. Idempotent.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'sleeper_worker') then
    create role sleeper_worker login;
  end if;
end $$;
-- Supabase's admin role is not a superuser: it must be a member to create the role's schema (as
-- for sleeper_rank).
grant sleeper_worker to postgres;
create schema if not exists sleeper_worker authorization sleeper_worker;
alter role sleeper_worker set search_path = sleeper_worker;
-- Ranking reads the whole history; keep a bound so a runaway query cannot hold the database.
alter role sleeper_worker set statement_timeout = '15min';
alter role sleeper_worker set idle_in_transaction_session_timeout = '5min';
revoke all on schema sleeper_worker from public;
