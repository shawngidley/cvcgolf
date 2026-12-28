// CVC Fantasy Golf - Auth UI (nav, guest badge, logout)
//
// Identity (the real Supabase login session) lives in supabase-client.js:
//   getCurrentPlayer(), isGuest(), requireLogin(), window.cvcReady, signOutPlayer()
// Nothing here trusts localStorage. Show/hide of links is convenience only -
// the database decides what anyone can actually read or change.

function setupNav() {
  const player = getCurrentPlayer();
  if (!player) return;

  // Show admin link if commissioner (never for guests)
  const adminLink = document.getElementById('adminLink');
  if (adminLink && player.is_commissioner && !player.is_guest) {
    adminLink.style.display = '';
  }

  // Hide account link for guests
  const accountLink = document.getElementById('accountLink');
  if (accountLink && player.is_guest) {
    accountLink.style.display = 'none';
  }

  // Show Guest Mode badge
  if (player.is_guest) {
    const logo = document.querySelector('.nav-logo');
    if (logo) {
      const badge = document.createElement('span');
      badge.textContent = 'Guest';
      badge.style.cssText = 'background:var(--gold); color:var(--dark-green); padding:0.1rem 0.4rem; border-radius:var(--radius); font-size:0.65rem; font-weight:700; margin-left:0.4rem; text-transform:uppercase;';
      logo.appendChild(badge);
    }
  }

  // Setup logout
  const logoutLink = document.getElementById('logoutLink');
  if (logoutLink) {
    logoutLink.addEventListener('click', (e) => {
      e.preventDefault();
      signOutPlayer();
    });
  }
}

// Toast message for guest actions
function showGuestToast() {
  let toast = document.getElementById('guestToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'guestToast';
    toast.style.cssText = 'position:fixed; bottom:1.5rem; left:50%; transform:translateX(-50%); background:var(--red); color:#fff; padding:0.6rem 1.2rem; border-radius:var(--radius); font-size:0.85rem; font-weight:600; z-index:9999; opacity:0; transition:opacity 0.3s;';
    document.body.appendChild(toast);
  }
  toast.textContent = 'Guest accounts are read-only';
  toast.style.opacity = '1';
  setTimeout(() => { toast.style.opacity = '0'; }, 2500);
}

document.addEventListener('DOMContentLoaded', async () => {
  // The login page handles its own session.
  if (isLoginPage()) return;

  // Wait for the real login session. On a protected page with no login this
  // never resolves (the browser is sent to the login page instead).
  const player = await window.cvcReady;
  if (!player) return;
  setupNav();

  // Block guest from admin page
  if (player.is_guest && pageName() === 'admin.html') {
    window.location.href = 'standings.html';
  }
});
