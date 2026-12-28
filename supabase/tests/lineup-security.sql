-- ============================================================================
-- CVC Fantasy Golf - supabase/tests/lineup-security.sql
--
-- Checks the lineup rules and the lockdown. Safe to run: it creates throw-away
-- test data inside ONE transaction and the whole thing is rolled back, so
-- nothing is left behind. It uses seasons 9998 / 9999 (and weeks 91-92 of
-- season 2026 for one old-rules check), never real data.
--
-- WHEN TO RUN
--   After 2027-01-auth-setup.sql: runs the lineup-rule tests. The tests that
--   need the lockdown (anon/owner access) will show FAIL until
--   2027-02-lockdown.sql has run - that is expected and tells you the
--   lockdown is not in yet.
--   After 2027-02-lockdown.sql: everything must pass.
--   Also works after 2027-03-drop-passwords.sql.
--
-- HOW TO READ THE RESULT
--   The last statement raises an error whose text is the summary, e.g.
--     "LINEUP SECURITY TESTS: 52 passed, 0 FAILED".
--   Raising the error is what rolls the transaction back (it is on purpose).
--   If failures exist, the message lists each failing test name.
--   To see every test line instead, replace the final DO block with:
--       select * from public._t order by id;   then   rollback;
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Scaffolding (lives only inside this transaction)
-- ---------------------------------------------------------------------------
create table public._t (id serial primary key, name text, ok boolean, detail text);
grant all on public._t to anon, authenticated;
grant usage, select on sequence public._t_id_seq to anon, authenticated;

create function public._t_ok(p_name text, p_ok boolean, p_detail text default null) returns void
language plpgsql as $$
begin insert into public._t (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail); end $$;

-- The SQL must raise an error whose message matches p_like.
create function public._t_err(p_name text, p_sql text, p_like text) returns void
language plpgsql as $$
declare v_msg text;
begin
  begin execute p_sql; v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  insert into public._t (name, ok, detail)
  values (p_name, v_msg is not null and v_msg ilike p_like, coalesce(v_msg, 'NO ERROR RAISED'));
end $$;

-- The SQL must succeed.
create function public._t_pass(p_name text, p_sql text) returns void
language plpgsql as $$
declare v_msg text;
begin
  begin execute p_sql; v_msg := null;
  exception when others then v_msg := sqlerrm; end;
  insert into public._t (name, ok, detail) values (p_name, v_msg is null, coalesce(v_msg, 'ok'));
end $$;

-- The statement must affect exactly p_rows rows (RLS hides rows -> 0).
create function public._t_rows(p_name text, p_sql text, p_rows integer) returns void
language plpgsql as $$
declare v_n integer; v_msg text;
begin
  begin execute p_sql; get diagnostics v_n = row_count;
  exception when others then v_msg := sqlerrm; end;
  insert into public._t (name, ok, detail)
  values (p_name, v_msg is null and v_n = p_rows, coalesce(v_msg, 'rows=' || coalesce(v_n::text, 'null')));
end $$;

-- A SELECT count must equal p_expect. A permission error counts as 0 only if p_denied_ok.
create function public._t_count(p_name text, p_sql text, p_expect integer, p_denied_ok boolean default false) returns void
language plpgsql as $$
declare v_n integer; v_msg text;
begin
  begin execute 'select count(*) from (' || p_sql || ') q' into v_n;
  exception when others then v_msg := sqlerrm; end;
  insert into public._t (name, ok, detail)
  values (p_name,
          (v_msg is null and v_n = p_expect) or (v_msg is not null and p_denied_ok and p_expect = 0 and (v_msg ilike '%permission denied%' or v_msg ilike '%does not exist%')),
          coalesce(v_msg, 'count=' || v_n));
end $$;

-- golfer ids in the given order
create function public._t_g(variadic p_names text[]) returns integer[]
language sql stable as $$
  select array_agg(g.id order by n.ord)::integer[]
  from unnest(p_names) with ordinality n(name, ord) join public.golfers g on g.name = n.name;
$$;
create function public._t_g1(p_name text) returns integer
language sql stable as $$ select id from public.golfers where name = p_name; $$;
create function public._t_tid(p_season integer, p_week integer) returns integer
language sql stable as $$ select id from public.tournaments where season = p_season and week_number = p_week; $$;
create function public._t_pid(p_name text) returns integer
language sql stable as $$ select id from public.players where name = p_name; $$;
create function public._t_lineup(p_player text, p_season integer, p_week integer) returns integer[]
language sql stable as $$
  select coalesce(array_agg(l.golfer_id order by l.slot), '{}')::integer[]
  from public.lineups l where l.player_id = public._t_pid(p_player) and l.tournament_id = public._t_tid(p_season, p_week);
$$;
do $do$
declare r record;
begin  -- test helpers only (NOT the real functions); rolled back with everything else
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like '\_t\_%' loop
    execute format('grant execute on function %s to anon, authenticated', r.f);
  end loop;
end $do$;

-- ---------------------------------------------------------------------------
-- Test data
-- ---------------------------------------------------------------------------
do $$
declare
  has_pw boolean := exists (select 1 from information_schema.columns
                            where table_schema = 'public' and table_name = 'players' and column_name = 'password');
  r record;
  tid integer;
begin
  -- players: A alive thru wk27, B out after wk22, C = another owner, K = commissioner,
  --          G = guest, N = must still change temp password
  for r in select * from (values
      ('ZZ Test A',       '00000000-0000-0000-0000-0000000000a1'::uuid, false, false, false),
      ('ZZ Test B',       '00000000-0000-0000-0000-0000000000b2'::uuid, false, false, false),
      ('ZZ Test C',       '00000000-0000-0000-0000-0000000000c3'::uuid, false, false, false),
      ('ZZ Test Commish', '00000000-0000-0000-0000-0000000000d4'::uuid, true,  false, false),
      ('ZZ Test Guest',   '00000000-0000-0000-0000-0000000000e5'::uuid, false, true,  false),
      ('ZZ Test New',     '00000000-0000-0000-0000-0000000000f6'::uuid, false, false, true)
    ) v(name, uid, comm, guest, mustchange)
  loop
    if has_pw then
      execute 'insert into public.players (name, password, is_commissioner, is_guest, auth_user_id, must_change_password) values ($1,$2,$3,$4,$5,$6)'
        using r.name, 'x', r.comm, r.guest, r.uid, r.mustchange;
    else
      execute 'insert into public.players (name, is_commissioner, is_guest, auth_user_id, must_change_password) values ($1,$2,$3,$4,$5)'
        using r.name, r.comm, r.guest, r.uid, r.mustchange;
    end if;
  end loop;

  -- golfers: eight $20, one $20 for majors, a cheap LIV, an expensive one
  insert into public.golfers (name, salary, owgr, is_liv) values
    ('ZZ G1', 20, 901, false), ('ZZ G2', 20, 902, false), ('ZZ G3', 20, 903, false), ('ZZ G4', 20, 904, false),
    ('ZZ G5', 20, 905, false), ('ZZ G6', 20, 906, false), ('ZZ G7', 20, 907, false), ('ZZ G8', 20, 908, false),
    ('ZZ MAJ', 20, 909, false), ('ZZ LIV', 10, 910, true), ('ZZ EXP', 60, 911, false);

  -- tournaments, season 9999 (lineup weeks)
  insert into public.tournaments (season, week_number, name, short_name, start_date, end_date, sort_order, is_major, is_complete, is_current, picks_locked, first_tee_time) values
    (9999, 1,  'ZZ Open week',        'ZZ1',  current_date + 7,  current_date + 10, 9001, false, false, false, false, now() + interval '7 days'),
    (9999, 2,  'ZZ Locked week',      'ZZ2',  current_date - 1,  current_date + 2,  9002, false, false, false, false, now() - interval '1 day'),
    (9999, 3,  'ZZ Major week',       'ZZ3',  current_date + 7,  current_date + 10, 9003, true,  false, false, false, now() + interval '7 days'),
    (9999, 12, 'ZZ Flag-locked week', 'ZZ12', current_date + 7,  current_date + 10, 9012, false, false, false, true,  now() + interval '7 days'),
    (9999, 13, 'ZZ Complete week',    'ZZ13', current_date - 20, current_date - 17, 9013, false, true,  false, true,  now() - interval '20 days'),
    (9999, 22, 'ZZ Playoff wk22',     'ZZ22', current_date + 7,  current_date + 10, 9022, false, false, false, false, now() + interval '7 days'),
    (9999, 23, 'ZZ Playoff wk23',     'ZZ23', current_date + 7,  current_date + 10, 9023, false, false, false, false, now() + interval '7 days'),
    (9999, 27, 'ZZ Tour Champ',       'ZZ27', current_date + 7,  current_date + 10, 9027, false, false, false, false, now() + interval '7 days'),
    (9998, 22, 'ZZ No-field playoff', 'ZZ98', current_date + 7,  current_date + 10, 9098, false, false, false, false, now() + interval '7 days');
  -- history weeks (past, NOT complete) used to build up usage
  for i in 4..8 loop
    insert into public.tournaments (season, week_number, name, short_name, start_date, end_date, sort_order, is_major, first_tee_time)
    values (9999, i, 'ZZ History ' || i, 'ZZH' || i, current_date - 30 + i, current_date - 27 + i, 9000 + i, false, now() - interval '30 days');
  end loop;
  -- two past majors
  insert into public.tournaments (season, week_number, name, short_name, start_date, end_date, sort_order, is_major, first_tee_time) values
    (9999, 10, 'ZZ Past Major 10', 'ZZM10', current_date - 60, current_date - 57, 9010, true, now() - interval '60 days'),
    (9999, 11, 'ZZ Past Major 11', 'ZZM11', current_date - 50, current_date - 47, 9011, true, now() - interval '50 days');
  -- old-rules check: 2026 COMPLETE weeks 91 and 92
  insert into public.tournaments (season, week_number, name, short_name, start_date, end_date, sort_order, is_complete, picks_locked, first_tee_time) values
    (2026, 91, 'ZZ 2026 complete 91', 'ZZ91', current_date - 90, current_date - 87, 9091, true, true, now() - interval '90 days'),
    (2026, 92, 'ZZ 2026 complete 92', 'ZZ92', current_date - 80, current_date - 77, 9092, true, true, now() - interval '80 days');

  -- Owner A's history. G1 used 5x (weeks 4-8), G2 4x (weeks 4-7), LIV 2x (weeks 4-5), MAJ in both past majors.
  for i in 4..8 loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (public._t_pid('ZZ Test A'), public._t_tid(9999, i), (select id from public.golfers where name = 'ZZ G1'), 1);
  end loop;
  for i in 4..7 loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (public._t_pid('ZZ Test A'), public._t_tid(9999, i), (select id from public.golfers where name = 'ZZ G2'), 2);
  end loop;
  for i in 4..5 loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (public._t_pid('ZZ Test A'), public._t_tid(9999, i), (select id from public.golfers where name = 'ZZ LIV'), 3);
  end loop;
  -- G8 used 4x (weeks 4-7): eligible as a tiebreaker (<= 4 uses)
  for i in 4..7 loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (public._t_pid('ZZ Test A'), public._t_tid(9999, i), (select id from public.golfers where name = 'ZZ G8'), 4);
  end loop;
  for i in 10..11 loop
    insert into public.lineups (player_id, tournament_id, golfer_id, slot)
    values (public._t_pid('ZZ Test A'), public._t_tid(9999, i), (select id from public.golfers where name = 'ZZ MAJ'), 1);
  end loop;

  -- Old-rules history for C: week 91 G3 (no golfer_earnings row = did not start), week 92 G4 (has one = started)
  insert into public.lineups (player_id, tournament_id, golfer_id, slot) values
    (public._t_pid('ZZ Test C'), public._t_tid(2026, 91), (select id from public.golfers where name = 'ZZ G3'), 1),
    (public._t_pid('ZZ Test C'), public._t_tid(2026, 92), (select id from public.golfers where name = 'ZZ G4'), 1);
  insert into public.golfer_earnings (golfer_id, tournament_id, earnings)
    values ((select id from public.golfers where name = 'ZZ G4'), public._t_tid(2026, 92), 1000);

  -- C already has a lineup in the open week 1 and a phone number; C also has a locked-week lineup
  insert into public.lineups (player_id, tournament_id, golfer_id, slot) values
    (public._t_pid('ZZ Test C'), public._t_tid(9999, 1), (select id from public.golfers where name = 'ZZ G5'), 1),
    (public._t_pid('ZZ Test C'), public._t_tid(9999, 2), (select id from public.golfers where name = 'ZZ G5'), 1);
  insert into public.player_preferences (player_id, phone_number, phone_e164, reminders_enabled)
    values (public._t_pid('ZZ Test C'), '(555) 010-0003', '+15550100003', true),
           (public._t_pid('ZZ Test A'), '(555) 010-0001', '+15550100001', true);

  -- Playoff field, season 9999 only (9998 intentionally has none)
  insert into public.playoff_field (season, player_id, last_week_alive) values
    (9999, public._t_pid('ZZ Test A'), 27),
    (9999, public._t_pid('ZZ Test B'), 22);
end $$;

-- ---------------------------------------------------------------------------
-- Helper to "log in" as a test player for the next statements.
--   select public._t_login('<uuid>')  is not usable (role must be set at top
--   level), so each block below sets the claims + role explicitly.
-- ---------------------------------------------------------------------------

-- ===========================================================================
-- OWNER A
-- ===========================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
set local role authenticated;

select public._t_pass('valid save (5 golfers, $100)',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);
select public._t_ok('valid save stored the 5 golfers in order',
  public._t_lineup('ZZ Test A', 9999, 1) = public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'));

select public._t_err('over the cap',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ EXP','ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%over the $100%');
select public._t_ok('failed save (over cap) left the old lineup in place',
  public._t_lineup('ZZ Test A', 9999, 1) = public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'));

select public._t_err('duplicate golfer',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%same golfer more than once%');
select public._t_err('wrong count (4 in a 5-golfer week)',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%exactly 5 golfers%');
select public._t_err('wrong count (6 golfers)',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7','ZZ G8'))$q$, '%exactly 5 golfers%');
select public._t_err('usage limit: golfer already used 5 times',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G1','ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%ZZ G1 has already been used 5 of 5%');
select public._t_pass('usage limit: golfer used 4 times may be used a 5th time',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G2','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);
select public._t_err('LIV limit: LIV golfer already used 2 times',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ LIV','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%ZZ LIV has already been used 2 of 2%');
select public._t_err('major limit: golfer already used in 2 majors, this week is a major',
  $q$select public.save_lineup(public._t_tid(9999,3), public._t_g('ZZ MAJ','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%used in 2 majors%');
select public._t_pass('major limit does not apply to a non-major week',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ MAJ','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);

-- replacing the same week never counts the lineup being replaced
select public._t_pass('re-saving the same lineup is not blocked by its own uses (G2 again)',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G2','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);
select public._t_pass('re-saving again (lineup being replaced is excluded from usage)',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G2','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);

-- locked weeks
select public._t_err('locked week: first tee time has passed',
  $q$select public.save_lineup(public._t_tid(9999,2), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%first tee time%passed%');
select public._t_err('locked week: picks_locked flag',
  $q$select public.save_lineup(public._t_tid(9999,12), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%locked%');
select public._t_err('locked week: tournament complete',
  $q$select public.save_lineup(public._t_tid(9999,13), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%complete%');

-- week 27
select public._t_err('week 27: 5 golfers is wrong (needs 4)',
  $q$select public.save_lineup(public._t_tid(9999,27), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$, '%exactly 4 golfers%');
select public._t_err('week 27: 4 golfers over the $80 cap',
  $q$select public.save_lineup(public._t_tid(9999,27), public._t_g('ZZ EXP','ZZ G3','ZZ G4','ZZ G5'), public._t_g1('ZZ G8'))$q$, '%over the $80%');
select public._t_pass('week 27: 4 golfers, exactly $80',
  $q$select public.save_lineup(public._t_tid(9999,27), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6'), public._t_g1('ZZ G8'))$q$);

-- playoffs: tiebreaker
select public._t_err('playoff week: missing tiebreaker',
  $q$select public.save_lineup(public._t_tid(9999,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%tiebreaker%required%');
select public._t_err('playoff week: tiebreaker with 5 uses is refused',
  $q$select public.save_lineup(public._t_tid(9999,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G1'))$q$, '%4 or fewer uses%');
select public._t_pass('playoff week: tiebreaker with 4 uses is accepted (and does not count toward the cap)',
  $q$select public.save_lineup(public._t_tid(9999,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$);
select public._t_ok('playoff tiebreaker was stored',
  (select tiebreaker_golfer_id from public.playoff_lineups where player_id = public._t_pid('ZZ Test A') and tournament_id = public._t_tid(9999,22)) = public._t_g1('ZZ G8'));
select public._t_pass('playoff tiebreaker does not count as a use (G8: 4 real uses + tiebreaker in wk22 -> still usable in a wk23 lineup)',
  $q$select public.save_lineup(public._t_tid(9999,23), public._t_g('ZZ G8','ZZ G3','ZZ G4','ZZ G5','ZZ G6'), public._t_g1('ZZ G7'))$q$);

-- playoffs: field
select public._t_err('playoff week: no playoff field set for that season',
  $q$select public.save_lineup(public._t_tid(9998,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$, '%contact the commissioner%');

-- reading
select public._t_count('A sees A''s own unlocked lineup',
  $q$select 1 from public.lineups where player_id = public._t_pid('ZZ Test A') and tournament_id = public._t_tid(9999,1)$q$, 5);
select public._t_count('A cannot see C''s lineup for an UNLOCKED week',
  $q$select 1 from public.lineups where player_id = public._t_pid('ZZ Test C') and tournament_id = public._t_tid(9999,1)$q$, 0);
select public._t_count('A CAN see C''s lineup once that week is locked',
  $q$select 1 from public.lineups where player_id = public._t_pid('ZZ Test C') and tournament_id = public._t_tid(9999,2)$q$, 1);
select public._t_count('owner cannot read another owner''s phone number',
  $q$select phone_number from public.player_preferences where player_id = public._t_pid('ZZ Test C')$q$, 0, true);
select public._t_count('owner can read their own preferences',
  $q$select phone_number from public.player_preferences where player_id = public._t_pid('ZZ Test A')$q$, 1);
select public._t_count('players table: password column is not readable (or no longer exists)',
  $q$select password from public.players$q$, 0, true);
select public._t_count('players table: email column is not readable',
  $q$select email from public.players$q$, 0, true);
select public._t_count('players table: auth_user_id is not readable',
  $q$select auth_user_id from public.players$q$, 0, true);
select public._t_count('owner can read players id/name',
  $q$select id, name from public.players where name = 'ZZ Test C'$q$, 1);

select public._t_count('shared usage function: A sees own counts (G1 used 5x, season 9999, excluding week 1)',
  $q$select 1 from public.golfer_usage_counts(public._t_pid('ZZ Test A'), 9999, public._t_tid(9999,1)) where golfer_id = public._t_g1('ZZ G1') and times_used = 5$q$, 1);


-- saving as someone else / direct writes
select public._t_err('A cannot call the admin save',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test C'), public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G6','ZZ G7','ZZ G8'))$q$, '%only the commissioner%');
select public._t_err('A cannot insert a lineup row directly (even for A)',
  $q$insert into public.lineups (player_id, tournament_id, golfer_id, slot) values (public._t_pid('ZZ Test A'), public._t_tid(9999,1), public._t_g1('ZZ G8'), 5)$q$, '%permission denied%');
select public._t_err('A cannot insert a lineup row for C',
  $q$insert into public.lineups (player_id, tournament_id, golfer_id, slot) values (public._t_pid('ZZ Test C'), public._t_tid(9999,1), public._t_g1('ZZ G8'), 5)$q$, '%permission denied%');
select public._t_err('A cannot delete lineups directly',
  $q$delete from public.lineups where player_id = public._t_pid('ZZ Test A')$q$, '%permission denied%');
select public._t_err('A cannot write playoff_lineups directly',
  $q$update public.playoff_lineups set tiebreaker_golfer_id = null$q$, '%permission denied%');

-- owner cannot escalate
select public._t_err('A cannot make themselves commissioner',
  $q$update public.players set is_commissioner = true where name = 'ZZ Test A'$q$, '%permission denied%');
select public._t_err('A cannot change their own auth_user_id',
  $q$update public.players set auth_user_id = gen_random_uuid() where name = 'ZZ Test A'$q$, '%permission denied%');
select public._t_err('A cannot clear their own is_guest flag / any players column',
  $q$update public.players set is_guest = false where name = 'ZZ Test A'$q$, '%permission denied%');
select public._t_rows('A cannot change tournaments (commissioner only)',
  $q$update public.tournaments set name = name where season = 9999$q$, 0);
select public._t_err('A cannot write results (commissioner only)',
  $q$insert into public.results (tournament_id, golfer_id, earnings) values (public._t_tid(9999,1), public._t_g1('ZZ G3'), 5)$q$, '%row-level security%');
select public._t_err('A cannot write golfer_earnings',
  $q$insert into public.golfer_earnings (tournament_id, golfer_id, earnings) values (public._t_tid(9999,1), public._t_g1('ZZ G3'), 5)$q$, '%row-level security%');
select public._t_err('A cannot write weekly_scores',
  $q$insert into public.weekly_scores (player_id, tournament_id, total_earnings) values (public._t_pid('ZZ Test A'), public._t_tid(9999,1), 5)$q$, '%row-level security%');
select public._t_rows('A cannot change standings',
  $q$update public.standings set total_earnings = 0$q$, 0);
select public._t_err('A cannot write golfer_usage',
  $q$insert into public.golfer_usage (player_id, golfer_id, times_used) values (public._t_pid('ZZ Test A'), public._t_g1('ZZ G3'), 1)$q$, '%row-level security%');
select public._t_err('A cannot write weekly_bonuses',
  $q$insert into public.weekly_bonuses (tournament_id, player_id, bonus_amount) values (public._t_tid(9999,1), public._t_pid('ZZ Test A'), 5)$q$, '%row-level security%');
select public._t_rows('A cannot change entry_fees',
  $q$update public.entry_fees set paid = true$q$, 0);
select public._t_err('A cannot write playoff_results',
  $q$insert into public.playoff_results (player_id, round, total_earnings) values (public._t_pid('ZZ Test A'), 'zz', 5)$q$, '%row-level security%');
select public._t_err('A cannot write playoff_field',
  $q$insert into public.playoff_field (season, player_id, last_week_alive) values (9999, public._t_pid('ZZ Test C'), 27)$q$, '%row-level security%');
select public._t_err('A cannot write golfers',
  $q$insert into public.golfers (name, salary) values ('ZZ sneaky', 1)$q$, '%row-level security%');
select public._t_pass('A CAN save own preferences',
  $q$update public.player_preferences set timezone = 'CT' where player_id = public._t_pid('ZZ Test A')$q$);
select public._t_rows('A cannot change C''s preferences',
  $q$update public.player_preferences set timezone = 'PT' where player_id = public._t_pid('ZZ Test C')$q$, 0);
reset role;
select public._t_ok('saving as A never touched C''s lineup (player comes from the session)',
  public._t_lineup('ZZ Test C', 9999, 1) = public._t_g('ZZ G5'));

-- ===========================================================================
-- OWNER B (eliminated after week 22) and C (not in the playoff field)
-- ===========================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', true);
set local role authenticated;
select public._t_pass('eliminated owner can still submit the week they were alive',
  $q$select public.save_lineup(public._t_tid(9999,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$);
select public._t_err('eliminated owner cannot submit the next playoff week',
  $q$select public.save_lineup(public._t_tid(9999,23), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$, '%eliminated%');
reset role;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c3', true);
set local role authenticated;
select public._t_err('owner who is not in the playoff field cannot submit a playoff week',
  $q$select public.save_lineup(public._t_tid(9999,22), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'), public._t_g1('ZZ G8'))$q$, '%not in the playoff field%');
-- 2026 old counting rule vs 2027+ (rule 4f), seen through the shared function
select public._t_count('2026 rule: a golfer who never started a COMPLETED week does not count (G3)',
  $q$select 1 from public.golfer_usage_counts(public._t_pid('ZZ Test C'), 2026, null) where golfer_id = public._t_g1('ZZ G3')$q$, 0);
select public._t_count('2026 rule: a golfer who started a completed week counts (G4)',
  $q$select 1 from public.golfer_usage_counts(public._t_pid('ZZ Test C'), 2026, null) where golfer_id = public._t_g1('ZZ G4') and times_used = 1$q$, 1);
reset role;

-- A season-9999 (2027+) lineup in a COMPLETE week with no golfer_earnings still counts (rule 4f)
insert into public.lineups (player_id, tournament_id, golfer_id, slot)
  values (public._t_pid('ZZ Test C'), public._t_tid(9999,13), public._t_g1('ZZ G6'), 1);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c3', true);
set local role authenticated;
select public._t_count('rule 4f (2027+): golfer in a past completed lineup counts even though he never played',
  $q$select 1 from public.golfer_usage_counts(public._t_pid('ZZ Test C'), 9999, null) where golfer_id = public._t_g1('ZZ G6') and times_used = 1$q$, 1);
reset role;

-- ===========================================================================
-- COMMISSIONER
-- ===========================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d4","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d4', true);
set local role authenticated;
select public._t_pass('commissioner can save a lineup AFTER the lock (admin_save_lineup)',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,2), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);
select public._t_err('admin save still enforces the salary cap',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,2), public._t_g('ZZ EXP','ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%over the $100%');
select public._t_err('admin save still enforces the golfer count',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,2), public._t_g('ZZ G3','ZZ G4','ZZ G5'))$q$, '%exactly 5 golfers%');
select public._t_err('admin save still enforces duplicates',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,2), public._t_g('ZZ G3','ZZ G3','ZZ G5','ZZ G6','ZZ G7'))$q$, '%same golfer%');
select public._t_err('admin save still enforces usage limits',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,2), public._t_g('ZZ G1','ZZ G3','ZZ G4','ZZ G5','ZZ G6'))$q$, '%ZZ G1 has already been used 5 of 5%');
select public._t_err('admin save refuses Guest as the target',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test Guest'), public._t_tid(9999,2), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%not Guest%');
select public._t_count('commissioner sees every lineup, even unlocked weeks (C wk1)',
  $q$select 1 from public.lineups where player_id = public._t_pid('ZZ Test C') and tournament_id = public._t_tid(9999,1)$q$, 1);
select public._t_count('commissioner CANNOT read another owner''s phone number from the browser',
  $q$select phone_number from public.player_preferences where player_id = public._t_pid('ZZ Test C')$q$, 0, true);
select public._t_rows('commissioner can change tournaments',
  $q$update public.tournaments set name = name where season = 9999 and week_number = 1$q$, 1);
select public._t_pass('commissioner can write results',
  $q$insert into public.results (tournament_id, golfer_id, earnings) values (public._t_tid(9999,1), public._t_g1('ZZ G3'), 5)$q$);
select public._t_pass('commissioner can write playoff_field',
  $q$insert into public.playoff_field (season, player_id, last_week_alive) values (9999, public._t_pid('ZZ Test C'), 23)$q$);
select public._t_pass('commissioner can write playoff_results',
  $q$insert into public.playoff_results (player_id, round, total_earnings) values (public._t_pid('ZZ Test A'), 'zz', 5)$q$);
select public._t_err('commissioner still cannot write lineups directly',
  $q$insert into public.lineups (player_id, tournament_id, golfer_id, slot) values (public._t_pid('ZZ Test A'), public._t_tid(9999,1), public._t_g1('ZZ G8'), 5)$q$, '%permission denied%');
select public._t_err('commissioner cannot change is_commissioner from the browser either',
  $q$update public.players set is_commissioner = false where name = 'ZZ Test A'$q$, '%permission denied%');
reset role;

-- ===========================================================================
-- GUEST
-- ===========================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e5","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e5', true);
set local role authenticated;
select public._t_err('guest cannot save a lineup',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%read-only%');
select public._t_err('guest cannot use the admin save',
  $q$select public.admin_save_lineup(public._t_pid('ZZ Test A'), public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%only the commissioner%');
select public._t_err('guest cannot write preferences',
  $q$insert into public.player_preferences (player_id, phone_number) values (public._t_pid('ZZ Test Guest'), '555')$q$, '%row-level security%');
select public._t_rows('guest cannot change tournaments',
  $q$update public.tournaments set name = name where season = 9999$q$, 0);
select public._t_err('guest cannot write results',
  $q$insert into public.results (tournament_id, golfer_id, earnings) values (public._t_tid(9999,1), public._t_g1('ZZ G4'), 5)$q$, '%row-level security%');
select public._t_err('guest cannot write lineups directly',
  $q$insert into public.lineups (player_id, tournament_id, golfer_id, slot) values (public._t_pid('ZZ Test Guest'), public._t_tid(9999,1), public._t_g1('ZZ G8'), 1)$q$, '%permission denied%');
select public._t_count('guest can read league data (tournaments)',
  $q$select 1 from public.tournaments where season = 9999$q$, 15);
select public._t_count('guest cannot see an owner''s unlocked lineup',
  $q$select 1 from public.lineups where tournament_id = public._t_tid(9999,1)$q$, 0);
reset role;

-- ===========================================================================
-- Owner that still has a temporary password
-- ===========================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f6","role":"authenticated"}', true),
       set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f6', true);
set local role authenticated;
select public._t_err('owner with a temporary password cannot save until they change it',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%choose your own password%');
select public._t_pass('...and can clear the flag via complete_password_change()',
  $q$select public.complete_password_change()$q$);
select public._t_pass('...after which saving works',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$);
reset role;

-- ===========================================================================
-- ANON (not logged in)
-- ===========================================================================
select set_config('request.jwt.claims', '{"role":"anon"}', true),
       set_config('request.jwt.claim.sub', '', true);
set local role anon;
select public._t_count('anon cannot read players',     $q$select * from public.players$q$, 0, true);
select public._t_count('anon cannot read lineups',     $q$select * from public.lineups$q$, 0, true);
select public._t_count('anon cannot read tournaments', $q$select * from public.tournaments$q$, 0, true);
select public._t_count('anon cannot read player_preferences (phone numbers)', $q$select * from public.player_preferences$q$, 0, true);
select public._t_count('anon cannot read playoff_field', $q$select * from public.playoff_field$q$, 0, true);
select public._t_err('anon cannot write tournaments',  $q$update public.tournaments set name = name$q$, '%permission denied%');
select public._t_err('anon cannot save a lineup',
  $q$select public.save_lineup(public._t_tid(9999,1), public._t_g('ZZ G3','ZZ G4','ZZ G5','ZZ G6','ZZ G7'))$q$, '%permission denied%');
select public._t_err('anon cannot read usage',
  $q$select * from public.golfer_usage_counts(1, 9999, null)$q$, '%permission denied%');
select public._t_count('anon CAN call the login-name function (id, name, is_guest only)',
  $q$select * from public.get_login_names() where name = 'ZZ Test A'$q$, 1);
reset role;

-- ===========================================================================
-- Summary. Raising an error is what rolls the whole transaction back.
-- ===========================================================================
do $$
declare
  v_pass integer;
  v_fail integer;
  v_names text;
begin
  select count(*) filter (where ok), count(*) filter (where not ok),
         string_agg(name || ' [' || coalesce(detail, '') || ']', E'\n  - ' order by id) filter (where not ok)
    into v_pass, v_fail, v_names from public._t;
  raise exception E'LINEUP SECURITY TESTS: % passed, % FAILED%', v_pass, v_fail,
    case when v_fail > 0 then E'\nFailing tests:\n  - ' || v_names else E'\n(all checks passed; nothing was saved - this error is what rolls the test data back)' end;
end $$;

rollback;
