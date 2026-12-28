// Netlify function - Send a test SMS via Twilio. COMMISSIONER ONLY (login token verified).
const { getServiceClient } = require('./lib/supabase');
const { authenticate } = require('./lib/auth');
const supabase = getServiceClient();
exports.handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };

  // Who is calling? Verified against Supabase Auth BEFORE any work or cached data.
  let auth;
  try {
    auth = await authenticate(event, supabase, headers, { commissioner: true });
  } catch (err) {
    return { statusCode: 500, headers: headers, body: JSON.stringify({ success: false, error: err.message }) };
  }
  if (!auth.ok) return auth.response;

  try {
    const { phone_number } = JSON.parse(event.body);

    if (!phone_number) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Phone number required' }) };
    }

    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioPhone = process.env.TWILIO_PHONE_NUMBER;

    if (!accountSid || !authToken || !twilioPhone) {
      return { statusCode: 500, headers, body: JSON.stringify({ error: 'Twilio credentials not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER to Netlify environment variables.' }) };
    }

    const twilio = require('twilio')(accountSid, authToken);

    await twilio.messages.create({
      body: '⛳ CVC Fantasy Golf — Test message! Twilio SMS is working correctly.',
      from: twilioPhone,
      to: phone_number
    });

    return { statusCode: 200, headers, body: JSON.stringify({ success: true, message: `Test SMS sent to ${phone_number}` }) };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
