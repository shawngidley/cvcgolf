-- ============================================================================
-- CVC Fantasy Golf - 2027-02-lockdown.sql
--
-- STEP 2 of 3. Run ONLY AFTER:
--   * 2027-01-auth-setup.sql has run,
--   * scripts/create-auth-users.js has created every login account,
--   * the NEW site is deployed and you have logged in with it.
--
-- This file CLOSES the database. The OLD site stops working the moment it runs
-- (that is the point). It:
--   1. refuses to run if any player has no login account yet
--   2. drops EVERY existing policy on EVERY public table (looping through
--      pg_policies, not a typed list) and enables RLS on every public table
--   3. removes all browser (anon / authenticated) grants, then grants back only
--      what each table needs
--   4. creates new policies for logged-in users only
--   5. makes future tables/functions start closed
--   6. ends with a check that must return ZERO rows
--
-- QUICK UNDO: run supabase/rollback-lockdown.sql (restores the old open
-- policies and grants). Take the snapshot in supabase/snapshot-current-state.sql
-- first so you also have your real grants on file.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 0. Safety checks - stop before locking everyone out
-- ----------------------------------------------------------------------------
do $$
declare
  v_missing integer;
begin
  if to_regprocedure('public.save_lineup(integer,integer[],integer)') is null
     or to_regprocedure('public.is_commissioner()') is null
     or to_regclass('public.playoff_field') is null then
    raise exception 'Lockdown stopped: run 2027-01-auth-setup.sql first.';
  end if;

  select count(*) into v_missing from public.players where auth_user_id is null;
  if v_missing > 0 then
    raise exception 'Lockdown stopped: % player(s) have no login account yet. Run scripts/create-auth-users.js first.', v_missing;
  end if;

  if not exists (select 1 from public.players where is_commissioner and not coalesce(is_guest, false)) then
    raise exception 'Lockdown stopped: no commissioner exists, so nobody could edit data afterwards.';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 1. Drop EVERY policy on EVERY public table. Old open policies ("Full access",
--    "Public read", ...) would otherwise still apply on top of the new ones.
-- ----------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in select schemaname, tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 2. Row level security ON for every table in public
-- ----------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in select schemaname, tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I.%I enable row level security', r.schemaname, r.tablename);
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 3. Remove every browser grant, then grant back only what is needed.
--    (Policies decide WHICH rows; grants decide whether a role may touch the
--    table at all. Both must allow it.)
-- ----------------------------------------------------------------------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

-- Netlify functions / account script use the service role.
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- anon: the login dropdown function, nothing else.
grant usage on schema public to anon, authenticated;
grant execute on function public.get_login_names() to anon, authenticated;

-- Logged-in users may run these (RLS policies and the pages call them).
grant execute on function public.current_player_id()                            to authenticated;
grant execute on function public.current_player_is_guest()                      to authenticated;
grant execute on function public.is_commissioner()                              to authenticated;
grant execute on function public.get_my_profile()                               to authenticated;
grant execute on function public.complete_password_change()                     to authenticated;
grant execute on function public.tournament_is_locked(integer)                  to authenticated;
grant execute on function public.golfer_usage_counts(integer, integer, integer) to authenticated;
grant execute on function public.save_lineup(integer, integer[], integer)       to authenticated;
grant execute on function public.admin_save_lineup(integer, integer, integer[], integer) to authenticated;

-- League data: any logged-in user may read.
grant select on
  public.tournaments, public.golfers, public.results, public.golfer_earnings,
  public.weekly_scores, public.standings, public.golfer_usage, public.entry_fees,
  public.weekly_bonuses, public.playoff_results, public.playoff_field
to authenticated;

-- Lineups + tiebreakers: readable (policy narrows to owner / commissioner /
-- after lock). NO insert/update/delete for browsers - writes only happen
-- through save_lineup() / admin_save_lineup().
grant select on public.lineups, public.playoff_lineups to authenticated;

-- Commissioner-only writes (policies below enforce is_commissioner()).
grant insert, update, delete on
  public.tournaments, public.golfers, public.results, public.golfer_earnings,
  public.weekly_scores, public.standings, public.golfer_usage, public.entry_fees,
  public.weekly_bonuses, public.playoff_results, public.playoff_field
to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- player_preferences: only the owner (policy), select + insert + update.
grant select, insert, update on public.player_preferences to authenticated;

-- players: COLUMN-level. password, email, auth_user_id, must_change_password are
-- not readable by any browser. No insert/update/delete for anyone but the
-- service role, so nobody can change their own is_commissioner, is_guest or
-- auth_user_id.
grant select (id, name, is_commissioner, is_guest, created_at) on public.players to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Policies (logged-in users only; anon gets none)
-- ----------------------------------------------------------------------------

-- players: any logged-in user may read the allowed columns.
create policy players_read on public.players for select to authenticated using (true);

-- League data: read by everyone logged in, written by the commissioner only.
do $$
declare
  t text;
begin
  foreach t in array array[
    'tournaments','golfers','results','golfer_earnings','weekly_scores',
    'standings','golfer_usage','entry_fees','weekly_bonuses','playoff_results','playoff_field']
  loop
    execute format('create policy %I on public.%I for select to authenticated using (true)',
                   t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_commissioner())',
                   t || '_commissioner_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_commissioner()) with check (public.is_commissioner())',
                   t || '_commissioner_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.is_commissioner())',
                   t || '_commissioner_delete', t);
  end loop;
end $$;

-- lineups / playoff_lineups: the owner and commissioners any time; everyone else
-- only once that tournament is locked (picks_locked, is_complete or first tee
-- time passed - public.tournament_is_locked()). No write policies at all.
create policy lineups_read on public.lineups for select to authenticated
  using (player_id = public.current_player_id()
         or public.is_commissioner()
         or public.tournament_is_locked(tournament_id));

create policy playoff_lineups_read on public.playoff_lineups for select to authenticated
  using (player_id = public.current_player_id()
         or public.is_commissioner()
         or public.tournament_is_locked(tournament_id));

-- player_preferences (phone numbers!): that owner only. Guests cannot write.
create policy player_preferences_owner_read on public.player_preferences for select to authenticated
  using (player_id = public.current_player_id());
create policy player_preferences_owner_insert on public.player_preferences for insert to authenticated
  with check (player_id = public.current_player_id() and not public.current_player_is_guest());
create policy player_preferences_owner_update on public.player_preferences for update to authenticated
  using (player_id = public.current_player_id() and not public.current_player_is_guest())
  with check (player_id = public.current_player_id() and not public.current_player_is_guest());

-- ----------------------------------------------------------------------------
-- 5. Future tables and functions start CLOSED to anon and authenticated.
--    (Supabase's default is "open"; that is how this site got here.)
--    Every new table must be given RLS + explicit grants + policies on purpose.
-- ----------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;

-- Tables/functions created by Supabase's own admin role (not the SQL editor).
-- Not every project lets this role be altered, so a failure here is not fatal.
do $$
begin
  begin
    alter default privileges for role supabase_admin in schema public revoke all on tables    from anon, authenticated;
    alter default privileges for role supabase_admin in schema public revoke all on sequences from anon, authenticated;
    alter default privileges for role supabase_admin in schema public revoke all on functions from anon, authenticated;
  exception when others then
    raise notice 'Could not change supabase_admin default privileges (%). Not fatal.', sqlerrm;
  end;
end $$;

-- NOTE: a new table also needs RLS switched on by hand (alter table ... enable
-- row level security) plus explicit grants and policies. Nothing is automatic.

commit;

-- ============================================================================
-- 6. FINAL CHECK. This must return ZERO ROWS.
--    Any row below is a problem; the "problem" column says which list it is.
--      * table without RLS
--      * policy that applies to anon or public
--      * table anon can still access
--      * (extra) function anon can still run, other than get_login_names()
-- ============================================================================
select 'table without RLS' as problem, c.relname::text as object, null::text as detail
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity

union all

select 'policy applies to anon/public', p.tablename::text || '.' || p.policyname::text, array_to_string(p.roles, ',')
from pg_policies p
where p.schemaname = 'public' and p.roles && array['public', 'anon']::name[]

union all

select 'anon can still access table', c.relname::text,
       'table privilege: ' || has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')::text
         || ', column privilege: ' || has_any_column_privilege('anon', c.oid, 'select,insert,update,references')::text
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
       or has_any_column_privilege('anon', c.oid, 'select,insert,update,references'))

union all

select 'anon can still run function', p.oid::regprocedure::text, null
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname <> 'get_login_names'
  and has_function_privilege('anon', p.oid, 'execute');
