// Guest sign-in without a password.
//
// POST /api/guest-login  ->  { access_token, refresh_token }  for the Guest account, and ONLY Guest.
//
// The browser sends nothing we use: the body, query string and headers are ignored on purpose, so
// nobody can ask for a different account. The server alone decides who gets signed in:
//   1. find the ONE player with is_guest = true that is not a commissioner (anything else: stop)
//   2. get that player's login account (auth_user_id) and check it is really theirs
//   3. make a one-time login link for it (auth.admin.generateLink) and exchange the hashed token
//      right here with verifyOtp on a SEPARATE client that uses the PUBLIC anon key, so the
//      service client never takes on the guest session
//   4. check the session that came back belongs to that Guest account
// If the exchange fails it retries once with a fresh token (two guests arriving at the same moment
// can cancel each other's token). The link and the tokens are never logged, and never returned in
// an error.
const { createClient } = require('@supabase/supabase-js');
const { getServiceClient, SUPABASE_URL, jwtRole } = require('./lib/supabase');

// The anon key is public (the same one the browser uses); this default matches js/supabase-client.js.
const DEFAULT_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlxYWhqeW95dHpoaGt2d211amhhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1NjkwNTgsImV4cCI6MjA5MTE0NTA1OH0.kki64pr4YG3aQufc3n4nn2KDpmzURYDLx7_zYneoyKY';
const EMAIL_DOMAIN = 'players.cvcfantasysports.com';   // keep in sync with js/supabase-client.js

const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store'
};

function respond(statusCode, body, extraHeaders) {
  return { statusCode, headers: Object.assign({}, HEADERS, extraHeaders || {}), body: JSON.stringify(body) };
}

const UNAVAILABLE = 'Guest view is not available right now.';

// A fresh client for the token exchange. Must be the public anon key: if anything else (for
// example the service key pasted into the wrong variable) is configured, refuse.
function createAnonClient() {
  const key = process.env.SUPABASE_ANON_KEY || DEFAULT_ANON_KEY;
  if (jwtRole(key) !== 'anon') throw new Error('guest-login: the key for the token exchange is not the public anon key');
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}

// Errors are logged by stage and status only; never the error text, link or tokens.
function logFailure(stage, error) {
  const detail = error && (error.code || error.status) ? ` (${String(error.code || error.status).slice(0, 40)})` : '';
  console.error('guest-login failed at: ' + stage + detail);
}

// One try: new one-time token, exchange it, confirm whose session it is.
async function exchangeOnce(service, createAnon, email, guestUserId) {
  const { data: link, error: linkError } = await service.auth.admin.generateLink({ type: 'magiclink', email });
  const tokenHash = link && link.properties && link.properties.hashed_token;
  if (linkError || !tokenHash) { logFailure('generateLink', linkError); return null; }

  // A new client every time, kept apart from the service client.
  const anon = createAnon();
  const { data, error } = await anon.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });
  const session = data && data.session;
  if (error || !session || !session.access_token || !session.refresh_token) { logFailure('verifyOtp', error); return null; }

  // Never hand out a session for anyone but the Guest account.
  if (!session.user || session.user.id !== guestUserId || !data.user || data.user.id !== guestUserId) {
    console.error('guest-login failed at: session did not belong to the Guest account');
    return null;
  }
  return { access_token: session.access_token, refresh_token: session.refresh_token };
}

function createHandler(deps) {
  const getService = (deps && deps.getServiceClient) || getServiceClient;
  const createAnon = (deps && deps.createAnonClient) || createAnonClient;

  return async function handler(event) {
    if (!event || event.httpMethod !== 'POST') {
      return respond(405, { success: false, error: 'POST only.' }, { Allow: 'POST' });
    }
    // Nothing from the browser is read past this point (no body, no query, no headers).

    try {
      const service = getService();

      const { data: rows, error: playersError } = await service
        .from('players')
        .select('id, auth_user_id, is_guest, is_commissioner')
        .eq('is_guest', true)
        .or('is_commissioner.is.null,is_commissioner.eq.false');
      if (playersError) { logFailure('players', playersError); return respond(503, { success: false, error: UNAVAILABLE }); }

      // Re-check in code too: exactly one Guest, never a commissioner.
      const guests = (rows || []).filter(p => p && p.is_guest === true && p.is_commissioner !== true);
      if (guests.length !== 1 || (rows || []).length !== 1) {
        console.error(`guest-login stopped: expected exactly one Guest, found ${guests.length}`);
        return respond(500, { success: false, error: UNAVAILABLE });
      }
      const guest = guests[0];
      if (!guest.auth_user_id) {
        console.error('guest-login stopped: the Guest player has no login account');
        return respond(500, { success: false, error: UNAVAILABLE });
      }

      const { data: userData, error: userError } = await service.auth.admin.getUserById(guest.auth_user_id);
      const user = userData && userData.user;
      if (userError || !user || user.id !== guest.auth_user_id || !user.email) {
        logFailure('getUserById', userError);
        return respond(503, { success: false, error: UNAVAILABLE });
      }
      // The login account must be the one created for this player.
      if (String(user.email).toLowerCase() !== `p${guest.id}@${EMAIL_DOMAIN}`) {
        console.error('guest-login stopped: the Guest login account does not match the Guest player');
        return respond(500, { success: false, error: UNAVAILABLE });
      }

      // Try, then try once more with a new token.
      let tokens = await exchangeOnce(service, createAnon, user.email, guest.auth_user_id);
      if (!tokens) tokens = await exchangeOnce(service, createAnon, user.email, guest.auth_user_id);
      if (!tokens) return respond(503, { success: false, error: UNAVAILABLE });

      return respond(200, { access_token: tokens.access_token, refresh_token: tokens.refresh_token });
    } catch (e) {
      logFailure('unexpected', e && { code: e.code, status: e.status });
      return respond(500, { success: false, error: UNAVAILABLE });
    }
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
