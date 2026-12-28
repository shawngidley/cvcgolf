-- ============================================================================
-- CVC Fantasy Golf - 2027-03-drop-passwords.sql
--
-- STEP 3 of 3 - run LAST, only after the lockdown has been live and fully
-- retested (every page as an owner, as the commissioner, and as Guest).
--
-- Permanently deletes the old plain-text passwords (players.password). After
-- the lockdown no browser can read that column, so this is clean-up, not a fix.
--
-- THIS CANNOT BE UNDONE except by restoring your backup. Make sure you have
-- one (see the launch checklist).
-- Safe to run twice.
-- ============================================================================

begin;

do $$
declare
  v_missing integer;
begin
  select count(*) into v_missing from public.players where auth_user_id is null;
  if v_missing > 0 then
    raise exception 'Stopped: % player(s) still have no login account, so their old password would be lost for good.', v_missing;
  end if;
end $$;

alter table public.players drop column if exists password;

commit;
