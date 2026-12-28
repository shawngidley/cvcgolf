'use strict';
/*
 * Where the local scripts keep secrets.
 *
 * This project folder syncs to OneDrive, so NOTHING secret may live in it. The
 * scripts use a separate folder that is not synced:
 *
 *     C:\Users\shawn\cvc-golf-private\
 *         supabase.env             one line:  SUPABASE_SERVICE_KEY=<service_role key>
 *         temp-passwords.txt       written by create-auth-users.js
 *         backups\<date-time>\     written by backup-data.js
 *
 * The scripts REFUSE TO RUN if that folder is inside OneDrive (checked on the
 * real path, so a shortcut/junction into OneDrive does not get around it).
 * CVC_PRIVATE_DIR can point somewhere else (used by the automated tests); the
 * same OneDrive check applies to it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DIR = path.join(os.homedir(), 'cvc-golf-private');   // C:\Users\shawn\cvc-golf-private
const KEY_FILE_NAME = 'supabase.env';

function stop(message) {
  console.error('\nSTOPPED: ' + message + '\n');
  process.exit(1);
}

function oneDriveRoots() {
  const roots = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]
    .filter(Boolean).map(p => path.resolve(p).toLowerCase());
  return roots;
}

function isInsideOneDrive(realDir) {
  const lower = path.resolve(realDir).toLowerCase();
  const parts = lower.split(/[\\/]+/);
  if (parts.some(p => p === 'onedrive' || p.startsWith('onedrive -') || p.startsWith('onedrive-'))) return true;
  return oneDriveRoots().some(root => lower === root || lower.startsWith(root + path.sep));
}

function getPrivateDir() {
  const dir = path.resolve(process.env.CVC_PRIVATE_DIR || DEFAULT_DIR);
  if (!fs.existsSync(dir)) {
    stop(`The private folder does not exist: ${dir}\nCreate it (File Explorer > New folder, in your user folder, NOT inside OneDrive), then put your service key in it as supabase.env:\n  SUPABASE_SERVICE_KEY=your-service-role-key`);
  }
  const real = fs.realpathSync(dir);
  if (isInsideOneDrive(dir) || isInsideOneDrive(real)) {
    stop(`The private folder is inside OneDrive (${real}). OneDrive would upload your secrets. Use a folder that is not synced, for example C:\\Users\\<you>\\cvc-golf-private.`);
  }
  return real;
}

// Reads SUPABASE_SERVICE_KEY (and optional SUPABASE_URL) from <private dir>/supabase.env.
// Never prints the key.
function readSecrets(dir) {
  const file = path.join(dir, KEY_FILE_NAME);
  if (!fs.existsSync(file)) {
    stop(`Missing ${file}\nCreate it with one line:\n  SUPABASE_SERVICE_KEY=your-service-role-key\n(Supabase dashboard > Project Settings > API > service_role > Reveal.)`);
  }
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  if (!out.SUPABASE_SERVICE_KEY) stop(`${file} has no SUPABASE_SERVICE_KEY line.`);
  return out;
}

// Warn (never read) if an old copy of the key is still sitting inside the project.
function warnAboutProjectEnv(projectRoot) {
  const old = path.join(projectRoot, '.env');
  try {
    if (fs.existsSync(old) && /SUPABASE_SERVICE_KEY\s*=/.test(fs.readFileSync(old, 'utf8'))) {
      console.warn('Warning: ' + old + ' contains a service key and this folder syncs to OneDrive.\n         Move the key into your private folder and delete that line from the project .env.\n');
    }
  } catch (e) { /* ignore */ }
}

function jwtRole(key) {
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64').toString('utf8')).role || null; }
  catch (e) { return null; }
}

module.exports = { getPrivateDir, readSecrets, warnAboutProjectEnv, jwtRole, isInsideOneDrive, stop };
