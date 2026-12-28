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
 * Rows are read in pages of 1000 ordered by each table's PRIMARY KEY (so no row is
 * repeated or missed between pages). The number of rows saved is compared with the
 * exact count Supabase reports, and the script stops if they differ.
 *
 * It then re-reads every file and prints the row count and size of each table.
 * It exits with an error if a file does not read back to the same row count, or if a
 * required table (players, tournaments, golfers, lineups) is empty. Any other empty
 * table (for example playoff_results) is shown as "empty" and is not a problem.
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

  // The API's own description of every table: its columns and which ones are the primary key.
  const spec = await fetch(`${url}/rest/v1/`, { headers });
  if (!spec.ok) fail(`Could not reach Supabase (${spec.status}). Check SUPABASE_SERVICE_KEY.`);
  const definitions = (await spec.json()).definitions || {};
  const tables = Object.keys(definitions).sort();
  if (tables.length === 0) fail('Supabase returned no tables.');

  // Pages must be read in a FIXED order, or a row can be repeated or missed between
  // pages. Order by the primary key (all its columns, if it has several). PostgREST
  // marks key columns with <pk/> in the column description. A table with no primary
  // key falls back to ordering by every column.
  function orderColumns(table) {
    const props = (definitions[table] && definitions[table].properties) || {};
    const pk = Object.keys(props).filter(c => /<pk\/>/.test(props[c].description || ''));
    return pk.length > 0 ? { cols: pk, isPk: true } : { cols: Object.keys(props).sort(), isPk: false };
  }

  // The exact number of rows Supabase says the table holds (Prefer: count=exact).
  async function exactCount(table, firstCol) {
    const res = await fetch(`${url}/rest/v1/${encodeURIComponent(table)}?select=${encodeURIComponent(firstCol)}`, {
      headers: { ...headers, Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' }
    });
    if (!res.ok && res.status !== 416) fail(`Could not count table "${table}" (${res.status}): ${await res.text()}`);
    const total = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    if (!total) fail(`Supabase did not report a row count for "${table}".`);
    return Number(total[1]);
  }

  const summary = [];
  for (const table of tables) {
    const { cols, isPk } = orderColumns(table);
    if (cols.length === 0) fail(`Could not work out the columns of "${table}".`);
    const order = cols.map(c => encodeURIComponent(c) + '.asc').join(',');

    const rows = [];
    for (let from = 0; ; from += 1000) {
      const res = await fetch(`${url}/rest/v1/${encodeURIComponent(table)}?select=*&order=${order}`, {
        headers: { ...headers, Range: `${from}-${from + 999}`, 'Range-Unit': 'items' }
      });
      // 416 = "that page starts past the last row": the end of the data, not an error.
      if (res.status === 416) break;
      if (!res.ok) fail(`Could not read table "${table}" (${res.status}): ${await res.text()}`);
      const batch = await res.json();
      rows.push(...batch);
      if (batch.length < 1000) break;
    }

    // Compare what was saved with the exact count Supabase reports.
    const reported = await exactCount(table, cols[0]);
    if (rows.length !== reported) {
      fail(`Table "${table}": saved ${rows.length} rows but Supabase reports ${reported}. Nothing should be changing the data while this runs; run the backup again.`);
    }

    const file = path.join(dir, `${table}.json`);
    fs.writeFileSync(file, JSON.stringify(rows, null, 1), { mode: 0o600 });
    summary.push({ table, expected: rows.length, reported, file, orderedBy: isPk ? 'primary key' : 'all columns (no primary key)' });
  }

  // verify by reading the files back
  let problems = 0, totalBytes = 0;
  console.log(`\nBackup folder: ${dir}\n`);
  for (const s of summary) {
    const size = fs.statSync(s.file).size;
    let readBack = -1;
    try { readBack = JSON.parse(fs.readFileSync(s.file, 'utf8')).length; } catch (e) { /* unreadable: counts as a problem below */ }
    totalBytes += size;
    const mustHave = MUST_HAVE_ROWS.includes(s.table);
    // A file that does not read back to the same row count is always a problem.
    // An empty table is only a problem if it is one that must have rows.
    const unreadable = readBack !== s.expected || readBack !== s.reported;
    const emptyButRequired = mustHave && readBack === 0;
    const bad = unreadable || emptyButRequired;
    if (bad) problems++;
    const status = bad ? 'PROBLEM ' : (readBack === 0 ? 'empty   ' : 'ok      ');
    const note = s.orderedBy === 'primary key' ? '' : '  (no primary key: ordered by all columns)';
    console.log(`${status}${s.table.padEnd(22)} ${String(Math.max(readBack, 0)).padStart(7)} rows  ${String(size).padStart(9)} bytes${note}`);
  }
  console.log(`\n${summary.length} tables, ${totalBytes} bytes total.`);
  if (problems > 0) fail(`${problems} table file(s) are wrong or a required table is empty. Do NOT continue until this is fixed.`);
  console.log('Backup verified (every file re-read, row counts match what Supabase reports, required tables have data).');
  console.log('Keep this folder PRIVATE - the players file contains the old plain-text passwords.');
}

main().catch(err => fail(err && err.message ? err.message : String(err)));
