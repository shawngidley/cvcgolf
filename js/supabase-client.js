// CVC Fantasy Golf - Supabase Client + login session
console.log('[supabase-client] script loaded, initializing...');

// Hardcoded (not env vars) since this is a static site with no build step -
// the anon key is safe to expose client-side ONLY because the database is locked
// down with row level security (supabase/2027-02-lockdown.sql). Never put the
// service key in any file that is served to the browser.
const SUPABASE_URL = 'https://iqahjyoytzhhkvwmujha.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlxYWhqeW95dHpoaGt2d211amhhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1NjkwNTgsImV4cCI6MjA5MTE0NTA1OH0.kki64pr4YG3aQufc3n4nn2KDpmzURYDLx7_zYneoyKY';

let supabaseClient = null;

// ===========================================================================
// LOGIN SESSION - one shared step every page waits for
//
// The REAL proof of who someone is = the Supabase Auth session + the database
// (get_my_profile()). Nothing in localStorage that the user can edit is trusted.
//
// Every page script starts with:   await window.cvcReady;
//   - resolves with the player object once the session is loaded
//   - on a page that needs a login and has none, it sends the browser to the
//     login page and NEVER resolves, so the page code simply stops (no blank
//     page, no half-loaded data)
//   - the login page gets null (or the player, if already logged in)
// ===========================================================================
const LEGACY_PLAYER_KEY = 'cvc_golf_player';   // old (insecure) login storage - always wiped
const PLAYER_EMAIL_DOMAIN = 'players.cvcfantasysports.com';   // internal only; nobody ever sees or receives mail here
function playerLoginEmail(playerId) { return 'p' + playerId + '@' + PLAYER_EMAIL_DOMAIN; }

let currentPlayer = null;   // { id, name, is_commissioner, is_guest, must_change_password } - set by startSession()
let _resolveCvcReady;
window.cvcReady = new Promise(resolve => { _resolveCvcReady = resolve; });

function pageName() {
  const p = window.location.pathname;
  const last = p.substring(p.lastIndexOf('/') + 1);
  if (last === '') return 'index.html';
  return last.endsWith('.html') ? last : last + '.html';   // Netlify also serves /account for /account.html
}
function isLoginPage() { return pageName() === 'index.html'; }

// Escape database text before putting it into HTML.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Returns { player, error }. player is null when there is no profile row for
// this login (account deleted / not linked); error is set for network problems.
async function fetchMyProfile() {
  const { data, error } = await supabaseClient.rpc('get_my_profile');
  if (error) return { player: null, error };
  const row = Array.isArray(data) ? data[0] : data;
  return { player: row ? {
    id: row.id, name: row.name,
    is_commissioner: row.is_commissioner === true && row.is_guest !== true,
    is_guest: row.is_guest === true,
    must_change_password: row.must_change_password === true
  } : null, error: null };
}

async function startSession() {
  try { localStorage.removeItem(LEGACY_PLAYER_KEY); } catch (e) { /* ignore */ }

  let player = null;
  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    if (sessionData && sessionData.session) {
      const result = await fetchMyProfile();
      if (result.error) {
        // Could not reach the database. Do NOT log them out - just say so.
        showConnectionBanner('Could not load your account. Check your connection and refresh.');
        return;
      }
      player = result.player;
      if (!player) await supabaseClient.auth.signOut({ scope: 'local' });   // session for an account that no longer exists
    }
  } catch (e) {
    console.error('[supabase-client] session load failed', e);
    showConnectionBanner('Could not load your account. Check your connection and refresh.');
    return;
  }
  currentPlayer = player;

  // If they log out in another tab, leave this one too.
  supabaseClient.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && currentPlayer && !isLoginPage()) {
      currentPlayer = null;
      window.location.replace('index.html');
    }
  });

  if (isLoginPage()) { _resolveCvcReady(player); return; }

  if (!player) { window.location.replace('index.html'); return; }   // never resolves - page code stops

  // Temporary password: must choose their own before anything else.
  if (player.must_change_password && pageName() !== 'account.html') {
    window.location.replace('account.html?change=1');
    return;
  }
  _resolveCvcReady(player);
}

function authReady() { return window.cvcReady; }
function getCurrentPlayer() { return currentPlayer; }
function isGuest() { return currentPlayer ? currentPlayer.is_guest === true : false; }
function requireLogin() {
  if (!currentPlayer) { window.location.replace('index.html'); return null; }
  return currentPlayer;
}

async function getAccessToken() {
  if (!supabaseClient) return null;
  const { data } = await supabaseClient.auth.getSession();
  return data && data.session ? data.session.access_token : null;
}

// fetch() for the Netlify functions: always sends the login token.
async function authedFetch(url, options) {
  const token = await getAccessToken();
  if (!token) { window.location.replace('index.html'); throw new Error('Not logged in'); }
  const opts = Object.assign({}, options || {});
  opts.headers = Object.assign({}, opts.headers || {}, { 'Authorization': 'Bearer ' + token });
  const res = await fetch(url, opts);
  if (res.status === 401) {
    await supabaseClient.auth.signOut({ scope: 'local' });
    window.location.replace('index.html');
    throw new Error('Your login expired. Please log in again.');
  }
  return res;
}

async function signInPlayer(playerId, password) {
  const { error } = await supabaseClient.auth.signInWithPassword({ email: playerLoginEmail(playerId), password });
  if (error) return { player: null, error };
  const result = await fetchMyProfile();
  if (result.error || !result.player) {
    await supabaseClient.auth.signOut({ scope: 'local' });
    return { player: null, error: result.error || new Error('No player is linked to this login.') };
  }
  currentPlayer = result.player;
  return { player: result.player, error: null };
}

// Guest needs no password: the server (netlify/functions/guest-login.js) decides who Guest is
// and hands back that one account's session tokens. Nothing about WHO is sent from here.
async function signInGuest() {
  try {
    const res = await fetch('/api/guest-login', { method: 'POST', cache: 'no-store' });
    if (!res.ok) return { player: null, error: new Error('Guest login failed') };
    const tokens = await res.json();
    if (!tokens || !tokens.access_token || !tokens.refresh_token) return { player: null, error: new Error('Guest login failed') };
    const { error } = await supabaseClient.auth.setSession({
      access_token: tokens.access_token, refresh_token: tokens.refresh_token
    });
    if (error) return { player: null, error };
    const result = await fetchMyProfile();
    if (result.error || !result.player || result.player.is_guest !== true) {
      // Whatever session this is, it is not a Guest view: drop it on this device only.
      await supabaseClient.auth.signOut({ scope: 'local' });
      return { player: null, error: result.error || new Error('Guest login failed') };
    }
    currentPlayer = result.player;
    return { player: result.player, error: null };
  } catch (e) {
    return { player: null, error: e };
  }
}

async function signOutPlayer() {
  currentPlayer = null;
  try { localStorage.removeItem(LEGACY_PLAYER_KEY); } catch (e) { /* ignore */ }
  // scope 'local': log out THIS device only. The default would log the account out everywhere,
  // so one Guest logging out would kick every other Guest off.
  try { await supabaseClient.auth.signOut({ scope: 'local' }); } catch (e) { /* ignore */ }
  window.location.replace('index.html');
}

// Weeks 22-27 are the playoffs; only these 6 qualifiers play, so league-wide
// usage counts (salaries, breakdown) must exclude everyone else during those weeks.
const PLAYOFF_WEEK_START = 22;
const PLAYOFF_QUALIFIER_NAMES = ['Steve Walker', 'David Sotka', 'Dave Sutton', 'Scott Nelson', 'Joe Cas', 'Shawn Gidley'];

// Determines who is still contesting the playoffs for a given tournament
// week: all 6 qualifiers during the semifinal (22-24), the top 3 semifinal
// finishers during the Week 25 elimination round, and the 2 elimination-round
// survivors during the championship (26-27). Mirrors the bracket math in
// playoffs.js - kept separate (rather than shared) since that page has its
// own rendering needs. Returns a Set of player_ids, or null outside the
// playoffs. Local consts are function-scoped so they don't clash with
// playoffs.js's own top-level SEMIFINAL_WEEKS/REG_SEASON_BONUS_CAP when both
// scripts share a page.
async function computePlayoffField(weekNumber) {
  if (weekNumber < PLAYOFF_WEEK_START) return null;

  const { data: players } = await supabaseClient.from('players').select('id, name').neq('is_guest', true);
  const qualifiers = (players || []).filter(p => PLAYOFF_QUALIFIER_NAMES.includes(p.name));
  const qualifierIds = new Set(qualifiers.map(p => p.id));

  if (weekNumber <= 24) return qualifierIds;

  const SEMIFINAL_WEEKS = [22, 23, 24];
  const REG_SEASON_BONUS_CAP = 400000;

  const { data: tournaments } = await supabaseClient
    .from('tournaments')
    .select('id, week_number, is_complete, picks_locked, first_tee_time')
    .order('week_number');
  const now = new Date();
  const started = t => t.is_complete || t.picks_locked || (t.first_tee_time && new Date(t.first_tee_time) <= now);

  const regSeasonT = (tournaments || []).filter(t => t.week_number <= 21);
  const regStartedT = regSeasonT.filter(started);
  const semiT = (tournaments || []).filter(t => SEMIFINAL_WEEKS.includes(t.week_number));
  const week25T = (tournaments || []).find(t => t.week_number === 25);

  const relevantIds = [...regStartedT, ...semiT, ...(week25T ? [week25T] : [])].map(t => t.id);

  let scores = [];
  for (let from = 0; ; from += 1000) {
    const { data: batch } = await supabaseClient
      .from('weekly_scores')
      .select('player_id, tournament_id, total_earnings')
      .in('tournament_id', relevantIds)
      .range(from, from + 999);
    if (!batch || batch.length === 0) break;
    scores = scores.concat(batch);
    if (batch.length < 1000) break;
  }
  const scoreMap = {};
  scores.forEach(s => { scoreMap[`${s.player_id}-${s.tournament_id}`] = parseFloat(s.total_earnings || 0); });

  const { data: playoffResults } = await supabaseClient.from('playoff_results').select('player_id, round, tiebreaker_earnings');
  const tiebreakerMap = {};
  (playoffResults || []).forEach(r => { tiebreakerMap[`${r.player_id}-${r.round}`] = parseFloat(r.tiebreaker_earnings || 0); });
  const tiebreakerFor = (playerId, rounds) => rounds.reduce((sum, round) => sum + (tiebreakerMap[`${playerId}-${round}`] || 0), 0);

  const regStandings = (players || []).map(p => {
    const total = regStartedT.reduce((sum, t) => sum + (scoreMap[`${p.id}-${t.id}`] || 0), 0);
    return { player_id: p.id, total };
  }).sort((a, b) => b.total - a.total);

  const seed1Id = regStandings[0]?.player_id;
  const seed1Bonus = Math.max(0, Math.min(REG_SEASON_BONUS_CAP, (regStandings[0]?.total || 0) - (regStandings[1]?.total || 0)));

  const semiComplete = semiT.length === SEMIFINAL_WEEKS.length && semiT.every(t => t.is_complete);

  const semiResults = qualifiers.map(sf => {
    const weekTotals = semiT.map(t => started(t) ? (scoreMap[`${sf.id}-${t.id}`] || 0) : null);
    const isSeed1 = sf.id === seed1Id && seed1Bonus > 0;
    if (isSeed1) weekTotals[0] = (weekTotals[0] || 0) + seed1Bonus;
    const total = weekTotals.reduce((sum, v) => sum + (v || 0), 0);
    return { player_id: sf.id, total, tiebreaker: tiebreakerFor(sf.id, ['semifinal']) };
  });
  semiResults.sort((a, b) => (b.total - a.total) || (b.tiebreaker - a.tiebreaker));

  // Semifinal not finished yet - can't know the top 3, fall back to all 6.
  if (!semiComplete) return qualifierIds;

  const finalistIds = new Set(semiResults.slice(0, 3).map(r => r.player_id));

  if (weekNumber === 25) return finalistIds;

  // Week 25 not finished yet - can't know the 2 survivors, fall back to the 3 finalists.
  if (!week25T || !week25T.is_complete) return finalistIds;

  const elimResults = [...finalistIds].map(pid => ({
    player_id: pid,
    wk1: scoreMap[`${pid}-${week25T.id}`] || 0,
    tiebreaker: tiebreakerFor(pid, ['finals_w1'])
  }));
  elimResults.sort((a, b) => (b.wk1 - a.wk1) || (b.tiebreaker - a.tiebreaker));

  return new Set(elimResults.slice(0, 2).map(r => r.player_id));
}

function showConnectionBanner(message) {
  let banner = document.getElementById('supabaseErrorBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'supabaseErrorBanner';
    banner.style.cssText = 'position:fixed; top:0; left:0; right:0; z-index:99999; background:#c0392b; color:#fff; padding:0.6rem 1rem; text-align:center; font-family:-apple-system,BlinkMacSystemFont,sans-serif; font-size:0.85rem; font-weight:600; box-shadow:0 2px 8px rgba(0,0,0,0.3);';
    const attach = () => document.body && document.body.prepend(banner);
    if (document.body) attach(); else document.addEventListener('DOMContentLoaded', attach);
  }
  banner.textContent = message;
}

function hideConnectionBanner() {
  const banner = document.getElementById('supabaseErrorBanner');
  if (banner) banner.remove();
}

// Dynamically (re)loads the Supabase JS SDK from the CDN. Used for retries
// when the original <script> tag failed to fetch - e.g. a flaky connection
// right after opening the PWA from the iOS home screen.
function loadSupabaseScript(onDone) {
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
  script.onload = () => onDone(true);
  script.onerror = () => onDone(false);
  document.head.appendChild(script);
}

function initSupabaseClient(attempt) {
  attempt = attempt || 1;
  const MAX_ATTEMPTS = 5;

  if (window.supabase && typeof window.supabase.createClient === 'function') {
    try {
      supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
      });
      console.log(`[supabase-client] Supabase client initialized successfully (attempt ${attempt})`);
      hideConnectionBanner();
      startSession();
      window.dispatchEvent(new Event('supabase-ready'));
      return;
    } catch (e) {
      console.error('[supabase-client] createClient() threw:', e);
    }
  }

  if (attempt >= MAX_ATTEMPTS) {
    console.error(`[supabase-client] Giving up after ${MAX_ATTEMPTS} attempts - Supabase SDK never became available`);
    showConnectionBanner('Unable to connect. Pull down to refresh, or close and reopen the app.');
    return;
  }

  console.warn(`[supabase-client] Supabase SDK not ready (attempt ${attempt}/${MAX_ATTEMPTS}) - retrying...`);
  showConnectionBanner('Connecting...');
  setTimeout(() => {
    loadSupabaseScript(() => initSupabaseClient(attempt + 1));
  }, 400 * attempt);
}

initSupabaseClient();

// Safety net for the rare case a page script runs and tries to use
// supabaseClient before the retry above finishes - surfaces a clear message
// instead of a silent, permanent "Loading..." spinner, and recovers on its
// own by reloading once the client comes online.
window.addEventListener('error', () => {
  if (!supabaseClient) {
    showConnectionBanner('Reconnecting...');
    window.addEventListener('supabase-ready', () => window.location.reload(), { once: true });
  }
});

function formatCurrency(amount) {
  if (amount == null || isNaN(amount)) return '$0';
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: 0, maximumFractionDigits: 0
  }).format(amount);
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatDateRange(start, end) {
  return `${formatDate(start)} - ${formatDate(end)}`;
}

// Mobile nav toggle
document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.getElementById('navToggle');
  const links = document.getElementById('navLinks');
  if (toggle && links) {
    toggle.addEventListener('click', () => links.classList.toggle('open'));
    links.querySelectorAll('a').forEach(a =>
      a.addEventListener('click', () => links.classList.remove('open'))
    );
  }
});
