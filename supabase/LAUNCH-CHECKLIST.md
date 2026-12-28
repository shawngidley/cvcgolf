# Launch checklist: secure login and lineup saving

Do these **in order**. Each step says how to undo it. Nothing here has been run against the live database yet.

**Where secrets live.** This project folder syncs to OneDrive, so no secret goes in it. Everything secret goes in
`C:\Users\shawn\cvc-golf-private\` (create it in File Explorer, directly in your user folder, **not** inside OneDrive):

| File | What it is |
|------|------------|
| `supabase.env` | one line: `SUPABASE_SERVICE_KEY=<service_role key>` |
| `temp-passwords.txt` | written by `create-auth-users.js` |
| `backups\<date-time>\` | written by `backup-data.js` (contains the old plain-text passwords) |

Both scripts refuse to run if that folder is inside OneDrive. If an old `.env` in the project folder contains a service key, the scripts warn you; move the key and delete that line.

**Season note.** The season is over and no tournament is open, so there are no live lineup saves in this launch. Those tests are in the list at the end ("Once the first 2027 tournament is added").

**Time pressure.** Until step 6 finishes (SQL file 2), the database is still open: anyone with the public key can still read and change the `players` table, including the old plain-text passwords. Do steps 1 to 5 in advance, then do **step 6 in one sitting**.

---

## 1. Backup
1. Create `C:\Users\shawn\cvc-golf-private\`. Inside it create `supabase.env` containing one line: `SUPABASE_SERVICE_KEY=` followed by the key (Supabase dashboard > Project Settings > API > `service_role` > Reveal).
2. In the project folder run `node scripts/backup-data.js`.
   - It writes to `cvc-golf-private\backups\<date-time>\`, re-reads every file, and ends with "Backup verified".
   - `players`, `tournaments`, `golfers` and `lineups` must each show more than 0 rows.
3. Open one file (for example `lineups.json`) and confirm it is not empty.
4. In the Supabase SQL Editor run `supabase/snapshot-current-state.sql`, copy the result into a file and save it in `cvc-golf-private\` (policies, grants, columns).
5. Run `supabase/check-duplicate-lineups.sql`. If it lists rows, the same golfer is in one lineup twice. Fix those first (file 1 skips its duplicate rule and tells you).
- **Undo:** nothing to undo.

## 2. SQL file 1: `supabase/2027-01-auth-setup.sql`
Additive. The live (old) site keeps working.
1. Supabase > SQL Editor > New query > paste the whole file > Run.
2. Expect "Success". A NOTICE about duplicates means one rule was skipped (see step 1.5).
3. Check: `select id, name, auth_user_id, must_change_password from players;` shows the new columns, empty for now.
- **Undo:** run the undo statements in the comment block at the bottom of the file.

## 3. Netlify key (production and branch deploys)
1. Netlify > your site > **Site configuration** > **Environment variables**.
2. **Add a variable** > key `SUPABASE_SERVICE_KEY`, value = the service_role key.
3. In the deploy-context options for that variable (labelled "Scopes" / "Deploy contexts"; wording varies), make it available to **Production** *and* **Branch deploys**. If you only see "All deploy contexts", choose that.
4. Confirm `SUPABASE_URL` is set, or leave it (the project URL is built in).
5. Do not deploy yet.
- **Undo:** delete the variable.

## 4. Create the login accounts
1. `node scripts/create-auth-users.js --dry-run` and read the list (14 players + Guest).
2. `node scripts/create-auth-users.js`
3. **Do not hand out any temporary password yet.** The file `cvc-golf-private\temp-passwords.txt` is for your own testing in step 5 only. Owners get theirs at the end of step 6, after the lockdown and retest pass. Never paste the file into chat or email it to everyone.
4. Safe to run twice. `--reset "Name"` gives one person a new temporary password.
5. Temporary passwords are two easy words and a number, like `birdiemaple47` (no spaces or symbols). **Guest has no password.** Choosing Guest on the login page shows a "View as Guest" button; the site signs Guest in by itself. Guest's hidden account password is random, never shown and never written to the file.
6. `--reset-unchanged` gives a new temporary password to every owner who has not chosen their own yet. It never touches Guest or anyone who already picked a password, and it works with `--dry-run`. It starts `temp-passwords.txt` over so the file only holds the current passwords. You will run it in step 6.9.
- **Undo:** Supabase dashboard > Authentication > Users > delete the accounts, then run `update players set auth_user_id = null, must_change_password = false;`

### Supabase dashboard settings (do these now)
1. Supabase dashboard > **Authentication** > **Sign In / Providers** (labels can vary slightly).
2. Turn **OFF** "Allow new users to sign up".
3. Confirm **Anonymous sign-ins** is OFF.
4. Under **Email**, set the minimum password length to **8**. (Accounts are created already confirmed, and no email is ever sent.)
5. Authentication > **URL Configuration** > Site URL = your live site address.
- **Undo:** switch the settings back.

## 5. Test the login on a Netlify branch deploy (before merging)
The branch deploy talks to the same Supabase project, so steps 2 to 4 must be done first. It does not touch `master` or the live site, and scheduled functions do not run on branch deploys.

**Turn on branch deploys**
1. Netlify > your site > **Site configuration** > **Build & deploy** > **Branches and deploy contexts**.
2. Click **Configure** (or **Edit settings**) next to **Branch deploys**.
3. Choose **Let me add individual branches**, type `secure-login`, and **Save**.
4. Go to **Deploys**. A deploy for `secure-login` appears (it builds from the branch you pushed). Open it. The address looks like `https://secure-login--<your-site-name>.netlify.app`.
5. Check step 3.3 is done: environment variable `SUPABASE_SERVICE_KEY` must include **Branch deploys**. If you changed it after the deploy built, click **Trigger deploy** on that branch.

**Test there (do not save lineups; none is open).** Use only your own temporary password from the file, plus a commissioner login for the other checks (Guest needs no password). Do not give anyone else theirs yet.
1. As yourself with your temporary password: you must be sent to the Account page to choose a new password (8+ characters, different from the temporary one). Then the standings page loads.
2. Log out and back in with the new password. A wrong password shows "Invalid password"; turn Wi-Fi off and try again, and it must say the site could not load the account instead.
3. As Guest: choose Guest on the login page. The password box disappears and the button says "View as Guest". No password change is asked. Pages load. Nothing can be changed. Log in as Guest in two browsers, then log out of one: the other must stay logged in. Switch back to an owner name: the password box returns.
4. As a commissioner: Admin opens. Owners and Guest are sent away from Admin.
5. Old-phone test, in a private window on the **branch** address: open the browser console and run
   `localStorage.setItem('cvc_golf_player', JSON.stringify({id:1,name:'X',is_commissioner:true}))`, then open `/standings.html`. You must land on the login page, and the value is gone.
6. Log out, then open `/standings.html` directly. You must land on the login page.
- **Undo:** nothing live changes. Delete the `secure-login` branch deploy setting if you want.

## 6. Go live: all in one sitting (merge, login test, SQL file 2)
Do not stop between these (6.1 to 6.8). Until 6.5 finishes, the database is still open to the public key.

1. Confirm the step 1 backup and the snapshot exist, and step 5 passed.
2. **Merge** `secure-login` into `master` (after your approval). Wait for the Netlify production deploy to finish.
3. **Login test on the live address:** an owner, the commissioner and Guest log in. Open Account and change a temporary password if one is still set.
   - Phones that still have the old app reload once on their own to the new login page (service worker `cvc-golf-v19`). If a phone still shows the old page, close and reopen the app once.
4. **Check every login is tied to the right internal email, before file 2.** Run this in the SQL Editor. It must return **zero rows**:

```sql
select p.id, p.name, p.auth_user_id, u.email
from public.players p
left join auth.users u on u.id = p.auth_user_id
where u.id is null
   or u.email is distinct from 'p' || p.id || '@players.cvcfantasysports.com';
```

5. **SQL file 2:** paste `supabase/2027-02-lockdown.sql` > Run. The **last query result must be empty (zero rows)**. If it lists anything, stop and use the undo.
6. **Right after file 2, list every commissioner.** Run:

```sql
select p.id, p.name, p.is_commissioner, p.is_guest, p.auth_user_id, u.email,
       (u.email = 'p' || p.id || '@players.cvcfantasysports.com') as email_matches
from public.players p
left join auth.users u on u.id = p.auth_user_id
where p.is_commissioner
order by p.name;
```

   It must show **only Shawn Gidley and Dan Osicki**, each with `is_guest = false`, an `auth_user_id`, and `email_matches = true`. If anyone else appears, or `email_matches` is false or blank, stop and use the undo.

7. **Full retest of every page, three roles** (no lineup saving; none is open). Pages: standings, lineup (view only), live, usage, history, breakdown, weekly results, money, playoffs, salaries, schedule, rules, account, admin (commissioner only).
   - Owner: pages load; others' lineups are not shown for an unlocked tournament; password change works.
   - Commissioner: Admin loads; results, earnings, tournament and SMS tools respond (a failed Twilio send is expected until step 8).
   - Guest: can view, cannot change anything.
   - Logged out (private window): only the login page and the name list.
8. Run `supabase/tests/lineup-security.sql` in the SQL Editor. It uses made-up data and rolls everything back. Expect "98 passed, 0 FAILED". (It may leave small gaps in id numbers; harmless.)
9. **Only now, hand out the temporary passwords.** The lockdown and the retest have passed. **Right before handing them out, run `node scripts/create-auth-users.js --reset-unchanged --dry-run`, read the list, then run `node scripts/create-auth-users.js --reset-unchanged`.** This gives every owner who has not chosen a password a fresh temporary password (never Guest, never anyone who already chose their own) and rewrites `temp-passwords.txt` so it holds only those current passwords; the passwords you used for testing in step 5 stop working. Then give each owner their own temporary password privately. Guest needs no password: anyone can use "View as Guest" on the login page. Each owner must choose their own password at first login. Never paste the file into chat or email it to everyone.
- **Undo for 6.2:** Netlify > Deploys > pick the previous deploy > **Publish deploy**.
- **Undo for 6.5:** run `supabase/rollback-lockdown.sql` (restores the old open policies and standard grants), then undo 6.2.

## 7. SQL file 3 (last SQL step): `supabase/2027-03-drop-passwords.sql`
Permanently removes the old password column. Wait until step 6 has been clean for a few days.
- **Undo:** none for the column itself. Restore from the step 1 backup if ever needed.

## 8. New Twilio token (`TWILIO_AUTH_TOKEN` was removed from Netlify)
Until this is done, reminders and the SMS test will not send. The order matters: the new token is tested on both sites **before** it is promoted, so the old token keeps working until then.
1. Twilio Console > **Account** > **API keys & tokens** (or "Account info") > **Auth Tokens** > create a **Secondary** auth token. Do **not** promote it yet. (Labels vary.)
2. Netlify, **golf** site > Site configuration > Environment variables > set `TWILIO_AUTH_TOKEN` to the secondary token. **Redeploy.**
3. Netlify, **baseball** site > the same variable > the secondary token. **Redeploy.**
4. Test **golf**: log in as the commissioner > Admin > send a test SMS to your own phone.
5. Test **baseball**: send its normal test text.
6. **Only after both texts arrive,** go back to Twilio and **promote** the secondary token to primary. That retires the old token.
7. Send one more text from each site to confirm they still work after the promotion.
- **Undo:** before step 6 nothing is lost (the old token still works): fix the variable and redeploy. After promotion, the old token is gone; create a new secondary token and set it on both sites again.

## 9. Last step: clean up your computer
1. In `C:\Users\shawn\cvc-golf-private\` delete `temp-passwords.txt`, but only after every owner has their password.
2. Delete `supabase.env` (the saved service key). Recreate it only when you next run a script.
3. The `backups` folder holds the old plain-text passwords. Keep it until you are sure nothing needs restoring (a few days after step 7), then delete it too.
4. If an old `.env` in the project folder still has a service key line, delete that line.

---

## Once the first 2027 tournament is added (not part of this launch)
Add the tournament (season 2027), then test with real saves:
- Owner saves a lineup, reloads Lineup, and sees it. Another owner cannot see it before the lock, and can after.
- Replace a lineup; a failed save (over the cap, wrong count) leaves the old lineup in place.
- Duplicate golfer, over $100, usage limit, LIV limit and major limit each give a clear message.
- Saving after the first tee time is refused. Commissioner `admin_save_lineup` still works after the lock.
- Guest cannot save. An owner still on a temporary password cannot save.
- Usage page and Lineup page show the same counts.
- Before the playoffs: fill `playoff_field` for the season (rows of `season, player_id, last_week_alive`), then test an alive owner, an eliminated owner, the tiebreaker rule, and week 27 (4 golfers, $80).
- Reminders: Thursday 6am sends once, and skips owners who already submitted.

## Step two (later)
`standings`, `golfer_usage`, `playoff_results` and `entry_fees` have no `season` column and need one before 2027 data goes in.
