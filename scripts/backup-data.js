#!/usr/bin/env node
/*
 * CVC Fantasy Golf - back up every table in the public schema to JSON files.
 * Run on YOUR computer BEFORE changing the database.
 *
 *   node scripts/backup-data.js                 writes to  <your home folder>/cvc-golf-backups/<date-time>/
 *   node scripts/backup-data.js --out D:\safe   writes to  D:\safe\<date-time>\
 *
 * It writes OUTSIDE this project on purpose: the players table still contains the
 * old plain-text passwords, and this project folder syncs to OneDrive. It refuses
 * to write inside the project.
 *
 * It then re-reads every file, prints the row count and size of each table, and
 * exits with an error if a file is empty or key tables (players, tournaments,
 * golfers, lineups) have no rows - so "it ran" can't be mistaken for "it worked".
 *
 * Needs SUPABASE_SERVICE_KEY in the git-ignored .env file (see create-auth-users.js).
 * This saves DATA only. To also record policies and grants, run
 * supabase/snapshot-current-state.sql in the Supabase SQL Editor and save the result.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_URL = 'https://iqahjyoytzhhkvwmujha.supabase.co';
const MUST_HAVE_ROWS = ['players', 'tournaments', 'golfers', 'lineups'];

function fail(message) { console.error('\nSTOPPED: ' + message + '\n'); process.exit(1); }

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

async function main() {
  loadEnvFile(path.join(ROOT, '.env'));
  const url = process.env.SUPABASE_URL || DEFAULT_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) fail('SUPABASE_SERVICE_KEY is not set. Put it in the git-ignored .env file (see scripts/create-auth-users.js).');

  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const base = path.resolve(outIdx >= 0 ? args[outIdx + 1] : path.join(os.homedir(), 'cvc-golf-backups'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(base, stamp);
  const rel = path.relative(ROOT, dir);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) fail('The backup folder is inside the project. Choose a folder outside it with --out.');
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
