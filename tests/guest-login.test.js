'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../netlify/functions/guest-login');

const GUEST_ID = 15;
const GUEST_UID = 'uid-guest';
const GUEST_EMAIL = `p${GUEST_ID}@players.cvcfantasysports.com`;
const SECRET_HASH = 'HASHED-TOKEN-SECRET';
const SECRET_ACCESS = 'ACCESS-TOKEN-SECRET';
const SECRET_REFRESH = 'REFRESH-TOKEN-SECRET';

// Fake service client. Only the calls guest-login is allowed to make exist; anything else throws.
function fakeService(opts = {}) {
  const calls = { filters: [], generateLink: [], getUserById: [] };
  let n = 0;
  const rows = opts.rows || [{ id: GUEST_ID, auth_user_id: GUEST_UID, is_guest: true, is_commissioner: false }];
  const query = {
    select(cols) { calls.select = cols; return query; },
    eq(c, v) { calls.filters.push(['eq', c, v]); return query; },
    or(expr) { calls.filters.push(['or', expr]); return query; },
    then(res) { res(opts.playersError ? { data: null, error: opts.playersError } : { data: rows, error: null }); }
  };
  return {
    calls,
    from(table) { assert.equal(table, 'players'); return query; },
    auth: { admin: {
      async getUserById(id) {
        calls.getUserById.push(id);
        return { data: { user: { id: opts.userId || id, email: opts.email || GUEST_EMAIL } }, error: null };
      },
      async generateLink(args) {
        calls.generateLink.push(args);
        n++;
        return { data: { properties: { hashed_token: `${SECRET_HASH}-${n}`, action_link: 'https://LINK-SECRET' } }, error: null };
      }
    } }
  };
}

function fakeAnon(results, record) {
  return () => ({ auth: { async verifyOtp(args) {
    record.push(args);
    const r = results.shift();
    return r;
  } } });
}
const goodSession = (uid = GUEST_UID) => ({
  data: { user: { id: uid }, session: { access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH, user: { id: uid } } }, error: null
});
const failed = { data: { user: null, session: null }, error: { status: 403, code: 'otp_expired', message: `token ${SECRET_HASH}-1 is bad` } };

function quiet() {
  const logs = [];
  const orig = { error: console.error, log: console.log, warn: console.warn };
  console.error = console.log = console.warn = (...a) => logs.push(a.join(' '));
  return { logs, restore() { Object.assign(console, orig); } };
}

const post = (extra) => Object.assign({ httpMethod: 'POST', headers: {}, body: null }, extra);

test('only POST is accepted, and nothing is touched otherwise', async () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH']) {
    const svc = fakeService();
    const h = createHandler({ getServiceClient: () => { throw new Error('must not be called'); }, createAnonClient: () => { throw new Error('must not be called'); } });
    const res = await h({ httpMethod: method });
    assert.equal(res.statusCode, 405, method);
    assert.equal(res.headers.Allow, 'POST');
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(svc.calls.generateLink.length, 0);
  }
});

test('success returns only the two tokens, with Cache-Control: no-store', async () => {
  const svc = fakeService(); const otp = [];
  const res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([goodSession()], otp) })(post());
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.deepEqual(JSON.parse(res.body), { access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH });
  assert.equal(svc.calls.generateLink.length, 1);
  assert.deepEqual(svc.calls.generateLink[0], { type: 'magiclink', email: GUEST_EMAIL });
  assert.deepEqual(otp, [{ token_hash: `${SECRET_HASH}-1`, type: 'magiclink' }]);
  assert.ok(!res.body.includes('LINK-SECRET'));
});

test('anything the browser sends is ignored', async () => {
  const svc = fakeService(); const otp = [];
  const evil = post({
    body: JSON.stringify({ email: 'p1@players.cvcfantasysports.com', player_id: 1, user_id: 'uid-commissioner', is_commissioner: true, type: 'recovery' }),
    queryStringParameters: { email: 'p1@players.cvcfantasysports.com', id: '1' },
    headers: { authorization: 'Bearer something', 'x-player-id': '1' }
  });
  const res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([goodSession()], otp) })(evil);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(svc.calls.getUserById, [GUEST_UID]);
  assert.deepEqual(svc.calls.generateLink, [{ type: 'magiclink', email: GUEST_EMAIL }]);
});

test('malformed body does not matter (never parsed)', async () => {
  const svc = fakeService();
  const res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([goodSession()], []) })(post({ body: '{not json', isBase64Encoded: true }));
  assert.equal(res.statusCode, 200);
});

test('looks up only is_guest = true and not-a-commissioner', async () => {
  const svc = fakeService(); await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([goodSession()], []) })(post());
  assert.deepEqual(svc.calls.filters, [['eq', 'is_guest', true], ['or', 'is_commissioner.is.null,is_commissioner.eq.false']]);
});

test('stops unless EXACTLY one Guest is found (0, 2, commissioner-guest, no login account)', async () => {
  const guest = { id: GUEST_ID, auth_user_id: GUEST_UID, is_guest: true, is_commissioner: false };
  const cases = {
    none: [],
    two: [guest, Object.assign({}, guest, { id: 16, auth_user_id: 'uid-2' })],
    commissionerGuest: [Object.assign({}, guest, { is_commissioner: true })],
    notGuest: [Object.assign({}, guest, { is_guest: false })],
    noAccount: [Object.assign({}, guest, { auth_user_id: null })]
  };
  for (const [name, rows] of Object.entries(cases)) {
    const svc = fakeService({ rows }); const q = quiet();
    let res;
    try { res = await createHandler({ getServiceClient: () => svc, createAnonClient: () => { throw new Error('must not exchange'); } })(post()); } finally { q.restore(); }
    assert.equal(res.statusCode, 500, name);
    assert.equal(svc.calls.generateLink.length, 0, name + ': no link may be made');
    assert.ok(!/token|access_token/.test(res.body), name);
  }
});

test('stops if the login account is not the Guest player\'s account', async () => {
  const q = quiet();
  try {
    for (const opts of [{ email: 'p1@players.cvcfantasysports.com' }, { email: 'someone@example.com' }, { userId: 'uid-other' }]) {
      const svc = fakeService(opts);
      const res = await createHandler({ getServiceClient: () => svc, createAnonClient: () => { throw new Error('must not exchange'); } })(post());
      assert.notEqual(res.statusCode, 200);
      assert.equal(svc.calls.generateLink.length, 0);
    }
  } finally { q.restore(); }
});

test('exchange uses the separate anon client; the service client never exchanges or signs in', async () => {
  const svc = fakeService();
  // fakeService has no verifyOtp / signIn* / setSession: using any of them on it would throw.
  assert.equal(typeof svc.auth.verifyOtp, 'undefined');
  assert.equal(typeof svc.auth.setSession, 'undefined');
  const otp = [];
  let anonMade = 0;
  const res = await createHandler({ getServiceClient: () => svc, createAnonClient: () => { anonMade++; return fakeAnon([goodSession()], otp)(); } })(post());
  assert.equal(res.statusCode, 200);
  assert.equal(anonMade, 1);
});

test('one failed exchange is retried once with a NEW token', async () => {
  const svc = fakeService(); const otp = [];
  const res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([failed, goodSession()], otp) })(post());
  assert.equal(res.statusCode, 200);
  assert.equal(svc.calls.generateLink.length, 2);
  assert.equal(otp.length, 2);
  assert.notEqual(otp[0].token_hash, otp[1].token_hash);
});

test('two failures: generic error, no tokens/links anywhere, nothing logged but a stage', async () => {
  const svc = fakeService(); const otp = []; const q = quiet(); let res;
  try { res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([failed, failed], otp) })(post()); } finally { q.restore(); }
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(otp.length, 2, 'only one retry');
  assert.equal(svc.calls.generateLink.length, 2);
  const everything = res.body + q.logs.join('\n');
  for (const secret of [SECRET_HASH, 'LINK-SECRET', SECRET_ACCESS, SECRET_REFRESH]) assert.ok(!everything.includes(secret), 'leaked ' + secret);
  assert.deepEqual(JSON.parse(res.body), { success: false, error: 'Guest view is not available right now.' });
});

test('NEVER returns a session for anyone but Guest', async () => {
  for (const wrong of [
    goodSession('uid-commissioner'),
    { data: { user: { id: GUEST_UID }, session: { access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH, user: { id: 'uid-commissioner' } } }, error: null },
    { data: { user: { id: 'uid-commissioner' }, session: { access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH, user: { id: GUEST_UID } } }, error: null },
    { data: { user: null, session: { access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH } }, error: null },
    { data: { user: { id: GUEST_UID }, session: { access_token: SECRET_ACCESS } }, error: null },
    { data: { user: { id: GUEST_UID }, session: null }, error: null }
  ]) {
    const svc = fakeService(); const q = quiet(); let res;
    try { res = await createHandler({ getServiceClient: () => svc, createAnonClient: fakeAnon([wrong, wrong], []) })(post()); } finally { q.restore(); }
    assert.notEqual(res.statusCode, 200);
    assert.ok(!res.body.includes(SECRET_ACCESS) && !res.body.includes(SECRET_REFRESH));
  }
});

test('the exchange refuses a key that is not the public anon key', async () => {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const serviceLike = `${b64({ alg: 'HS256' })}.${b64({ role: 'service_role' })}.sig`;
  const old = process.env.SUPABASE_ANON_KEY;
  process.env.SUPABASE_ANON_KEY = serviceLike;
  const q = quiet(); let res;
  try {
    // real createAnonClient (no override) must refuse
    res = await createHandler({ getServiceClient: () => fakeService() })(post());
  } finally { q.restore(); if (old === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = old; }
  assert.notEqual(res.statusCode, 200);
  assert.ok(!res.body.includes('service_role'));
});

test('the default public key really is an anon key', () => {
  const src = require('node:fs').readFileSync(require.resolve('../netlify/functions/guest-login'), 'utf8');
  const key = /DEFAULT_ANON_KEY = '([^']+)'/.exec(src)[1];
  assert.equal(JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role, 'anon');
});

test('guest-login source never uses the service client for sign-in or logs link/tokens', () => {
  const src = require('node:fs').readFileSync(require.resolve('../netlify/functions/guest-login'), 'utf8');
  assert.ok(!/service\.auth\.(verifyOtp|setSession|signIn)/.test(src));
  assert.ok(!/console\.(log|info|debug)/.test(src));
  assert.ok(!/event\.body|queryStringParameters|JSON\.parse/.test(src), 'must not read anything from the request');
});
