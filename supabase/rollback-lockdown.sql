-- ============================================================================
-- CVC Fantasy Golf - supabase/rollback-lockdown.sql
--
-- QUICK UNDO for 2027-02-lockdown.sql. Puts the database back to the "open"
-- state it was in before the lockdown, so the OLD site works again:
--   1. drops every policy now on a public table
--   2. re-creates the exact policies that existed before (copied from the
--      schema report taken on 2026-12-27)
--   3. gives anon/authenticated/service_role full table + sequence + function
--      access again (Supabase's default). NOTE: the grants report did not list
--      the original grants; this restores Supabase's standard defaults, which is
--      what a normal Supabase project has. Run supabase/snapshot-current-state.sql
--      BEFORE the lockdown and compare if you want to be certain.
--   4. restores the default privileges
--
-- It does NOT undo 2027-01 (those additions are harmless) and it CANNOT bring
-- back the players.password column if 2027-03 has already run - restore your
-- backup for that.
--
-- WARNING: after this runs the database is open to anyone holding the public
-- key again. Use it to recover quickly, then fix forward.
-- ============================================================================

begin;

do $$
declare r record;
begin
  for r in select schemaname, tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

do $$
declare r record;
begin
  for r in select schemaname, tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I.%I enable row level security', r.schemaname, r.tablename);
  end loop;
end $$;

-- entry_fees
create policy "Full access" on public.entry_fees for ALL to public using (true);
create policy "Public read access" on public.entry_fees for SELECT to public using (true);

-- golfer_earnings
create policy "Allow insert" on public.golfer_earnings for INSERT to public with check (true);
create policy "Allow read access" on public.golfer_earnings for SELECT to public using (true);
create policy "Allow update" on public.golfer_earnings for UPDATE to public using (true);
create policy "Full access" on public.golfer_earnings for ALL to public using (true);
create policy "Public read access" on public.golfer_earnings for SELECT to public using (true);

-- golfer_usage
create policy "Full access" on public.golfer_usage for ALL to public using (true);
create policy "Public delete" on public.golfer_usage for DELETE to public using (true);
create policy "Public insert" on public.golfer_usage for INSERT to public with check (true);
create policy "Public read" on public.golfer_usage for SELECT to public using (true);
create policy "Public read access" on public.golfer_usage for SELECT to public using (true);
create policy "Public update" on public.golfer_usage for UPDATE to public using (true);

-- golfers
create policy "Full access" on public.golfers for ALL to public using (true);
create policy "Public read" on public.golfers for SELECT to public using (true);
create policy "Public read access" on public.golfers for SELECT to public using (true);

-- lineups
create policy "Full access" on public.lineups for ALL to public using (true);
create policy "Public delete" on public.lineups for DELETE to public using (true);
create policy "Public insert" on public.lineups for INSERT to public with check (true);
create policy "Public read" on public.lineups for SELECT to public using (true);
create policy "Public read access" on public.lineups for SELECT to public using (true);
create policy "Public update" on public.lineups for UPDATE to public using (true);

-- player_preferences
create policy "Full access" on public.player_preferences for ALL to public using (true);
create policy "Public insert" on public.player_preferences for INSERT to public with check (true);
create policy "Public read" on public.player_preferences for SELECT to public using (true);
create policy "Public update" on public.player_preferences for UPDATE to public using (true);

-- players
create policy "Full access" on public.players for ALL to public using (true);
create policy "Public read" on public.players for SELECT to public using (true);

-- playoff_lineups
create policy "Full access" on public.playoff_lineups for ALL to public using (true);

-- results
create policy "Public insert" on public.results for INSERT to public with check (true);
create policy "Public read" on public.results for SELECT to public using (true);
create policy "Public update" on public.results for UPDATE to public using (true);

-- standings
create policy "Full access" on public.standings for ALL to public using (true);
create policy "Public insert" on public.standings for INSERT to public with check (true);
create policy "Public read" on public.standings for SELECT to public using (true);
create policy "Public read access" on public.standings for SELECT to public using (true);
create policy "Public update" on public.standings for UPDATE to public using (true);

-- tournaments
create policy "Full access" on public.tournaments for ALL to public using (true);
create policy "Public read" on public.tournaments for SELECT to public using (true);
create policy "Public read access" on public.tournaments for SELECT to public using (true);

-- weekly_bonuses
create policy "Full access" on public.weekly_bonuses for ALL to public using (true);
create policy "Public read access" on public.weekly_bonuses for SELECT to public using (true);

-- weekly_scores
create policy "Full access" on public.weekly_scores for ALL to public using (true);
create policy "Public insert" on public.weekly_scores for INSERT to public with check (true);
create policy "Public read" on public.weekly_scores for SELECT to public using (true);
create policy "Public read access" on public.weekly_scores for SELECT to public using (true);
create policy "Public update" on public.weekly_scores for UPDATE to public using (true);

-- Grants back to Supabase defaults
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables    in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant execute on all functions in schema public to anon, authenticated, service_role;

-- Default privileges back to Supabase defaults
alter default privileges in schema public grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

commit;
