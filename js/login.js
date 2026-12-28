// CVC Fantasy Golf - Login Page
//
// Same screen as before: pick your name, type your password. Behind it, each
// player has a Supabase Auth account; the name list comes from the
// get_login_names() database function (id, name, is_guest only - the players
// table itself is closed to anyone who is not logged in).

document.addEventListener('DOMContentLoaded', async () => {
  // Already logged in (real session)? Skip the form.
  const existing = await window.cvcReady;
  if (existing) {
    window.location.href = existing.must_change_password ? 'account.html?change=1' : await getTournamentLandingPage();
    return;
  }

  await loadPlayers();

  document.getElementById('loginForm').addEventListener('submit', handleLogin);
});

async function loadPlayers() {
  const errorEl = document.getElementById('loginError');
  const { data: players, error } = await supabaseClient.rpc('get_login_names');

  if (error) {
    errorEl.textContent = 'Could not load the player list. Check your connection and refresh.';
    errorEl.style.display = 'block';
    return;
  }

  const select = document.getElementById('playerName');
  const regular = (players || []).filter(p => !p.is_guest);
  const guests = (players || []).filter(p => p.is_guest);
  [...regular, ...guests].forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;   // textContent: no HTML injection
    select.appendChild(opt);
  });
}

async function handleLogin(e) {
  e.preventDefault();
  const playerId = document.getElementById('playerName').value;
  const password = document.getElementById('password').value;
  const errorEl = document.getElementById('loginError');
  const submitBtn = e.target.querySelector('[type="submit"]');

  if (!playerId || !password) {
    errorEl.textContent = 'Please select your name and enter your password.';
    errorEl.style.display = 'block';
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  const { player, error } = await signInPlayer(playerId, password);
  if (submitBtn) submitBtn.disabled = false;

  if (error || !player) {
    const status = error && error.status;
    if (status === 429) {
      errorEl.textContent = 'Too many attempts. Please wait a minute and try again.';
    } else if (isWrongPasswordError(error)) {
      // Only when Supabase itself says the login details are wrong.
      errorEl.textContent = 'Invalid password. Please try again.';
    } else {
      // Network trouble, server error, or the account/profile could not be loaded.
      errorEl.textContent = 'The site could not load your account. Please try again.';
    }
    errorEl.style.display = 'block';
    return;
  }

  // First login with a temporary password: choose a new one before anything else.
  if (player.must_change_password) {
    window.location.href = 'account.html?change=1';
    return;
  }

  window.location.href = await getTournamentLandingPage();
}

// True only for Supabase's "wrong email or password" answer (HTTP 400, code
// invalid_credentials). Older library versions send only the message text.
function isWrongPasswordError(error) {
  if (!error) return false;
  if (error.code === 'invalid_credentials') return true;
  return error.status === 400 && /invalid login credentials/i.test(error.message || '');
}

async function getTournamentLandingPage() {
  try {
    const { data } = await supabaseClient
      .from('tournaments')
      .select('first_tee_time, picks_locked, is_complete, start_date')
      .eq('is_current', true)
      .limit(1)
      .single();

    if (data && !data.is_complete) {
      const lockDate = data.first_tee_time
        ? new Date(data.first_tee_time)
        : new Date(data.start_date + 'T00:00:00');
      if (data.picks_locked || new Date() >= lockDate) return 'live.html';
    }
  } catch (e) { /* fall through */ }
  return 'standings.html';
}
