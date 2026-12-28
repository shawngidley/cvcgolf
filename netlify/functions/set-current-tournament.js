// Netlify function - Set current tournament. COMMISSIONER ONLY (login token verified).

const { getServiceClient } = require('./lib/supabase');
const { authenticate } = require('./lib/auth');
const supabase = getServiceClient();   // service key only - no anon fallback

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  // Who is calling? Verified against Supabase Auth BEFORE any work or cached data.
  let auth;
  try {
    auth = await authenticate(event, supabase, HEADERS, { commissioner: true });
  } catch (err) {
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ success: false, error: err.message }) };
  }
  if (!auth.ok) return auth.response;

  try {
    const { tournament_id } = JSON.parse(event.body || '{}');
    if (!tournament_id) {
      return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ success: false, error: 'tournament_id required' }) };
    }

    // Clear is_current from all tournaments
    const { error: clearError } = await supabase
      .from('tournaments')
      .update({ is_current: false })
      .eq('is_current', true);

    if (clearError) throw new Error('Clear failed: ' + clearError.message);

    // Set is_current on the selected tournament
    const { error: setError } = await supabase
      .from('tournaments')
      .update({ is_current: true })
      .eq('id', tournament_id);

    if (setError) throw new Error('Set failed: ' + setError.message);

    return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ success: true }) };
  } catch (err) {
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ success: false, error: err.message }) };
  }
};
