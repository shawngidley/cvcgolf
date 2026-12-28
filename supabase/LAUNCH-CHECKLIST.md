# Launch checklist: secure login and lineup saving

Do these **in order**. Do not skip ahead. Each step says how to undo it.
Nothing here has been run against the live database yet.

## 0. Before you start
- Work on branch `secure-login`. Do not merge to `master` until step 5.
- Pick a quiet time (not Thursday morning, not during a tournament lock).
- Keep this window open. If anything looks wrong, stop and use that step's undo.

## 1. Backup (Supabase may not have one for you. Make your own)
1. In the project folder, create a file named `.env` (it is git-ignored) with one line:
   `SUPABASE_SERVICE_KEY=<service_role key>`
   Key: Supabase dashboard > Project Settings > API > `service_role` (click Reveal).
2. Run `node scripts/backup-data.js`
   - It writes to `cvc-golf-backups/<date-time>/` in your home folder, **outside** the project.
   - It re-reads every file. Confirm it ends with "Backup verified" and that `players`, `tournaments`, `golfers`, `lineups` show more than 0 rows.
3. Open one of the files (for example `lineups.json`) and confirm it is not empty.
4. In the Supabase SQL Editor run `supabase/snapshot-current-state.sql`, copy the result into a file and save it **outside** the project (policies, grants, columns).
5. Run `supabase/check-duplicate-lineups.sql`. If it lists rows, the same golfer is in one lineup twice. Fix those first (file 1 will skip its duplicate-golfer rule and tell you).
- **Undo:** nothing to undo. Keep the backup private. It contains the old plain-text passwords.

## 2. SQL file 1: `supabase/2027-01-auth-setup.sql`
Additive. The live site keeps working.
1. Supabase > SQL Editor > New query > paste the whole file > Run.
2. Expect "Success". A NOTICE about duplicates means the unique rule was skipped (see step 1.5).
3. Check: `select id, name, auth_user_id, must_change_password from players;` shows the new columns (empty for now).
- **Undo:** run the undo statements in the comment block at the bottom of the file.

## 3. Netlify keys
1. Netlify > your site > Site configuration > Environment variables.
2. Add `SUPABASE_SERVICE_KEY` (the service_role key). Confirm `SUPABASE_URL` is set (or leave it, the project URL is built in).
3. Do NOT deploy yet. The key must exist before the new functions go live.
- **Undo:** delete the variable (the old functions will not work without it either way).

## 4. Create the login accounts
1. `node scripts/create-auth-users.js --dry-run` and read the list (14 players + Guest).
2. `node scripts/create-auth-users.js`
3. Open `scripts/temp-passwords.local.txt` (git-ignored). Give each owner their own temporary password privately. Give Guest its password. **Never post the file or paste it into chat.**
4. Running the script twice is safe. `--reset "Name"` gives one person a new temporary password.
- **Undo:** in the Supabase dashboard > Authentication > Users, delete the accounts, then `update players set auth_user_id = null, must_change_password = false;`

### Supabase dashboard settings (do these now, before the site deploy)
1. Supabase dashboard > **Authentication** > **Sign In / Providers** (labels can vary slightly).
2. Turn **OFF** "Allow new users to sign up".
3. Confirm **Anonymous sign-ins** is OFF.
4. Under **Email**, set the minimum password length to **8** and confirm "Confirm email" does not matter (accounts are created already confirmed; no email is ever sent).
5. Authentication > **URL Configuration**: Site URL = your live site address.
- **Undo:** switch the settings back.

## 5. Deploy the site (merge `secure-login` to `master`)
1. Review the diff once more. Merge the branch (this is the moment the site goes live, after your approval).
2. Wait for the Netlify deploy to finish. Open the site in a private window.
3. The service worker cache name changed (`cvc-golf-v18`) and pages are now network-first, so phones with the old app load the new login page.
- **Undo:** Netlify > Deploys > pick the previous deploy > Publish deploy.

## 6. Login test (database is still open at this point)
1. Log in as an owner with the temporary password. You must be sent to Account to choose a new password (8+ characters, must differ). Then you land on the site.
2. Log in as the commissioner. Open Admin.
3. Log in as Guest. No forced change. Confirm you cannot save a lineup.
4. Old-phone test: in a browser console on the site run `localStorage.setItem('cvc_golf_player', JSON.stringify({id:1,name:'X',is_commissioner:true}))`, reload a normal page. You must land on the login page, and the value is removed.
5. Save a lineup as an owner, open Lineup again, confirm it is there.
- **Undo:** step 5's undo.

## 7. SQL file 2: `supabase/2027-02-lockdown.sql`
This closes the database. Run only after steps 4 to 6 passed for every owner who matters.
1. Confirm a backup and the snapshot exist (step 1).
2. SQL Editor > paste the whole file > Run. It stops with a message if accounts are missing.
3. The last query must return **zero rows**. If it lists anything, stop and use the undo.
- **Undo:** run `supabase/rollback-lockdown.sql` (restores the old open policies and standard grants).

## 8. Full retest (every page, three roles)
Test each of: standings, lineup, live, usage, history, breakdown, weekly results, money, playoffs, salaries, schedule, rules, account, admin (admin only as commissioner).
Do it as **an owner**, **the commissioner** and **Guest**.
- Owner: sees own lineup any time; others' lineups only after the lock; saves a lineup; changes password.
- Commissioner: admin save lineup after lock, results, earnings, set current tournament, SMS test.
- Guest: can view, cannot change anything, cannot see unlocked picks.
- Logged out (private window): sees only the login page and name list.
- Run `supabase/tests/lineup-security.sql` in the SQL Editor. It rolls back. Expect "98 passed, 0 FAILED".
- **Undo:** step 7's undo.

## 9. SQL file 3 (last): `supabase/2027-03-drop-passwords.sql`
Permanently removes the old password column.
1. Only after steps 6 to 8 are clean for at least a few days.
2. Run the file.
- **Undo:** there is none for the column itself. Restore from the step 1 backup if ever needed.

## Before the 2027 playoffs
Fill `playoff_field` for the season (rows of `season, player_id, last_week_alive`). If no field is set, playoff saves are refused with a message to contact the commissioner.

## Step two (not part of this launch)
These tables have no `season` column and need one before 2027 data goes in: `standings`, `golfer_usage`, `playoff_results`, `entry_fees`.
