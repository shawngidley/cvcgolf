// Verifies WHO is calling a Netlify function.
//
// The browser sends its Supabase login token as   Authorization: Bearer <token>
// (js/supabase-client.js -> authedFetch). This asks Supabase Auth whether the
// token is real and unexpired, then looks the person up in the players table.
// Nothing the browser says about itself (player id, "I am a commissioner") is trusted.
//
//   const auth = await authenticate(event, supabase, HEADERS);                       // any logged-in user (Guest included)
//   const auth = await authenticate(event, supabase, HEADERS, { commissioner: true }); // commissioner only
//   if (!auth.ok) return auth.response;   // ready-made 401 / 403 response
//
// Call it BEFORE doing any work or returning any cached data.

function reply(statusCode, headers, message) {
  return { statusCode, headers, body: JSON.stringify({ success: false, error: message }) };
}

async function authenticate(event, supabase, headers, options) {
  const commissioner = !!(options && options.commissioner);
  const h = event.headers || {};
  const raw = h.authorization || h.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  if (!match) return { ok: false, response: reply(401, headers, 'You are not logged in.') };

  const { data: userData, error: userError } = await supabase.auth.getUser(match[1]);
  if (userError || !userData || !userData.user) {
    return { ok: false, response: reply(401, headers, 'Your login has expired. Please log in again.') };
  }

  const { data: player, error: playerError } = await supabase
    .from('players')
    .select('id, name, is_commissioner, is_guest')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();
  if (playerError) throw playerError;
  if (!player) return { ok: false, response: reply(401, headers, 'No player is linked to this login.') };

  if (commissioner && (player.is_commissioner !== true || player.is_guest === true)) {
    return { ok: false, response: reply(403, headers, 'Only the commissioner can do that.') };
  }
  return { ok: true, user: userData.user, player };
}

module.exports = { authenticate };
