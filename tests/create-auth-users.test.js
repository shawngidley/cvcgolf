'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WORDS, makePassword, makeGuestPassword, run } = require('../scripts/create-auth-users');

test('word list: 200+ unique lowercase words of 4-7 letters', () => {
  assert.ok(WORDS.length >= 200, 'only ' + WORDS.length);
  assert.equal(new Set(WORDS).size, WORDS.length, 'duplicates');
  for (const w of WORDS) assert.match(w, /^[a-z]{4,7}$/, w);
});

test('word list has nothing offensive', () => {
  // whole words that must never appear, and fragments that must never appear inside any word
  const badWords = ['ass', 'damn', 'hell', 'sex', 'rape', 'kill', 'dead', 'die', 'hate', 'drug', 'porn', 'crap', 'piss', 'cock', 'dick', 'tit', 'butt', 'slut', 'whore', 'gay', 'cum', 'anal', 'gun', 'bomb', 'nude', 'poop', 'screw', 'bang', 'rum', 'beer', 'wine', 'vodka', 'weed', 'pot', 'death', 'blood', 'gunner'];
  const badFragments = ['fuck', 'shit', 'nazi', 'bitch', 'slut', 'whor', 'nigg', 'fagg', 'porn', 'cunt', 'dick', 'cock', 'pussy', 'rape', 'kkk'];
  for (const w of WORDS) {
    assert.ok(!badWords.includes(w), w);
    for (const f of badFragments) assert.ok(!w.includes(f), w + ' contains ' + f);
  }
});

test('makePassword: two different words + two digits, lowercase, no spaces or symbols', () => {
  for (let i = 0; i < 2000; i++) {
    const p = makePassword();
    assert.match(p, /^[a-z]+\d{2}$/);
    const letters = p.slice(0, -2);
    const splits = WORDS.filter(w => letters.startsWith(w) && WORDS.includes(letters.slice(w.length)) && letters.slice(w.length) !== w);
    assert.ok(splits.length >= 1, p + ' is not two different listed words');
    assert.ok(Number(p.slice(-2)) >= 10);
  }
});

test('makePassword never repeats within a run', () => {
  const used = new Set();
  for (let i = 0; i < 5000; i++) makePassword(used);
  assert.equal(used.size, 5000);
});

test('makePassword uses crypto.randomInt, not Math.random', () => {
  const src = fs.readFileSync(path.join(__dirname, '../scripts/create-auth-users.js'), 'utf8');
  assert.match(src, /crypto\.randomInt/);
  assert.ok(!/Math\.random/.test(src));
});

test('guest password is long and random', () => {
  const a = makeGuestPassword(), b = makeGuestPassword();
  assert.ok(a.length >= 40 && a !== b);
});

// ---- fake Supabase admin ----
function fakeAdmin(players, opts = {}) {
  const state = { players: players.map(p => Object.assign({}, p)), users: opts.users ? opts.users.map(u => Object.assign({}, u)) : [], passwords: {}, events: [] };
  let nextId = 1;
  const admin = {
    state,
    from(table) {
      assert.equal(table, 'players');
      const q = { _f: null, _u: null };
      q.select = () => q;
      q.order = () => Promise.resolve({ data: state.players.map(p => Object.assign({}, p)), error: null });
      q.eq = (c, v) => {
        q._f = [c, v];
        if (q._u) return Promise.resolve(apply());
        return q;
      };
      q.single = () => {
        const row = state.players.find(p => p[q._f[0]] === q._f[1]);
        return Promise.resolve({ data: Object.assign({}, row), error: null });
      };
      q.update = (patch) => { q._u = patch; return q; };
      function apply() {
        if (opts.failLink) return { error: { message: 'link failed' } };
        const row = state.players.find(p => p[q._f[0]] === q._f[1]);
        Object.assign(row, q._u);
        state.events.push('link:' + row.name);
        return { error: null };
      }
      return q;
    },
    auth: { admin: {
      async listUsers() { return { data: { users: state.users }, error: null }; },
      async createUser({ email, password }) {
        const u = { id: 'u' + (nextId++), email }; state.users.push(u); state.passwords[u.id] = password;
        state.events.push('create:' + email); return { data: { user: u }, error: null };
      },
      async updateUserById(id, { password }) {
        state.passwords[id] = password; state.events.push('setpw:' + id); return { data: {}, error: null };
      }
    } }
  };
  return admin;
}

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvc-test-'));
  return { dir, file: path.join(dir, 'temp-passwords.txt') };
}

const PLAYERS = [
  { id: 1, name: 'Alice Owner', is_guest: false, auth_user_id: 'ua', must_change_password: true },
  { id: 2, name: 'Bob Owner', is_guest: false, auth_user_id: 'ub', must_change_password: false },   // chose his own
  { id: 3, name: 'Cara Owner', is_guest: false, auth_user_id: 'uc', must_change_password: true },
  { id: 4, name: 'Guest', is_guest: true, auth_user_id: 'ug', must_change_password: true },        // even if flagged true
  { id: 5, name: 'Dan Owner', is_guest: false, auth_user_id: null, must_change_password: true }     // no account yet
];
const USERS = [
  { id: 'ua', email: 'p1@players.cvcfantasysports.com' }, { id: 'ub', email: 'p2@players.cvcfantasysports.com' },
  { id: 'uc', email: 'p3@players.cvcfantasysports.com' }, { id: 'ug', email: 'p4@players.cvcfantasysports.com' }
];
const silent = () => {};

test('--reset-unchanged resets only owners still on a temporary password; never Guest or chosen passwords', async () => {
  const { dir, file } = tmpFile();
  fs.writeFileSync(file, 'OLD CONTENT SHOULD VANISH\nAlice Owner\told-pass\nBob Owner\tbobs-old\n');
  const admin = fakeAdmin(PLAYERS, { users: USERS });
  const r = await run(admin, { resetUnchanged: true, passwordFile: file, log: silent });
  assert.equal(r.reset, 2);
  assert.deepEqual(Object.keys(admin.state.passwords).sort(), ['ua', 'uc']);   // not ub, not ug, no new accounts
  assert.ok(!admin.state.events.some(e => /ub|ug|p2@|p4@|Guest|Bob/.test(e)));
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('OLD CONTENT') && !text.includes('old-pass') && !text.includes('bobs-old'));
  assert.ok(!/^Guest\t/m.test(text) && !text.includes('Bob Owner') && !text.includes('Dan Owner'));
  const rows = text.split('\n').filter(l => l.includes('\t')).map(l => l.split('\t'));
  assert.deepEqual(rows.map(r => r[0]), ['Alice Owner', 'Cara Owner']);
  assert.equal(rows[0][1], admin.state.passwords.ua);
  assert.equal(rows[1][1], admin.state.passwords.uc);
  assert.notEqual(rows[0][1], rows[1][1]);
  // flags unchanged: still must change; Bob and Guest untouched
  assert.equal(admin.state.players.find(p => p.id === 2).must_change_password, false);
  assert.equal(admin.state.players.find(p => p.id === 4).auth_user_id, 'ug');
  fs.rmSync(dir, { recursive: true });
});

test('--reset-unchanged --dry-run changes nothing and leaves the file alone', async () => {
  const { dir, file } = tmpFile();
  fs.writeFileSync(file, 'KEEP ME\n');
  const admin = fakeAdmin(PLAYERS, { users: USERS });
  const out = [];
  await run(admin, { resetUnchanged: true, dryRun: true, passwordFile: file, log: s => out.push(s) });
  assert.deepEqual(admin.state.events, []);
  assert.deepEqual(admin.state.passwords, {});
  assert.equal(fs.readFileSync(file, 'utf8'), 'KEEP ME\n');
  const text = out.join('\n');
  assert.match(text, /WOULD RESET\s+Alice Owner/);
  assert.match(text, /WOULD RESET\s+Cara Owner/);
  assert.ok(!/WOULD RESET\s+(Bob|Guest|Dan)/.test(text));
  fs.rmSync(dir, { recursive: true });
});

test('--reset-unchanged saves each password the moment it is set (before the link update)', async () => {
  const { dir, file } = tmpFile();
  const admin = fakeAdmin(PLAYERS, { users: USERS, failLink: true });
  await assert.rejects(run(admin, { resetUnchanged: true, passwordFile: file, log: silent }), /could not be linked/);
  const row = fs.readFileSync(file, 'utf8').split('\n').find(l => l.startsWith('Alice Owner\t'));
  assert.equal(row.split('\t')[1], admin.state.passwords.ua);
  fs.rmSync(dir, { recursive: true });
});

test('--reset-unchanged with nobody to reset leaves the old file alone', async () => {
  const { dir, file } = tmpFile();
  fs.writeFileSync(file, 'KEEP ME\n');
  const admin = fakeAdmin(PLAYERS.map(p => Object.assign({}, p, { must_change_password: false })), { users: USERS });
  const r = await run(admin, { resetUnchanged: true, passwordFile: file, log: silent });
  assert.equal(r.reset, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'KEEP ME\n');
  fs.rmSync(dir, { recursive: true });
});

test('--reset-unchanged does not overwrite someone who chose a password after the list was read', async () => {
  const { dir, file } = tmpFile();
  const admin = fakeAdmin(PLAYERS, { users: USERS });
  const realFrom = admin.from.bind(admin);
  let first = true;
  admin.from = (t) => { const q = realFrom(t); const order = q.order; q.order = () => { const p = order(); if (first) { first = false; admin.state.players.find(x => x.id === 1).must_change_password = false; } return p; }; return q; };
  // Alice looks "unchanged" in the first read? make the read stale: snapshot is taken in order(), then flip.
  await run(admin, { resetUnchanged: true, passwordFile: file, log: silent });
  assert.ok(!('ua' in admin.state.passwords), 'Alice chose her own password in the meantime');
  assert.ok('uc' in admin.state.passwords);
  fs.rmSync(dir, { recursive: true });
});

test('normal run: owners get unique easy passwords in the file; Guest gets one that is NOT written', async () => {
  const { dir, file } = tmpFile();
  const many = [];
  for (let i = 1; i <= 14; i++) many.push({ id: i, name: 'Owner ' + i, is_guest: false, auth_user_id: null, must_change_password: false });
  many.push({ id: 15, name: 'Guest', is_guest: true, auth_user_id: null, must_change_password: false });
  const admin = fakeAdmin(many);
  const r = await run(admin, { passwordFile: file, log: silent });
  assert.equal(r.created, 15);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!/^Guest\t/m.test(text));
  const rows = text.split('\n').filter(l => l.includes('\t')).map(l => l.split('\t')[1]);
  assert.equal(rows.length, 14);
  assert.equal(new Set(rows).size, 14, 'owners must not share a password');
  rows.forEach(p => assert.match(p, /^[a-z]+\d{2}$/));
  const guestUser = admin.state.users.find(u => u.email === 'p15@players.cvcfantasysports.com');
  const guestPw = admin.state.passwords[guestUser.id];
  assert.ok(guestPw.length >= 40 && !text.includes(guestPw));
  assert.equal(admin.state.players.find(p => p.id === 15).must_change_password, false);
  assert.equal(admin.state.players.find(p => p.id === 1).must_change_password, true);
  fs.rmSync(dir, { recursive: true });
});

test('--reset "Name" still works for one owner and appends', async () => {
  const { dir, file } = tmpFile();
  fs.writeFileSync(file, '# keep\nSomeone\tprev\n');
  const admin = fakeAdmin(PLAYERS, { users: USERS });
  const r = await run(admin, { resetName: 'cara owner', passwordFile: file, log: silent });
  assert.equal(r.reset, 1);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('Someone\tprev') && text.includes('Cara Owner\t'));
  fs.rmSync(dir, { recursive: true });
});
