-- READ-ONLY. Safe to run BEFORE 2027-01-auth-setup.sql (uses no 2027 columns, no season).
-- Finds lineups where the same golfer appears more than once for the
-- same owner and tournament. Returns zero rows when everything is clean.
-- If it returns rows, fix them (delete the extra row, or re-save that lineup in
-- the admin lineup editor), then run 2027-01-auth-setup.sql so it can add the
-- "no duplicate golfer in a lineup" rule.
select p.name as owner, t.week_number, g.name as golfer,
       count(*) as times_in_lineup, array_agg(l.id order by l.id) as lineup_row_ids
from public.lineups l
join public.players p on p.id = l.player_id
join public.tournaments t on t.id = l.tournament_id
join public.golfers g on g.id = l.golfer_id
group by p.name, t.week_number, g.name, l.player_id, l.tournament_id, l.golfer_id
having count(*) > 1
order by t.week_number, p.name;
