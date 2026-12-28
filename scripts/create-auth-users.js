#!/usr/bin/env node
/*
 * CVC Fantasy Golf - create login accounts for every player.
 * Run this on YOUR computer. It is never deployed and never runs in a browser.
 *
 *   node scripts/create-auth-users.js              create / link accounts
 *   node scripts/create-auth-users.js --dry-run    show what it WOULD do, change nothing
 *   node scripts/create-auth-users.js --reset "Dave Sutton"
 *                                                  give one player a new temporary password
 *
 * SECRETS NEVER LIVE IN THE PROJECT FOLDER (it syncs to OneDrive). Everything goes
 * in  C:\Users\shawn\cvc-golf-private\  (see scripts/lib/private-folder.js):
 *     supabase.env        one line:  SUPABASE_SERVICE_KEY=<service_role key>
 *                         (Supabase > Project Settings > API > service_role > Reveal)
 *     temp-passwords.txt  written by this script
 * The script refuses to run if that folder is inside OneDrive.
 *
 * For each player it:
 *   1. creates a Supabase Auth account with an internal email address
 *      p<id>@players.cvcfantasysports.com (marked confirmed; NO email is ever sent)
 *   2. links it to the player (players.auth_user_id)
 *   3. sets a random temporary password and requires the owner to choose their own
 *      at first login (Guest is exempt; Guest gets a password too, read-only account)
 *
 * SAFE TO RUN TWICE: players that are already set up are skipped. Passwords are
 * only ever written for accounts created (or reset) in this run.
 *
 * Temporary passwords go to cvc-golf-private\temp-passwords.txt. They are NEVER
 * printed to the screen. The service key is never printed or written anywhere.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getPrivateDir, readSecrets, warnAboutProjectEnv, jwtRole } = require('./lib/private-folder');
const { createClient } = require('@supabase/supabase-js');

const ROOT = path.join(__dirname, '..');
let PASSWORD_FILE;   // <private folder>\temp-passwords.txt, set in main()
const DEFAULT_URL = 'https://iqahjyoytzhhkvwmujha.supabase.co';
const EMAIL_DOMAIN = 'players.cvcfantasysports.com';   // keep in sync with js/supabase-client.js

function fail(message) {
  console.error('\nSTOPPED: ' + message + '\n');
  process.exit(1);
}

// 16 characters, no look-alikes (0/O, 1/l/I), cryptographically random.
function makePassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

function emailFor(playerId) { return `p${playerId}@${EMAIL_DOMAIN}`; }

async function listAllAuthUsers(admin) {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error('Could not list existing login accounts: ' + error.message);
    users.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return users;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const resetIdx = args.indexOf('--reset');
  const resetName = resetIdx >= 0 ? args[resetIdx + 1] : null;
  if (resetIdx >= 0 && !resetName) fail('--reset needs a player name, e.g.  --reset "Dave Sutton"');

  const privateDir = getPrivateDir();            // stops here if the folder is missing or inside OneDrive
  warnAboutProjectEnv(ROOT);
  const secrets = readSecrets(privateDir);
  const url = secrets.SUPABASE_URL || DEFAULT_URL;
  const key = secrets.SUPABASE_SERVICE_KEY;
  PASSWORD_FILE = path.join(privateDir, 'temp-passwords.txt');
  const role = jwtRole(key);
  if (role && role !== 'service_role') fail(`That key is a "${role}" key. This script needs the service_role key.`);

  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data: players, error: playersError } = await admin
    .from('players').select('id, name, is_guest, auth_user_id, must_change_password').order('id');
  if (playersError) fail('Could not read the players table: ' + playersError.message +
    (/auth_user_id|must_change_password/.test(playersError.message) ? '\nDid you run supabase/2027-01-auth-setup.sql first?' : ''));
  if (!players || players.length === 0) fail('The players table is empty.');

  const authUsers = await listAllAuthUsers(admin);
  const byEmail = new Map(authUsers.map(u => [String(u.email || '').toLowerCase(), u]));
  const byId = new Map(authUsers.map(u => [u.id, u]));

  const header = `\n# Run ${new Date().toISOString()}${dryRun ? ' (dry run)' : ''}\n`;
  let created = 0, relinked = 0, reset = 0, skipped = 0;
  let headerWritten = false;
  const lines = [];

  for (const player of players) {
    const email = emailFor(player.id);
    const isGuestPlayer = player.is_guest === true;
    const mustChange = !isGuestPlayer;
    const linkedUser = player.auth_user_id ? byId.get(player.auth_user_id) : null;
    const emailUser = byEmail.get(email.toLowerCase()) || null;

    const wantsReset = resetName && player.name.toLowerCase() === resetName.toLowerCase();
    if (resetName && !wantsReset) continue;

    if (!wantsReset && linkedUser) { skipped++; lines.push(`  skip      ${player.name} (already set up)`); continue; }

    let action, userId;
    const password = makePassword();

    if (dryRun) {
      action = wantsReset ? 'WOULD RESET' : (emailUser ? 'WOULD RELINK + new temporary password' : 'WOULD CREATE');
      lines.push(`  ${action}  ${player.name}`);
      continue;
    }

    if (linkedUser || emailUser) {
      // account exists (reset request, or an earlier run was interrupted before linking): set a fresh temporary password
      const target = linkedUser || emailUser;
      const { error } = await admin.auth.admin.updateUserById(target.id, { password, email_confirm: true });
      if (error) fail(`Could not set a password for ${player.name}: ${error.message}`);
      userId = target.id;
      action = wantsReset ? 'reset' : 'relinked';
    } else {
      const { data, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { player_id: player.id }
      });
      if (error) fail(`Could not create the account for ${player.name}: ${error.message}`);
      userId = data.user.id;
      action = 'created';
    }

    // Save the password to the local file IMMEDIATELY, before anything else can go wrong.
    let text = '';
    if (!fs.existsSync(PASSWORD_FILE) || fs.statSync(PASSWORD_FILE).size === 0) {
      text += '# CVC Fantasy Golf temporary passwords. Hand these out, then DELETE THIS FILE.\n# Each owner must choose their own password at first login (Guest excepted).\n';
    }
    if (!headerWritten) { text += header; headerWritten = true; }
    fs.appendFileSync(PASSWORD_FILE, text + `${player.name}\t${password}\n`, { mode: 0o600 });

    const { error: linkError } = await admin
      .from('players')
      .update({ auth_user_id: userId, must_change_password: mustChange })
      .eq('id', player.id);
    if (linkError) fail(`The login for ${player.name} was created but could not be linked: ${linkError.message}\nRun this script again - it will finish the link and write a new password.`);

    if (action === 'created') created++; else if (action === 'relinked') relinked++; else reset++;
    lines.push(`  ${action.padEnd(9)} ${player.name}${isGuestPlayer ? '  (Guest: read-only, not asked to change password)' : ''}`);
  }

  if (resetName && lines.length === 0) fail(`No player named "${resetName}". Names must match exactly (not case sensitive).`);

  console.log(lines.join('\n'));
  console.log(`\n${dryRun ? 'DRY RUN - nothing was changed.' : 'Done.'}  created: ${created}, relinked: ${relinked}, reset: ${reset}, already set up: ${skipped}`);
  if (!dryRun && (created + relinked + reset) > 0) {
    console.log(`\nTemporary passwords were written to:\n  ${PASSWORD_FILE}\nGive each owner theirs, then DELETE that file. Passwords are not shown here.`);
  }
}

main().catch(err => fail(err && err.message ? err.message : String(err)));
