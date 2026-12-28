#!/usr/bin/env node
/*
 * CVC Fantasy Golf - create login accounts for every player.
 * Run this on YOUR computer. It is never deployed and never runs in a browser.
 *
 *   node scripts/create-auth-users.js              create / link accounts
 *   node scripts/create-auth-users.js --dry-run    show what it WOULD do, change nothing
 *   node scripts/create-auth-users.js --reset "Dave Sutton"
 *                                                  give one player a new temporary password
 *   node scripts/create-auth-users.js --reset-unchanged
 *                                                  new temporary password for EVERY owner who has not
 *                                                  yet chosen their own. Never touches Guest or anyone
 *                                                  who already chose a password. Works with --dry-run.
 *                                                  Starts temp-passwords.txt over (current passwords only).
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
 *   3. sets an easy temporary password (two random words + two digits, like birdiemaple47)
 *      and requires the owner to choose their own at first login. Guest needs NO password:
 *      the site signs Guest in itself (netlify/functions/guest-login.js). The Guest account
 *      still has a long random password nobody ever sees; it is never written to any file.
 *
 * SAFE TO RUN TWICE: players that are already set up are skipped. Passwords are
 * only ever written for accounts created (or reset) in this run. No two owners get the
 * same temporary password in one run.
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
const DEFAULT_URL = 'https://iqahjyoytzhhkvwmujha.supabase.co';
const EMAIL_DOMAIN = 'players.cvcfantasysports.com';   // keep in sync with js/supabase-client.js

function fail(message) {
  console.error('\nSTOPPED: ' + message + '\n');
  process.exit(1);
}

// Easy temporary passwords: two different random words plus a two digit number, all
// lowercase, e.g. birdiemaple47. Common, easy to spell words of 4 to 7 letters.
const WORDS = [
  'apple', 'maple', 'birdie', 'eagle', 'putter', 'fairway', 'green', 'tiger', 'river', 'cloud',
  'sunny', 'happy', 'lucky', 'brave', 'quick', 'smart', 'sweet', 'fresh', 'clean', 'bright',
  'silver', 'golden', 'copper', 'orange', 'purple', 'yellow', 'violet', 'cherry', 'lemon', 'peach',
  'mango', 'melon', 'berry', 'honey', 'sugar', 'butter', 'bread', 'toast', 'pizza',
  'pasta', 'salad', 'candy', 'cookie', 'donut', 'pretzel', 'peanut', 'walnut', 'almond', 'pepper',
  'ginger', 'garlic', 'onion', 'carrot', 'potato', 'tomato', 'bacon', 'steak', 'burger', 'coffee',
  'water', 'juice', 'lake', 'ocean', 'beach', 'island', 'forest', 'meadow', 'valley', 'canyon',
  'desert', 'prairie', 'harbor', 'bridge', 'castle', 'tower', 'garden', 'cabin', 'barn', 'farm',
  'tractor', 'wagon', 'rocket', 'planet', 'comet', 'star', 'moon', 'storm', 'breeze', 'rain',
  'snow', 'frost', 'thunder', 'sunset', 'sunrise', 'summer', 'winter', 'spring', 'autumn', 'april',
  'monday', 'friday', 'sunday', 'dawn', 'dusk', 'night', 'morning', 'evening', 'robin', 'falcon',
  'hawk', 'raven', 'swan', 'duck', 'goose', 'pigeon', 'parrot', 'puffin', 'otter', 'beaver',
  'badger', 'rabbit', 'wolf', 'bear', 'moose', 'bison', 'horse', 'pony', 'zebra', 'panda', 'koala',
  'lion', 'camel', 'turtle', 'dolphin', 'salmon', 'trout', 'whale', 'shark', 'crab', 'daisy',
  'tulip', 'lilac', 'poppy', 'clover', 'willow', 'cedar', 'birch', 'aspen', 'pine', 'acorn',
  'leaf', 'branch', 'rock', 'pebble', 'stone', 'sand', 'dune', 'cliff', 'ridge', 'hill', 'trail',
  'path', 'road', 'train', 'plane', 'boat', 'sail', 'anchor', 'paddle', 'kayak', 'bike', 'wheel',
  'engine', 'gear', 'lamp', 'candle', 'clock', 'watch', 'mirror', 'window', 'door', 'chair',
  'table', 'couch', 'pillow', 'blanket', 'basket', 'bucket', 'jacket', 'boots', 'gloves', 'scarf',
  'ring', 'guitar', 'piano', 'drum', 'flute', 'banjo', 'song', 'music', 'dance', 'smile', 'laugh',
  'story', 'book', 'paper', 'pencil', 'marker', 'crayon', 'paint', 'brush', 'puzzle', 'game',
  'chess', 'cards', 'dice', 'ticket', 'magnet', 'marble', 'coin', 'penny', 'nickel', 'dime'
];

// Two different words + two digits (10-99). `used` (optional Set) holds every password already
// handed out in this run; the result is never one of them and is added to it.
function makePassword(used) {
  for (;;) {
    const first = crypto.randomInt(WORDS.length);
    let second = crypto.randomInt(WORDS.length - 1);
    if (second >= first) second++;                       // guarantees two DIFFERENT words
    const password = WORDS[first] + WORDS[second] + (10 + crypto.randomInt(90));
    if (!used || !used.has(password)) {
      if (used) used.add(password);
      return password;
    }
  }
}

// Guest's password is never used by anyone (the site signs Guest in through
// netlify/functions/guest-login.js) and is never written to any file.
function makeGuestPassword() { return crypto.randomBytes(32).toString('base64url'); }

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

const PASSWORD_FILE_HEADER =
  '# CVC Fantasy Golf temporary passwords. Hand these out, then DELETE THIS FILE.\n' +
  '# Each owner must choose their own password at first login. Guest has no password.\n';

// Does the work. `admin` is a Supabase service client. Throws Error to stop.
async function run(admin, opts) {
  const { dryRun, resetName, resetUnchanged, passwordFile } = opts;
  const log = opts.log || console.log;

  const { data: players, error: playersError } = await admin
    .from('players').select('id, name, is_guest, auth_user_id, must_change_password').order('id');
  if (playersError) throw new Error('Could not read the players table: ' + playersError.message +
    (/auth_user_id|must_change_password/.test(playersError.message) ? '\nDid you run supabase/2027-01-auth-setup.sql first?' : ''));
  if (!players || players.length === 0) throw new Error('The players table is empty.');

  const authUsers = await listAllAuthUsers(admin);
  const byEmail = new Map(authUsers.map(u => [String(u.email || '').toLowerCase(), u]));
  const byId = new Map(authUsers.map(u => [u.id, u]));

  const header = `\n# Run ${new Date().toISOString()}${dryRun ? ' (dry run)' : ''}\n`;
  let created = 0, relinked = 0, reset = 0, skipped = 0, ownerPasswords = 0;
  let headerWritten = false, fileStarted = false;
  const used = new Set();   // owner passwords handed out in this run: no duplicates
  const lines = [];

  // Saves one owner password to the local file. Called right after the password is set.
  function savePassword(name, password) {
    if (resetUnchanged && !fileStarted) {
      // Start over: the file will hold only the passwords set by this run.
      fs.writeFileSync(passwordFile, PASSWORD_FILE_HEADER + header, { mode: 0o600 });
      fileStarted = true;
      headerWritten = true;
    }
    let text = '';
    if (!fs.existsSync(passwordFile) || fs.statSync(passwordFile).size === 0) text += PASSWORD_FILE_HEADER;
    if (!headerWritten) { text += header; headerWritten = true; }
    fs.appendFileSync(passwordFile, text + `${name}\t${password}\n`, { mode: 0o600 });
    ownerPasswords++;
  }

  for (const player of players) {
    const email = emailFor(player.id);
    const isGuestPlayer = player.is_guest === true;
    const mustChange = !isGuestPlayer;
    const linkedUser = player.auth_user_id ? byId.get(player.auth_user_id) : null;
    const emailUser = byEmail.get(email.toLowerCase()) || null;

    let wantsReset = false;
    if (resetUnchanged) {
      if (isGuestPlayer) { skipped++; lines.push(`  skip      ${player.name} (Guest has no password)`); continue; }
      if (player.must_change_password !== true) { skipped++; lines.push(`  skip      ${player.name} (already chose their own password)`); continue; }
      if (!linkedUser && !emailUser) { skipped++; lines.push(`  skip      ${player.name} (no login account yet - run without --reset-unchanged first)`); continue; }
      wantsReset = true;
    } else if (resetName) {
      if (player.name.toLowerCase() !== resetName.toLowerCase()) continue;
      wantsReset = true;
    }

    if (!wantsReset && linkedUser) { skipped++; lines.push(`  skip      ${player.name} (already set up)`); continue; }

    if (dryRun) {
      const action = wantsReset ? 'WOULD RESET' : (emailUser ? 'WOULD RELINK + new temporary password' : 'WOULD CREATE');
      lines.push(`  ${action}  ${player.name}`);
      continue;
    }

    if (resetUnchanged) {
      // Look again right before changing anything: never overwrite a password they chose a moment ago.
      const { data: fresh, error: freshError } = await admin
        .from('players').select('must_change_password, is_guest').eq('id', player.id).single();
      if (freshError) throw new Error(`Could not re-check ${player.name}: ${freshError.message}`);
      if (fresh.is_guest === true || fresh.must_change_password !== true) {
        skipped++; lines.push(`  skip      ${player.name} (already chose their own password)`); continue;
      }
    }

    let action, userId;
    const password = isGuestPlayer ? makeGuestPassword() : makePassword(used);

    if (linkedUser || emailUser) {
      // account exists (reset request, or an earlier run was interrupted before linking): set a fresh password
      const target = linkedUser || emailUser;
      // Start the file over (reset-unchanged) BEFORE the first password is set, so no password is ever unsaved.
      if (resetUnchanged && !fileStarted) {
        fs.writeFileSync(passwordFile, PASSWORD_FILE_HEADER + header, { mode: 0o600 });
        fileStarted = true; headerWritten = true;
      }
      const { error } = await admin.auth.admin.updateUserById(target.id, { password, email_confirm: true });
      if (error) throw new Error(`Could not set a password for ${player.name}: ${error.message}`);
      userId = target.id;
      action = wantsReset ? 'reset' : 'relinked';
    } else {
      const { data, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { player_id: player.id }
      });
      if (error) throw new Error(`Could not create the account for ${player.name}: ${error.message}`);
      userId = data.user.id;
      action = 'created';
    }

    // Save the owner's password to the local file IMMEDIATELY, before anything else can go wrong.
    // (Guest's password is never saved: nobody needs it.)
    if (!isGuestPlayer) savePassword(player.name, password);

    const { error: linkError } = await admin
      .from('players')
      .update({ auth_user_id: userId, must_change_password: mustChange })
      .eq('id', player.id);
    if (linkError) throw new Error(`The login for ${player.name} was created but could not be linked: ${linkError.message}\nRun this script again - it will finish the link and write a new password.`);

    if (action === 'created') created++; else if (action === 'relinked') relinked++; else reset++;
    lines.push(`  ${action.padEnd(9)} ${player.name}${isGuestPlayer ? '  (Guest: no password needed)' : ''}`);
  }

  if (resetName && lines.length === 0) throw new Error(`No player named "${resetName}". Names must match exactly (not case sensitive).`);

  log(lines.join('\n'));
  log(`\n${dryRun ? 'DRY RUN - nothing was changed.' : 'Done.'}  created: ${created}, relinked: ${relinked}, reset: ${reset}, skipped: ${skipped}`);
  if (!dryRun && ownerPasswords > 0) {
    log(`\nTemporary passwords were written to:\n  ${passwordFile}\nGive each owner theirs, then DELETE that file. Passwords are not shown here.`);
  }
  return { created, relinked, reset, skipped, ownerPasswords };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const resetUnchanged = args.includes('--reset-unchanged');
  const resetIdx = args.indexOf('--reset');
  const resetName = resetIdx >= 0 ? args[resetIdx + 1] : null;
  if (resetIdx >= 0 && (!resetName || resetName.startsWith('--'))) fail('--reset needs a player name, e.g.  --reset "Dave Sutton"');
  if (resetIdx >= 0 && resetUnchanged) fail('Use either --reset "Name" or --reset-unchanged, not both.');

  const privateDir = getPrivateDir();            // stops here if the folder is missing or inside OneDrive
  warnAboutProjectEnv(ROOT);
  const secrets = readSecrets(privateDir);
  const url = secrets.SUPABASE_URL || DEFAULT_URL;
  const key = secrets.SUPABASE_SERVICE_KEY;
  const role = jwtRole(key);
  if (role && role !== 'service_role') fail(`That key is a "${role}" key. This script needs the service_role key.`);

  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  await run(admin, { dryRun, resetName, resetUnchanged, passwordFile: path.join(privateDir, 'temp-passwords.txt') });
}

module.exports = { WORDS, makePassword, makeGuestPassword, run };

if (require.main === module) {
  main().catch(err => fail(err && err.message ? err.message : String(err)));
}
