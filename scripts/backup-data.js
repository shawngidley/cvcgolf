#!/usr/bin/env node
/*
 * CVC Fantasy Golf - back up every table in the public schema to JSON files.
 * Run on YOUR computer BEFORE changing the database.
 *
 *   node scripts/backup-data.js        writes to  C:\Users\shawn\cvc-golf-private\backups\<date-time>\
 *
 * SECRETS AND BACKUPS NEVER LIVE IN THE PROJECT FOLDER (it syncs to OneDrive).
 * The service key is read from  cvc-golf-private\supabase.env  and backups are
 * written under  cvc-golf-private\backups\ . The script refuses to run if that
 * folder is inside OneDrive (see scripts/lib/private-folder.js). The players table
 * still contains the old plain-text passwords, so keep the backups private.
 *
 * It then re-reads every file, prints the row count and size of each table, and
 * exits with an error if a file is empty or key tables (players, tournaments,
 * golfers, lineups) have no rows - so "it ran" can't be mistaken for "it worked".
 *
 * Needs cvc-golf-private\supabase.env with SUPABASE_SERVICE_KEY=... (see create-auth-users.js).
 * This saves DATA only. To also record policies and grants, run
 * supabase/snapshot-current-state.sql in the Supabase SQL Editor and save the result.
 */
'use strict';
const fs = require('fs');
const { getPrivateDir, readSecrets, warnAboutProjectEnv, jwtRole } = require('./lib/private-folder');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_URL = 'https://iqahjyoytzhhkvwmujha.supabase.co';
const MUST_HAVE_ROWS = ['players', 'tournaments', 'golfers', 'lineups'];

function fail(message) { console.error('\nSTOPPED: ' + message + '\n'); process.exit(1); }

async function main() {
  const privateDir = getPrivateDir();            // stops here if the folder is missing or inside OneDrive
  warnAboutProjectEnv(ROOT);
  const secrets = readSecrets(privateDir);
  const url = secrets.SUPABASE_URL || DEFAULT_URL;
  const key = secrets.SUPABASE_SERVICE_KEY;
  const role = jwtRole(key);
  if (role && role !== 'service_role') fail(`That key is a "${role}" key. This script needs the service_role key.`);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(privateDir, 'backups', stamp);
  fs.mkdirSync(dir, { recursive: true });

  const headers = { apikey: key, Authorization: 'Bearer ' + key };

  // list tables from the API's own description
  const spec = await fetch(`${url}/rest/v1/`, { headers });
  if (!spec.ok) fail(`Could not reach Supabase (${spec.status}). Check SUPABASE_SERVICE_KEY.`);
  const tables = Object.keys((await spec.json()).definitions || {}).sort();
  if (tables.length === 0) fail('Supabase returned no tables.');

  const summary = [];
  for (const table of tables) {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      const res = await fetch(`${url}/rest/v1/${encodeURIComponent(table)}?select=*`, {
        headers: { ...headers, Range: `${from}-${from + 999}`, 'Range-Unit': 'items' }
      });
      if (!res.ok) fail(`Could not read table "${table}" (${res.status}): ${await res.text()}`);
      const batch = await res.json();
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    const file = path.join(dir, `${table}.json`);
    fs.writeFileSync(file, JSON.stringify(rows, null, 1), { mode: 0o600 });
    summary.push({ table, expected: rows.length, file });
  }

  // verify by reading the files back
  let problems = 0, totalBytes = 0;
  console.log(`\nBackup folder: ${dir}\n`);
  for (const s of summary) {
    const size = fs.statSync(s.file).size;
    const readBack = JSON.parse(fs.readFileSync(s.file, 'utf8')).length;
    totalBytes += size;
    const bad = size <= 2 || readBack !== s.expected || (MUST_HAVE_ROWS.includes(s.table) && readBack === 0);
    if (bad) problems++;
    console.log(`${bad ? 'PROBLEM ' : 'ok      '}${s.table.padEnd(22)} ${String(readBack).padStart(7)} rows  ${String(size).padStart(9)} bytes`);
  }
  console.log(`\n${summary.length} tables, ${totalBytes} bytes total.`);
  if (problems > 0) fail(`${problems} table file(s) look empty or wrong. Do NOT continue until this is fixed.`);
  console.log('Backup verified (every file re-read, row counts match, key tables have data).');
  console.log('Keep this folder PRIVATE - the players file contains the old plain-text passwords.');
}

main().catch(err => fail(err && err.message ? err.message : String(err)));
