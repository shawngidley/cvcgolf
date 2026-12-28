// Shared Supabase client for Netlify functions.
//
// Uses the SERVICE key only (server side, never sent to a browser). There is
// deliberately NO fallback to the public anon key: after the database lockdown
// the anon key can read nothing, and falling back to it would hide a missing
// key behind confusing empty results. If the key is missing or wrong, the first
// database call throws a clear error that the function's try/catch returns.
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://iqahjyoytzhhkvwmujha.supabase.co';

const MISSING_KEY_MESSAGE =
  'SUPABASE_SERVICE_KEY is not set. In Netlify: Site configuration > Environment variables > add SUPABASE_SERVICE_KEY ' +
  '(Supabase dashboard > Project Settings > API > service_role key), then redeploy.';

function jwtRole(key) {
  try {
    const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64').toString('utf8'));
    return payload.role || null;
  } catch (e) {
    return null;
  }
}

function failingClient(message) {
  return new Proxy({}, { get() { throw new Error(message); } });
}

function getServiceClient() {
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) return failingClient(MISSING_KEY_MESSAGE);
  if (jwtRole(key) === 'anon') {
    return failingClient('SUPABASE_SERVICE_KEY contains the public anon key, not the service_role key. Replace it in Netlify environment variables and redeploy.');
  }
  return createClient(SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

module.exports = { getServiceClient, SUPABASE_URL, jwtRole };
