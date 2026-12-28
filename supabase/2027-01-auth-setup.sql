-- ============================================================================
-- CVC Fantasy Golf - 2027-01-auth-setup.sql
--
-- STEP 1 of 3 (run BEFORE deploying the new site).
-- ADDITIVE ONLY: adds columns, a table, and functions. It does not drop any
-- policy, does not change any existing table's access, and does not touch the
-- players.password column. The currently-live (old) site keeps working after
-- this file runs.
--
-- Two small exceptions to "pure add", both requested explicitly:
--   * tournaments: the UNIQUE(week_number) rule is replaced by
--     UNIQUE(season, week_number)
--   * weekly_bonuses.bonus_amount changes from integer to numeric(10,2)
--
-- Safe to run more than once.
-- Run this in the Supabase SQL Editor. It runs as one transaction: if anything
-- fails, nothing is applied.
--
-- UNDO: see the launch checklist ("Undo" for step 3). Short version: drop the
-- new functions/table/columns listed at the bottom of this file.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. players: link to Supabase Auth + first-login password change flag
-- ----------------------------------------------------------------------------
alter table public.players add column if not exists auth_user_id uuid;
alter table public.players add column if not exists must_change_password boolean not null default false;

-- One login account per player, and one player per login account.
create unique index if not exists players_auth_user_id_key
  on public.players (auth_user_id) where auth_user_id is not null;

-- ----------------------------------------------------------------------------
-- 2. tournaments: season column (existing rows = 2026)
-- ----------------------------------------------------------------------------
alter table public.tournaments add column if not exists season integer;
update public.tournaments set season = 2026 where season is null;
alter table public.tournaments alter column season set not null;

-- Replace UNIQUE(week_number) with UNIQUE(season, week_number).
alter table public.tournaments drop constraint if exists tournaments_week_number_key;
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'tournaments_season_week_number_key'
                   and conrelid = 'public.tournaments'::regclass) then
    alter table public.tournaments
      add constraint tournaments_season_week_number_key unique (season, week_number);
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 3. weekly_bonuses.bonus_amount: integer -> numeric(10,2) so ties can split
--    unevenly (e.g. $333.33)
-- ----------------------------------------------------------------------------
alter table public.weekly_bonuses alter column bonus_amount type numeric(10,2);

-- ----------------------------------------------------------------------------
-- 4. lineups: stop the same golfer appearing twice in one lineup.
--    Only added if no duplicates exist today (run
--    supabase/check-duplicate-lineups.sql first to see them). If duplicates
--    exist this block SKIPS the rule and prints a notice - it never fails the
--    whole file. save_lineup() blocks duplicates either way.
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_constraint
             where conname = 'lineups_player_tournament_golfer_key'
               and conrelid = 'public.lineups'::regclass) then
    null; -- already there
  elsif exists (select 1 from public.lineups
                group by player_id, tournament_id, golfer_id
                having count(*) > 1) then
    raise notice 'SKIPPED unique(player_id, tournament_id, golfer_id) on lineups: duplicate golfers exist in at least one lineup. Run supabase/check-duplicate-lineups.sql, fix them, then re-run this file.';
  else
    alter table public.lineups
      add constraint lineups_player_tournament_golfer_key
      unique (player_id, tournament_id, golfer_id);
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 5. playoff_field: who is still alive in the playoffs, per season.
--    Commissioner-editable (policies come in file 2). An owner is alive for a
--    playoff week when last_week_alive >= that week's number.
--    Example: Dave Sutton was eliminated after week 25  ->  last_week_alive = 25
--             a finalist who plays all the way           ->  last_week_alive = 27
--    RLS is ON from the moment the table exists, with NO policies and NO
--    browser grants, so only the service role / the functions below can touch
--    it until file 2 runs.
-- ----------------------------------------------------------------------------
create table if not exists public.playoff_field (
  season          integer not null,
  player_id       integer not null references public.players (id) on delete cascade,
  last_week_alive integer not null check (last_week_alive between 22 and 27),
  primary key (season, player_id)
);
alter table public.playoff_field enable row level security;
revoke all on public.playoff_field from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. Identity helpers. They read the REAL login session (auth.uid()), never a
--    value sent by the browser. SECURITY DEFINER so they work even when the
--    players table is locked down; search_path is fixed so they can't be
--    hijacked.
-- ----------------------------------------------------------------------------
create or replace function public.current_player_id()
returns integer
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p.id from public.players p where p.auth_user_id = auth.uid() limit 1;
$$;

create or replace function public.current_player_is_guest()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce((select coalesce(p.is_guest, false)
                   from public.players p where p.auth_user_id = auth.uid() limit 1), false);
$$;

-- Guests are never commissioners, even if the flag were set by mistake.
create or replace function public.is_commissioner()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce((select coalesce(p.is_commissioner, false) and not coalesce(p.is_guest, false)
                   from public.players p where p.auth_user_id = auth.uid() limit 1), false);
$$;

-- The logged-in player's own profile (the only way the browser learns
-- must_change_password).
create or replace function public.get_my_profile()
returns table (id integer, name text, is_commissioner boolean, is_guest boolean, must_change_password boolean)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p.id, p.name, coalesce(p.is_commissioner, false) and not coalesce(p.is_guest, false),
         coalesce(p.is_guest, false), p.must_change_password
  from public.players p
  where p.auth_user_id = auth.uid()
  limit 1;
$$;

-- Called by the browser right after a successful password change.
create or replace function public.complete_password_change()
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
  update public.players set must_change_password = false where auth_user_id = auth.uid();
$$;

-- The login dropdown. The ONLY thing the not-logged-in (anon) role may call.
-- Exposes id, name and is_guest and nothing else.
create or replace function public.get_login_names()
returns table (id integer, name text, is_guest boolean)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p.id, p.name, coalesce(p.is_guest, false) from public.players p order by p.name;
$$;

-- ----------------------------------------------------------------------------
-- 7. Lock test. ONE definition of "locked", used for saving lineups AND for
--    deciding when other owners' picks become visible:
--      picks_locked  OR  is_complete  OR  first_tee_time has passed
--    (database clock). If a tournament has no first_tee_time yet, midnight ET
--    on its start_date is used, as the old site did. Unknown tournament =
--    locked (fails closed).
-- ----------------------------------------------------------------------------
create or replace function public.tournament_is_locked(p_tournament_id integer)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select coalesce(t.picks_locked, false)
         or coalesce(t.is_complete, false)
         or now() >= coalesce(t.first_tee_time, t.start_date::timestamp at time zone 'America/New_York')
     from public.tournaments t where t.id = p_tournament_id),
    true);
$$;

-- ----------------------------------------------------------------------------
-- 8. Usage counting. ONE core function feeds the Lineup page, the Usage page
--    and the save check, so they can never disagree.
--
--    Counts a player's lineups in the given SEASON only, skipping the
--    tournament being edited (so the lineup being replaced never counts).
--      2026 seasons : counted the way the old site did - a golfer in a
--                     COMPLETED week only counts if he started (has a
--                     golfer_earnings row). Unchanged on purpose.
--      2027+        : rule 4f - EVERY golfer in a lineup counts, even if he
--                     withdrew or never played.
--    Tiebreaker golfers (playoff_lineups) never count.
-- ----------------------------------------------------------------------------
create or replace function public._usage_counts(
  p_player_id integer,
  p_season integer,
  p_exclude_tournament_id integer,
  p_locked_only boolean default false)
returns table (golfer_id integer, times_used integer, major_uses integer)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select l.golfer_id,
         count(*)::integer,
         (count(*) filter (where t.is_major))::integer
  from public.lineups l
  join public.tournaments t on t.id = l.tournament_id
  where l.player_id = p_player_id
    and t.season = p_season
    and (p_exclude_tournament_id is null or l.tournament_id <> p_exclude_tournament_id)
    and (not p_locked_only or public.tournament_is_locked(t.id))
    and ( t.season >= 2027
          or not ( coalesce(t.is_complete, false)
                   and not exists (select 1 from public.golfer_earnings ge
                                   where ge.golfer_id = l.golfer_id
                                     and ge.tournament_id = l.tournament_id) ) )
  group by l.golfer_id;
$$;

-- What the pages call. Adds only the "who may see what" rule: you see your own
-- usage any time (commissioners see anyone's); everyone else's usage only
-- counts tournaments that have locked.
--   p_season null  -> season of the current tournament (else the latest season)
create or replace function public.golfer_usage_counts(
  p_player_id integer,
  p_season integer default null,
  p_exclude_tournament_id integer default null)
returns table (golfer_id integer, times_used integer, major_uses integer)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_me integer := public.current_player_id();
  v_season integer;
  v_see_all boolean;
begin
  if v_me is null then
    raise exception 'You must be logged in.';
  end if;
  v_season := coalesce(
    p_season,
    (select t.season from public.tournaments t where t.is_current limit 1),
    (select max(t.season) from public.tournaments t));
  v_see_all := (p_player_id = v_me) or public.is_commissioner();
  return query
    select u.golfer_id, u.times_used, u.major_uses
    from public._usage_counts(p_player_id, v_season, p_exclude_tournament_id, not v_see_all) u;
end;
$$;

-- ----------------------------------------------------------------------------
-- 9. The one place a lineup is written. Everything is checked first; the old
--    lineup is only deleted once every check has passed, and the whole call is
--    a single transaction, so a failure leaves the old lineup exactly as it was.
--
--    p_is_admin = true (commissioner tool): skips the lock and playoff-field
--    checks; STILL enforces golfer count, duplicates, salary cap and usage
--    limits. An EMPTY list from the admin tool clears that lineup.
-- ----------------------------------------------------------------------------
create or replace function public._write_lineup(
  p_player_id integer,
  p_tournament_id integer,
  p_golfer_ids integer[],
  p_tiebreaker_golfer_id integer,
  p_is_admin boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  t public.tournaments%rowtype;
  v_expected integer;
  v_cap integer;
  v_n integer;
  v_total integer;
  v_is_playoff boolean;
  v_alive integer;
  v_errors text[] := '{}';
  r record;
  v_max integer;
  v_tb_uses integer;
  v_tb_name text;
  i integer;
begin
  select * into t from public.tournaments where id = p_tournament_id;
  if not found then
    raise exception 'That tournament could not be found.';
  end if;

  -- One save at a time per owner (prevents two quick taps double-counting usage).
  perform 1 from public.players where id = p_player_id for update;
  if not found then
    raise exception 'That player could not be found.';
  end if;

  v_expected  := case when t.week_number = 27 then 4 else 5 end;
  v_cap       := case when t.week_number = 27 then 80 else 100 end;
  v_is_playoff := t.week_number between 22 and 27;

  -- Lock (owners only). Uses the database clock.
  if not p_is_admin and public.tournament_is_locked(t.id) then
    if coalesce(t.is_complete, false) then
      raise exception 'Picks are closed: % is already complete.', t.name;
    elsif coalesce(t.picks_locked, false) then
      raise exception 'Picks are locked for %.', t.name;
    else
      raise exception 'Picks are closed: the first tee time for % has passed.', t.name;
    end if;
  end if;

  -- Admin tool: an empty list clears the lineup.
  if p_is_admin and coalesce(cardinality(p_golfer_ids), 0) = 0 then
    delete from public.lineups where player_id = p_player_id and tournament_id = t.id;
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;

  -- Count / nulls / duplicates
  v_n := coalesce(cardinality(p_golfer_ids), 0);
  if v_n <> v_expected then
    raise exception 'Your lineup needs exactly % golfers for % (you picked %).', v_expected, t.name, v_n;
  end if;
  if exists (select 1 from unnest(p_golfer_ids) x where x is null) then
    raise exception 'One of the lineup spots is empty.';
  end if;
  if (select count(distinct x) from unnest(p_golfer_ids) x) <> v_n then
    raise exception 'You picked the same golfer more than once.';
  end if;
  if (select count(*) from public.golfers g where g.id = any (p_golfer_ids)) <> v_n then
    raise exception 'One of the golfers you picked could not be found. Refresh the page and try again.';
  end if;

  -- Salary cap
  select coalesce(sum(g.salary), 0) into v_total from public.golfers g where g.id = any (p_golfer_ids);
  if v_total > v_cap then
    raise exception 'Your lineup costs $%, which is over the $% salary cap.', v_total, v_cap;
  end if;

  -- Playoff rules
  if v_is_playoff then
    if not p_is_admin then
      if not exists (select 1 from public.playoff_field pf where pf.season = t.season) then
        raise exception 'The playoff field has not been set for this season yet. Please contact the commissioner.';
      end if;
      select pf.last_week_alive into v_alive
        from public.playoff_field pf where pf.season = t.season and pf.player_id = p_player_id;
      if v_alive is null then
        raise exception 'You are not in the playoff field this season, so you can''t submit a lineup this week.';
      elsif v_alive < t.week_number then
        raise exception 'You were eliminated from the playoffs after week %, so you can''t submit a lineup for week %.', v_alive, t.week_number;
      end if;
      if p_tiebreaker_golfer_id is null then
        raise exception 'Pick a tiebreaker golfer. It is required during the playoffs.';
      end if;
    end if;

    if p_tiebreaker_golfer_id is not null then
      select g.name into v_tb_name from public.golfers g where g.id = p_tiebreaker_golfer_id;
      if v_tb_name is null then
        raise exception 'The tiebreaker golfer could not be found. Refresh the page and try again.';
      end if;
      select coalesce((select u.times_used from public._usage_counts(p_player_id, t.season, t.id) u
                       where u.golfer_id = p_tiebreaker_golfer_id), 0) into v_tb_uses;
      if v_tb_uses > 4 then
        raise exception 'Your tiebreaker golfer % has been used % times. A tiebreaker must have 4 or fewer uses.', v_tb_name, v_tb_uses;
      end if;
    end if;
  end if;

  -- Usage limits (this lineup excluded; tiebreakers never count)
  for r in
    select g.id, g.name, coalesce(g.is_liv, false) as is_liv,
           coalesce(u.times_used, 0) as times_used, coalesce(u.major_uses, 0) as major_uses
    from public.golfers g
    left join public._usage_counts(p_player_id, t.season, t.id) u on u.golfer_id = g.id
    where g.id = any (p_golfer_ids)
    order by g.name
  loop
    v_max := case when r.is_liv then 2 else 5 end;
    if r.times_used + 1 > v_max then
      v_errors := v_errors || format('%s has already been used %s of %s times this season%s.',
                    r.name, r.times_used, v_max,
                    case when r.is_liv then ' (LIV golfers are limited to 2 uses)' else '' end);
    end if;
    if coalesce(t.is_major, false) and r.major_uses + 1 > 2 then
      v_errors := v_errors || format('%s has already been used in %s majors (the limit is 2).', r.name, r.major_uses);
    end if;
  end loop;
  if cardinality(v_errors) > 0 then
    raise exception '%', array_to_string(v_errors, ' ');
  end if;

  -- All checks passed: replace the lineup.
  delete from public.lineups where player_id = p_player_id and tournament_id = t.id;
  for i in 1 .. v_n loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (p_player_id, t.id, p_golfer_ids[i], i);
  end loop;

  if v_is_playoff and p_tiebreaker_golfer_id is not null then
    insert into public.playoff_lineups (player_id, tournament_id, tiebreaker_golfer_id, submitted_at)
    values (p_player_id, t.id, p_tiebreaker_golfer_id, now())
    on conflict (player_id, tournament_id)
    do update set tiebreaker_golfer_id = excluded.tiebreaker_golfer_id, submitted_at = now();
  end if;

  return jsonb_build_object('ok', true, 'tournament_id', t.id, 'golfer_ids', to_jsonb(p_golfer_ids),
                            'total_salary', v_total, 'tiebreaker_golfer_id', p_tiebreaker_golfer_id);
end;
$$;

-- Owner-facing save. The player comes from the login session ONLY - there is
-- no player argument for the browser to fake.
create or replace function public.save_lineup(
  p_tournament_id integer,
  p_golfer_ids integer[],
  p_tiebreaker_golfer_id integer default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_me integer := public.current_player_id();
  v_must_change boolean;
begin
  if v_me is null then
    raise exception 'You are not logged in. Please log in again.';
  end if;
  if public.current_player_is_guest() then
    raise exception 'Guest accounts are read-only and cannot save lineups.';
  end if;
  select must_change_password into v_must_change from public.players where id = v_me;
  if coalesce(v_must_change, false) then
    raise exception 'Please choose your own password on the Account page before saving a lineup.';
  end if;
  return public._write_lineup(v_me, p_tournament_id, p_golfer_ids, p_tiebreaker_golfer_id, false);
end;
$$;

-- Commissioner-only save for the admin lineup editor. May save after the lock.
create or replace function public.admin_save_lineup(
  p_player_id integer,
  p_tournament_id integer,
  p_golfer_ids integer[],
  p_tiebreaker_golfer_id integer default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_commissioner() then
    raise exception 'Only the commissioner can edit another owner''s lineup.';
  end if;
  if not exists (select 1 from public.players where id = p_player_id and not coalesce(is_guest, false)) then
    raise exception 'Pick a real owner (not Guest) to edit.';
  end if;
  return public._write_lineup(p_player_id, p_tournament_id, p_golfer_ids, p_tiebreaker_golfer_id, true);
end;
$$;

-- ----------------------------------------------------------------------------
-- 10. Who may run what. Supabase normally lets anon/authenticated run every
--     function in public, so revoke first, then grant only what is needed.
-- ----------------------------------------------------------------------------
revoke all on function public.current_player_id()                                  from public, anon, authenticated;
revoke all on function public.current_player_is_guest()                            from public, anon, authenticated;
revoke all on function public.is_commissioner()                                    from public, anon, authenticated;
revoke all on function public.get_my_profile()                                     from public, anon, authenticated;
revoke all on function public.complete_password_change()                           from public, anon, authenticated;
revoke all on function public.get_login_names()                                    from public, anon, authenticated;
revoke all on function public.tournament_is_locked(integer)                        from public, anon, authenticated;
revoke all on function public._usage_counts(integer, integer, integer, boolean)             from public, anon, authenticated;
revoke all on function public.golfer_usage_counts(integer, integer, integer)       from public, anon, authenticated;
revoke all on function public._write_lineup(integer, integer, integer[], integer, boolean) from public, anon, authenticated;
revoke all on function public.save_lineup(integer, integer[], integer)             from public, anon, authenticated;
revoke all on function public.admin_save_lineup(integer, integer, integer[], integer) from public, anon, authenticated;

-- anon (not logged in): the login dropdown, nothing else.
grant execute on function public.get_login_names() to anon, authenticated;

-- authenticated (logged in): identity helpers (row-level-security policies call
-- them), the usage and save functions.
grant execute on function public.current_player_id()                             to authenticated;
grant execute on function public.current_player_is_guest()                       to authenticated;
grant execute on function public.is_commissioner()                               to authenticated;
grant execute on function public.get_my_profile()                                to authenticated;
grant execute on function public.complete_password_change()                      to authenticated;
grant execute on function public.tournament_is_locked(integer)                   to authenticated;
grant execute on function public.golfer_usage_counts(integer, integer, integer)  to authenticated;
grant execute on function public.save_lineup(integer, integer[], integer)        to authenticated;
grant execute on function public.admin_save_lineup(integer, integer, integer[], integer) to authenticated;

-- _usage_counts and _write_lineup: no grants. Only the functions above (which run
-- as the table owner) can call them.

-- service_role (Netlify functions, the account script) can run everything.
grant execute on all functions in schema public to service_role;
grant all on public.playoff_field to service_role;

commit;

-- ============================================================================
-- UNDO for this file (only needed if you must roll back before lockdown):
--   drop function if exists public.admin_save_lineup(integer, integer, integer[], integer);
--   drop function if exists public.save_lineup(integer, integer[], integer);
--   drop function if exists public._write_lineup(integer, integer, integer[], integer, boolean);
--   drop function if exists public.golfer_usage_counts(integer, integer, integer);
--   drop function if exists public._usage_counts(integer, integer, integer, boolean);
--   drop function if exists public.tournament_is_locked(integer);
--   drop function if exists public.get_login_names();
--   drop function if exists public.complete_password_change();
--   drop function if exists public.get_my_profile();
--   drop function if exists public.is_commissioner();
--   drop function if exists public.current_player_is_guest();
--   drop function if exists public.current_player_id();
--   drop table if exists public.playoff_field;
--   alter table public.lineups drop constraint if exists lineups_player_tournament_golfer_key;
--   alter table public.tournaments drop constraint if exists tournaments_season_week_number_key;
--   alter table public.tournaments add constraint tournaments_week_number_key unique (week_number);
--   alter table public.tournaments drop column if exists season;
--   alter table public.players drop column if exists must_change_password;
--   alter table public.players drop column if exists auth_user_id;
--   alter table public.weekly_bonuses alter column bonus_amount type integer using round(bonus_amount)::integer;
-- (Undoing the bonus_amount change rounds any split amounts. The old site does
--  not need that undone, so normally leave it.)
-- ============================================================================
