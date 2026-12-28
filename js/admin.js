// CVC Fantasy Golf - Admin Panel
// Every change here is made with the commissioner's own login. The database
// (row level security) and the Netlify functions both re-check that the caller
// really is a commissioner - hiding the page for non-commissioners is only for looks.

document.addEventListener('DOMContentLoaded', async () => {
  await window.cvcReady;   // real login session (see supabase-client.js)
  const player = getCurrentPlayer();
  if (!player || !player.is_commissioner) {
    document.getElementById('adminDenied').style.display = 'block';
    return;
  }

  document.getElementById('adminPanel').style.display = 'block';
  await loadAdminDropdowns();
  setupAdminEvents();
});

async function loadAdminDropdowns() {
  const { data: tournaments } = await supabaseClient
    .from('tournaments')
    .select('*')
    .order('sort_order');

  adminTournamentsCache = tournaments || [];

  const selects = ['adminWeekSelect', 'resultsWeekSelect', 'viewLineupsWeek', 'earningsWeekSelect', 'adminSetLineupWeek'];
  selects.forEach(id => {
    const el = document.getElementById(id);
    if (el && tournaments) {
      tournaments.forEach(t => {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = `Wk ${t.week_number}: ${t.short_name}${t.is_complete ? ' ✓' : ''}${t.is_current ? ' (Live)' : ''}`;
        el.appendChild(opt);
      });
    }
  });

  // Auto-select current week for View Lineups and load it
  if (tournaments) {
    const currentWeek = tournaments.find(t => t.is_current) || tournaments.find(t => !t.is_complete);
    if (currentWeek) {
      document.getElementById('viewLineupsWeek').value = currentWeek.id;
      viewLineups();
    }
  }

  // Populate admin set lineup player dropdown
  const { data: allPlayers } = await supabaseClient.from('players').select('id, name').neq('is_guest', true).order('name');
  const playerSelect = document.getElementById('adminSetLineupPlayer');
  if (playerSelect && allPlayers) {
    allPlayers.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      playerSelect.appendChild(opt);
    });
  }

  // Show tee time for initially selected tournament
  updateTeeTimeDisplay();
}

function setupAdminEvents() {
  document.getElementById('lockPicksBtn').addEventListener('click', () => togglePicks(true));
  document.getElementById('unlockPicksBtn').addEventListener('click', () => togglePicks(false));
  document.getElementById('setCurrentBtn').addEventListener('click', setCurrentTournament);
  document.getElementById('markCompleteBtn').addEventListener('click', markComplete);
  document.getElementById('resultsWeekSelect').addEventListener('change', loadResultsEntry);
  document.getElementById('saveResultsBtn').addEventListener('click', saveResults);
  document.getElementById('recalcBtn').addEventListener('click', recalcEverything);
  document.getElementById('viewLineupsWeek').addEventListener('change', viewLineups);
  document.getElementById('sendTestSmsBtn').addEventListener('click', sendTestSms);
  document.getElementById('testSmsPhone').addEventListener('input', formatTestPhone);
  document.getElementById('pullEarningsBtn').addEventListener('click', pullEarnings);
  document.getElementById('saveEarningsBtn').addEventListener('click', saveEarnings);
  document.getElementById('showAllEarningsBtn').addEventListener('click', toggleAllEarnings);
  document.getElementById('saveTeeTimeBtn').addEventListener('click', saveTeeTime);
  document.getElementById('lockNowBtn').addEventListener('click', lockNow);
  document.getElementById('adminWeekSelect').addEventListener('change', updateTeeTimeDisplay);
  document.getElementById('loadAdminLineup').addEventListener('click', loadAdminLineup);
  document.getElementById('saveAdminLineup').addEventListener('click', saveAdminLineup);
  document.getElementById('clearAdminLineup').addEventListener('click', clearAdminLineupSlots);
  document.querySelectorAll('.admin-golfer-select').forEach(sel => {
    sel.addEventListener('change', updateAdminLineupSalary);
  });
}

async function togglePicks(locked) {
  const id = document.getElementById('adminWeekSelect').value;
  if (!id) return;
  await supabaseClient.from('tournaments').update({ picks_locked: locked }).eq('id', id);
  showMsg('tournamentMsg', `Picks ${locked ? 'locked' : 'unlocked'}.`, 'success');
}

async function setCurrentTournament() {
  const id = document.getElementById('adminWeekSelect').value;
  if (!id) return;
  try {
    const res = await authedFetch('/.netlify/functions/set-current-tournament', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tournament_id: id })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Unknown error');
    showMsg('tournamentMsg', 'Set as current tournament.', 'success');
  } catch (err) {
    showMsg('tournamentMsg', 'Error: ' + err.message, 'error');
  }
}

async function markComplete() {
  const id = document.getElementById('adminWeekSelect').value;
  if (!id) return;
  await supabaseClient.from('tournaments').update({ is_complete: true, is_current: false, picks_locked: true }).eq('id', id);
  showMsg('tournamentMsg', 'Marked complete.', 'success');
}

async function loadResultsEntry() {
  const tournamentId = document.getElementById('resultsWeekSelect').value;
  if (!tournamentId) return;

  // Get all golfers that were picked for this tournament
  const { data: lineups } = await supabaseClient
    .from('lineups')
    .select('golfer_id, golfers(id, name, salary)')
    .eq('tournament_id', tournamentId);

  const uniqueGolfers = {};
  if (lineups) {
    lineups.forEach(l => {
      if (l.golfers) uniqueGolfers[l.golfers.id] = l.golfers;
    });
  }

  const golferList = Object.values(uniqueGolfers).sort((a, b) => b.salary - a.salary);

  // Load existing results
  const { data: existing } = await supabaseClient
    .from('results')
    .select('*')
    .eq('tournament_id', tournamentId);

  const resultMap = {};
  if (existing) existing.forEach(r => { resultMap[r.golfer_id] = r; });

  const area = document.getElementById('resultsEntryArea');
  if (golferList.length === 0) {
    area.innerHTML = '<p class="loading">No lineups submitted for this week yet.</p>';
    document.getElementById('saveResultsBtn').style.display = 'none';
    return;
  }

  area.innerHTML = `
    <div class="results-entry-grid">
      <div class="entry-header">Golfer</div>
      <div class="entry-header">Position</div>
      <div class="entry-header">Score</div>
      <div class="entry-header">Earnings ($)</div>
      ${golferList.map(g => {
        const r = resultMap[g.id] || {};
        return `
          <div><strong>${escapeHtml(g.name)}</strong> ($${escapeHtml(g.salary)})</div>
          <div><input type="text" data-golfer="${g.id}" data-field="position" value="${escapeHtml(r.finish_position || '')}" placeholder="T5"></div>
          <div><input type="number" data-golfer="${g.id}" data-field="score" value="${r.score_to_par || 0}"></div>
          <div><input type="number" data-golfer="${g.id}" data-field="earnings" value="${r.earnings || 0}" placeholder="0"></div>`;
      }).join('')}
    </div>`;

  document.getElementById('saveResultsBtn').style.display = 'block';
}

async function saveResults() {
  const tournamentId = document.getElementById('resultsWeekSelect').value;
  if (!tournamentId) return;

  const inputs = document.querySelectorAll('#resultsEntryArea input');
  const golferData = {};

  inputs.forEach(input => {
    const gId = input.dataset.golfer;
    const field = input.dataset.field;
    if (!golferData[gId]) golferData[gId] = {};
    golferData[gId][field] = input.value;
  });

  for (const [golferId, data] of Object.entries(golferData)) {
    const earnings = parseFloat(data.earnings) || 0;
    const tid = parseInt(tournamentId);
    const gid = parseInt(golferId);
    await supabaseClient.from('results').upsert({
      tournament_id: tid,
      golfer_id: gid,
      finish_position: data.position || null,
      score_to_par: parseInt(data.score) || 0,
      earnings: earnings,
      made_cut: earnings > 0 || (data.position && !data.position.includes('CUT'))
    }, { onConflict: 'tournament_id,golfer_id' });
    await supabaseClient.from('golfer_earnings').upsert({
      tournament_id: tid,
      golfer_id: gid,
      earnings: earnings,
      finish_position: data.position || null,
      updated_at: new Date().toISOString()
    }, { onConflict: 'golfer_id,tournament_id' });
  }

  // Recalculate weekly scores for this tournament
  await recalcWeek(parseInt(tournamentId));
  const bonusResult = await calculateAndSaveWeeklyBonus(parseInt(tournamentId));

  showMsg('resultsMsg', 'Results saved and scores recalculated!' + formatBonusMsg(bonusResult), 'success');
}

async function recalcWeek(tournamentId) {
  const { data: players } = await supabaseClient.from('players').select('id').neq('is_guest', true);

  for (const player of players) {
    const { data: lineup } = await supabaseClient
      .from('lineups')
      .select('golfer_id, golfers(name, salary)')
      .eq('player_id', player.id)
      .eq('tournament_id', tournamentId);

    if (!lineup || lineup.length === 0) continue;

    let totalEarnings = 0;
    let totalSalary = 0;
    let bestGolfer = '';
    let bestEarnings = 0;

    for (const l of lineup) {
      totalSalary += l.golfers?.salary || 0;
      const { data: ge } = await supabaseClient
        .from('golfer_earnings')
        .select('earnings')
        .eq('tournament_id', tournamentId)
        .eq('golfer_id', l.golfer_id)
        .single();

      const e = parseFloat(ge?.earnings || 0);
      totalEarnings += e;
      if (e > bestEarnings) { bestEarnings = e; bestGolfer = l.golfers?.name || ''; }
    }

    await supabaseClient.from('weekly_scores').upsert({
      player_id: player.id,
      tournament_id: tournamentId,
      total_earnings: totalEarnings,
      total_salary: totalSalary,
      best_golfer: bestGolfer,
      best_golfer_earnings: bestEarnings
    }, { onConflict: 'player_id,tournament_id' });
  }

  // Update season standings
  await recalcStandings();
}

async function recalcStandings() {
  const { data: players } = await supabaseClient.from('players').select('id').neq('is_guest', true);

  for (const player of players) {
    const { data: scores } = await supabaseClient
      .from('weekly_scores')
      .select('total_earnings')
      .eq('player_id', player.id);

    if (!scores || scores.length === 0) continue;

    const earningsArr = scores.map(s => parseFloat(s.total_earnings || 0));
    const total = earningsArr.reduce((a, b) => a + b, 0);
    const best = Math.max(...earningsArr);
    const worst = Math.min(...earningsArr);
    const avg = total / earningsArr.length;

    // Count weekly wins
    const { data: allScores } = await supabaseClient.from('weekly_scores').select('player_id, tournament_id, total_earnings');
    const tournamentIds = [...new Set(scores.map((_, i) => i))]; // simplified
    let wins = 0;

    // Get unique tournament IDs this player participated in
    const { data: playerScores } = await supabaseClient
      .from('weekly_scores')
      .select('tournament_id, total_earnings')
      .eq('player_id', player.id);

    if (playerScores) {
      for (const ps of playerScores) {
        const { data: weekScores } = await supabaseClient
          .from('weekly_scores')
          .select('total_earnings')
          .eq('tournament_id', ps.tournament_id)
          .order('total_earnings', { ascending: false })
          .limit(1);

        if (weekScores && weekScores[0] && parseFloat(weekScores[0].total_earnings) === parseFloat(ps.total_earnings)) {
          wins++;
        }
      }
    }

    await supabaseClient.from('standings').upsert({
      player_id: player.id,
      total_earnings: total,
      weeks_played: earningsArr.length,
      weekly_wins: wins,
      best_week: best,
      worst_week: worst,
      avg_weekly: avg,
      updated_at: new Date().toISOString()
    }, { onConflict: 'player_id' });
  }
}

// Identify the weekly high earner(s) for a tournament and record their
// bonus in weekly_bonuses. Ties split the bonus evenly, one row per tied
// player. Returns { names, share, week } on success, or null if there's no
// bonus for this week (outside the schedule) or no scores yet.
async function calculateAndSaveWeeklyBonus(tournamentId) {
  const { data: tournament } = await supabaseClient
    .from('tournaments')
    .select('week_number')
    .eq('id', tournamentId)
    .single();

  const bonusInfo = tournament ? getWeeklyBonusInfo(tournament.week_number) : null;
  if (!bonusInfo) return null;

  const { data: scores } = await supabaseClient
    .from('weekly_scores')
    .select('player_id, total_earnings, players(name)')
    .eq('tournament_id', tournamentId);

  if (!scores || scores.length === 0) return null;

  const maxEarnings = Math.max(0, ...scores.map(s => parseFloat(s.total_earnings || 0)));
  if (maxEarnings <= 0) return null;

  const winners = scores
    .filter(s => parseFloat(s.total_earnings || 0) === maxEarnings)
    .map(s => ({ player_id: s.player_id, name: s.players?.name || 'Unknown' }));

  const share = Math.round((bonusInfo.amount / winners.length) * 100) / 100;

  await supabaseClient.from('weekly_bonuses').delete().eq('tournament_id', tournamentId);
  await supabaseClient.from('weekly_bonuses').insert(winners.map(w => ({
    tournament_id: tournamentId,
    player_id: w.player_id,
    bonus_amount: share,
    bonus_type: bonusInfo.type
  })));

  return { names: winners.map(w => w.name), share, week: tournament.week_number };
}

function formatBonusMsg(bonusResult) {
  if (!bonusResult) return '';
  const who = bonusResult.names.join(' & ');
  const tie = bonusResult.names.length > 1 ? ` (split ${bonusResult.names.length} ways)` : '';
  return ` Week ${bonusResult.week} winner: ${who} — Bonus: $${bonusResult.share}${tie}`;
}

async function recalcEverything() {
  showMsg('recalcMsg', 'Recalculating...', 'success');

  // Clear weekly_scores and standings to rebuild fresh from golfer_earnings
  await supabaseClient.from('weekly_scores').delete().neq('id', 0);
  await supabaseClient.from('standings').delete().neq('id', 0);

  const { data: completedTournaments } = await supabaseClient
    .from('tournaments')
    .select('id')
    .eq('is_complete', true);

  if (completedTournaments) {
    for (const t of completedTournaments) {
      await recalcWeek(t.id);
      await calculateAndSaveWeeklyBonus(t.id);
    }
  }

  // Rebuild golfer_usage for the current season. The counts come from the SAME
  // database function the Lineup page, Usage page and save check use
  // (golfer_usage_counts), so this table can never disagree with them.
  // NOTE: golfer_usage has no season column yet; it holds the current season only.
  const { data: allEarnings } = await supabaseClient
    .from('golfer_earnings')
    .select('golfer_id, tournament_id, earnings');

  const { data: currentRows } = await supabaseClient
    .from('tournaments').select('season').eq('is_current', true).limit(1);
  const usageSeason = currentRows && currentRows[0] ? currentRows[0].season : null;

  const { data: players } = await supabaseClient.from('players').select('id').neq('is_guest', true);
  for (const player of players) {
    const { data: counts, error: countsError } = await supabaseClient.rpc('golfer_usage_counts', {
      p_player_id: player.id, p_season: usageSeason, p_exclude_tournament_id: null
    });
    if (countsError) {
      showMsg('recalcMsg', 'Could not count golfer usage: ' + countsError.message, 'error');
      return;
    }

    const { data: lineups } = await supabaseClient
      .from('lineups')
      .select('golfer_id, tournament_id, tournaments(season)')
      .eq('player_id', player.id);

    const earnedByGolfer = {};
    (lineups || []).forEach(l => {
      if (usageSeason != null && l.tournaments?.season !== usageSeason) return;
      const e = (allEarnings || []).find(r => r.golfer_id === l.golfer_id && r.tournament_id === l.tournament_id);
      earnedByGolfer[l.golfer_id] = (earnedByGolfer[l.golfer_id] || 0) + parseFloat(e?.earnings || 0);
    });

    await supabaseClient.from('golfer_usage').delete().eq('player_id', player.id);
    for (const c of (counts || [])) {
      await supabaseClient.from('golfer_usage').upsert({
        player_id: player.id,
        golfer_id: c.golfer_id,
        times_used: c.times_used,
        total_earnings: earnedByGolfer[c.golfer_id] || 0
      }, { onConflict: 'player_id,golfer_id' });
    }
  }

  showMsg('recalcMsg', 'Full recalculation complete!', 'success');
}

async function viewLineups() {
  const tournamentId = document.getElementById('viewLineupsWeek').value;
  if (!tournamentId) return;

  const { data: players } = await supabaseClient.from('players').select('id, name').order('name').neq('is_guest', true);
  const tbody = document.getElementById('adminLineupsBody');

  // Fetch all lineups for this tournament in one query
  const { data: allLineups } = await supabaseClient
    .from('lineups')
    .select('player_id, slot, golfers(name, salary)')
    .eq('tournament_id', tournamentId)
    .order('slot');

  const lineupsByPlayer = {};
  if (allLineups) {
    allLineups.forEach(l => {
      if (!lineupsByPlayer[l.player_id]) lineupsByPlayer[l.player_id] = [];
      lineupsByPlayer[l.player_id].push(l);
    });
  }

  let rows = '';

  for (const player of players) {
    const lineup = lineupsByPlayer[player.id];
    if (lineup && lineup.length > 0) {
      const salary = lineup.reduce((s, l) => s + (l.golfers?.salary || 0), 0);
      const cells = [1, 2, 3, 4, 5].map(slot => {
        const pick = lineup.find(l => l.slot === slot);
        return `<td>${escapeHtml(pick?.golfers?.name || '-')}</td>`;
      }).join('');
      const capStatus = salary > 100 ? ' <span style="color:var(--red); font-size:0.7rem;">OVER CAP</span>' : '';
      rows += `<tr>
        <td><strong>${escapeHtml(player.name)}</strong></td>
        ${cells}
        <td>$${salary}${capStatus}</td>
        <td><span style="background:var(--augusta); color:#fff; padding:0.15rem 0.5rem; border-radius:var(--radius); font-size:0.75rem;">Submitted</span></td>
      </tr>`;
    } else {
      rows += `<tr style="background:var(--gold-light);">
        <td><strong>${escapeHtml(player.name)}</strong></td>
        <td colspan="5" style="color:var(--red); text-align:center;">No lineup submitted</td>
        <td>-</td>
        <td><span style="background:var(--red); color:#fff; padding:0.15rem 0.5rem; border-radius:var(--radius); font-size:0.75rem;">Not Submitted</span></td>
      </tr>`;
    }
  }

  const submittedCount = players.filter(p => lineupsByPlayer[p.id]?.length > 0).length;
  const missingCount = players.length - submittedCount;
  rows += `<tr style="border-top:2px solid var(--gray-400); font-weight:600;">
    <td colspan="6">${submittedCount} of ${players.length} lineups submitted</td>
    <td colspan="2" style="color:${missingCount > 0 ? 'var(--red)' : 'var(--augusta)'};">${missingCount > 0 ? missingCount + ' missing' : 'All in!'}</td>
  </tr>`;

  tbody.innerHTML = rows;
}

async function sendTestSms() {
  const raw = document.getElementById('testSmsPhone').value.replace(/\D/g, '');
  if (raw.length !== 10) {
    showMsg('smsMsg', 'Enter a valid 10-digit phone number.', 'error');
    return;
  }

  showMsg('smsMsg', 'Sending...', 'success');

  try {
    const res = await authedFetch('/.netlify/functions/send-test-sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: '+1' + raw })
    });
    const data = await res.json();
    if (data.success) {
      showMsg('smsMsg', data.message, 'success');
    } else {
      showMsg('smsMsg', data.error || 'Failed to send SMS.', 'error');
    }
  } catch (err) {
    showMsg('smsMsg', 'Error: ' + err.message, 'error');
  }
}

function formatTestPhone(e) {
  let val = e.target.value.replace(/\D/g, '');
  if (val.length > 10) val = val.slice(0, 10);
  if (val.length >= 7) val = `(${val.slice(0,3)}) ${val.slice(3,6)}-${val.slice(6)}`;
  else if (val.length >= 4) val = `(${val.slice(0,3)}) ${val.slice(3)}`;
  else if (val.length >= 1) val = `(${val}`;
  e.target.value = val;
}

// ===== EARNINGS SCRAPER =====

let earningsData = null;
let showAllGolfers = false;
let allGolfersCache = null;
let ignoredEarningsRows = new Set();

async function pullEarnings() {
  const tournamentId = document.getElementById('earningsWeekSelect').value;
  if (!tournamentId) {
    showMsg('earningsMsg', 'Select a tournament first.', 'error');
    return;
  }

  showMsg('earningsMsg', 'Fetching earnings from ESPN... This may take 30-60 seconds.', 'success');
  document.getElementById('earningsPreview').style.display = 'none';
  document.getElementById('pullEarningsBtn').disabled = true;

  try {
    const res = await authedFetch('/.netlify/functions/scrape-pga-earnings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tournament_id: parseInt(tournamentId) })
    });
    const data = await res.json();

    if (!data.success) {
      showMsg('earningsMsg', data.error || 'Failed to fetch earnings.', 'error');
      document.getElementById('pullEarningsBtn').disabled = false;
      return;
    }

    earningsData = data;
    showAllGolfers = false;
    ignoredEarningsRows = new Set();

    // Fetch all golfers for the DB Match dropdown
    if (!allGolfersCache) {
      const { data: golfers } = await supabaseClient.from('golfers').select('id, name').eq('is_active', true).order('name');
      allGolfersCache = golfers || [];
    }

    // Auto-check official box only when ESPN returned real earnings (not calculated estimates)
    document.getElementById('officialEarningsCheck').checked = data.earnings_source === 'espn';

    document.getElementById('earningsEventName').textContent = `(ESPN: ${data.espn_event}${data.is_complete ? ' - Final' : ' - In Progress'})`;

    renderEarningsTable();

    const picked = data.results.filter(r => r.is_picked).length;
    const lowConf = data.results.filter(r => r.is_picked && r.confidence_score < 0.8).length;
    let msg = `Found ${data.total_golfers} golfers, ${picked} picked by league members.`;
    if (lowConf > 0) msg += ` WARNING: ${lowConf} golfer(s) with low match confidence.`;
    showMsg('earningsMsg', msg, lowConf > 0 ? 'error' : 'success');

    document.getElementById('earningsPreview').style.display = 'block';
  } catch (err) {
    showMsg('earningsMsg', 'Error: ' + err.message, 'error');
  }

  document.getElementById('pullEarningsBtn').disabled = false;
}

function renderEarningsTable() {
  if (!earningsData) return;

  const filtered = showAllGolfers
    ? earningsData.results
    : earningsData.results.filter(r => r.earnings > 0 || r.espn_id);

  const golferOptions = (allGolfersCache || []).map(g => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join('');

  const tbody = document.getElementById('earningsBody');
  tbody.innerHTML = filtered.map((r, idx) => {
    const isIgnored = ignoredEarningsRows.has(r.espn_id);
    const confClass = r.confidence_score >= 0.9 ? 'success' : r.confidence_score >= 0.8 ? '' : 'error';
    const confIcon = r.confidence_score >= 0.9 ? '✓' : r.confidence_score >= 0.8 ? '~' : '⚠';
    const rowStyle = isIgnored ? ' style="opacity:0.4; text-decoration:line-through;"' : r.confidence_score < 0.8 ? ' style="background:var(--gold-light)"' : '';
    return `<tr${rowStyle} data-espn-id="${escapeHtml(r.espn_id)}">
      <td><strong>${escapeHtml(r.espn_name)}</strong></td>
      <td>${escapeHtml(r.position || '-')}</td>
      <td>${escapeHtml(r.score || '-')}</td>
      <td><input type="number" class="earnings-input" data-golfer-id="${escapeHtml(r.matched_db_id || '')}" data-espn-id="${escapeHtml(r.espn_id)}" value="${r.earnings || 0}" style="width:110px; padding:0.25rem 0.4rem; border:1px solid var(--gray-300); border-radius:var(--radius); font-size:0.85rem;"${isIgnored ? ' disabled' : ''}></td>
      <td>
        <select class="db-match-select" data-espn-id="${escapeHtml(r.espn_id)}" style="width:160px; padding:0.25rem 0.4rem; border:1px solid var(--gray-300); border-radius:var(--radius); font-size:0.85rem;"${isIgnored ? ' disabled' : ''}>
          <option value="">-- No match --</option>
          ${golferOptions}
        </select>
      </td>
      <td class="${confClass}">${confIcon} ${(r.confidence_score * 100).toFixed(0)}%</td>
      <td><button class="btn btn-sm" onclick="toggleIgnoreRow('${escapeHtml(r.espn_id)}')" style="padding:0.15rem 0.5rem; font-size:0.75rem; background:${isIgnored ? 'var(--green)' : 'var(--red)'}; color:#fff; border:none; border-radius:var(--radius); cursor:pointer;">${isIgnored ? 'Restore' : 'Ignore'}</button></td>
    </tr>`;
  }).join('');

  // Set selected values for DB Match dropdowns
  filtered.forEach(r => {
    if (r.matched_db_id) {
      const select = tbody.querySelector(`select[data-espn-id="${r.espn_id}"]`);
      if (select) select.value = r.matched_db_id;
    }
  });

  // Listen for dropdown changes to update the golfer ID on the earnings input
  tbody.querySelectorAll('.db-match-select').forEach(select => {
    select.addEventListener('change', function() {
      const espnId = this.dataset.espnId;
      const input = tbody.querySelector(`.earnings-input[data-espn-id="${espnId}"]`);
      if (input) input.dataset.golferId = this.value;
    });
  });

  document.getElementById('showAllEarningsBtn').textContent = showAllGolfers ? 'Show Picked Only' : 'Show All Golfers';
}

function toggleAllEarnings() {
  showAllGolfers = !showAllGolfers;
  renderEarningsTable();
}

function toggleIgnoreRow(espnId) {
  if (ignoredEarningsRows.has(espnId)) {
    ignoredEarningsRows.delete(espnId);
  } else {
    ignoredEarningsRows.add(espnId);
  }
  renderEarningsTable();
}

async function saveEarnings() {
  const tournamentId = document.getElementById('earningsWeekSelect').value;
  if (!tournamentId) return;

  const isOfficial = document.getElementById('officialEarningsCheck').checked;
  const rows = document.querySelectorAll('#earningsBody tr');
  const updates = [];

  rows.forEach(row => {
    const espnId = row.dataset.espnId;
    if (ignoredEarningsRows.has(espnId)) return;
    const input = row.querySelector('.earnings-input');
    const select = row.querySelector('.db-match-select');
    const golferId = select ? select.value : input?.dataset.golferId;
    const earnings = parseInt(input?.value) || 0;
    if (golferId && earnings >= 0) {
      const espnResult = earningsData?.results?.find(r => r.espn_id === espnId);
      updates.push({ golfer_id: parseInt(golferId), earnings, espnResult });
    }
  });

  if (updates.length === 0) {
    showMsg('saveEarningsMsg', 'No earnings to save.', 'error');
    return;
  }

  showMsg('saveEarningsMsg', 'Saving earnings...', 'success');
  document.getElementById('saveEarningsBtn').disabled = true;

  try {
    // Always save to golfer_earnings — drives live scoring
    for (const u of updates) {
      await supabaseClient.from('golfer_earnings').upsert({
        golfer_id: u.golfer_id,
        tournament_id: parseInt(tournamentId),
        earnings: u.earnings,
        finish_position: u.espnResult?.position || null,
        score: u.espnResult?.score || null,
        updated_at: new Date().toISOString()
      }, { onConflict: 'golfer_id,tournament_id' });
    }

    // Only save to results when official — drives the Breakdown page
    if (isOfficial) {
      for (const u of updates) {
        await supabaseClient.from('results').upsert({
          tournament_id: parseInt(tournamentId),
          golfer_id: u.golfer_id,
          finish_position: u.espnResult?.position || null,
          score_to_par: u.espnResult?.score ? parseScoreToPar(u.espnResult.score) : 0,
          earnings: u.earnings,
          made_cut: u.earnings > 0 || (u.espnResult?.position && u.espnResult.position !== 'CUT')
        }, { onConflict: 'tournament_id,golfer_id' });
      }
    }

    // Recalculate weekly scores and standings
    await recalcWeek(parseInt(tournamentId));
    const bonusResult = await calculateAndSaveWeeklyBonus(parseInt(tournamentId));

    const msg = isOfficial
      ? `Saved ${updates.length} official earnings — Live Scores and Breakdown both updated!`
      : `Updated ${updates.length} live score estimates — Breakdown page not changed.`;
    showMsg('saveEarningsMsg', msg + formatBonusMsg(bonusResult), 'success');
  } catch (err) {
    showMsg('saveEarningsMsg', 'Error saving: ' + err.message, 'error');
  }

  document.getElementById('saveEarningsBtn').disabled = false;
}

function parseScoreToPar(scoreStr) {
  if (!scoreStr || scoreStr === 'E') return 0;
  const n = parseInt(scoreStr);
  return isNaN(n) ? 0 : n;
}

async function updateTeeTimeDisplay() {
  const id = document.getElementById('adminWeekSelect').value;
  const infoEl = document.getElementById('teeTimeInfo');
  const inputEl = document.getElementById('teeTimeInput');

  if (!id) {
    infoEl.textContent = 'Select a tournament to view tee time.';
    inputEl.value = '';
    return;
  }

  const { data: t } = await supabaseClient.from('tournaments').select('first_tee_time, picks_locked, short_name').eq('id', id).single();

  if (t && t.first_tee_time) {
    const lockDate = new Date(t.first_tee_time);
    const etStr = lockDate.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    const status = t.picks_locked ? ' (Manually Locked)' : (new Date() >= lockDate ? ' (Auto-Locked)' : ' (Open)');
    infoEl.innerHTML = `<strong>${escapeHtml(t.short_name)}</strong> &mdash; First tee: ${etStr} ET${status}`;

    // Set the datetime-local input value (convert to local for the input)
    const local = new Date(lockDate.getTime() - lockDate.getTimezoneOffset() * 60000);
    inputEl.value = local.toISOString().slice(0, 16);
  } else {
    infoEl.innerHTML = t ? `<strong>${escapeHtml(t.short_name)}</strong> &mdash; No tee time set` : 'Tournament not found.';
    inputEl.value = '';
  }
}

async function saveTeeTime() {
  const id = document.getElementById('adminWeekSelect').value;
  if (!id) return;

  const inputVal = document.getElementById('teeTimeInput').value;
  if (!inputVal) {
    showMsg('teeTimeMsg', 'Enter a date and time.', 'error');
    return;
  }

  const teeTime = new Date(inputVal).toISOString();
  const { error } = await supabaseClient.from('tournaments').update({ first_tee_time: teeTime }).eq('id', id);

  if (error) {
    showMsg('teeTimeMsg', 'Error: ' + error.message, 'error');
  } else {
    showMsg('teeTimeMsg', 'Tee time updated!', 'success');
    updateTeeTimeDisplay();
  }
}

async function lockNow() {
  const id = document.getElementById('adminWeekSelect').value;
  if (!id) return;

  await supabaseClient.from('tournaments').update({ picks_locked: true }).eq('id', id);
  showMsg('teeTimeMsg', 'Picks locked immediately!', 'success');
  updateTeeTimeDisplay();
}

// ===== ADMIN SET LINEUP =====

let adminGolfersCache = null;
let adminTournamentsCache = null;

// Tour Championship (week 27) uses a 4-golfer, $80 cap field (rule 7l).
function getAdminLineupLimits(tournamentId) {
  const t = adminTournamentsCache?.find(t => t.id === parseInt(tournamentId));
  const isTourChampionship = t?.week_number === 27;
  return { cap: isTourChampionship ? 80 : 100, maxPicks: isTourChampionship ? 4 : 5, isTourChampionship };
}

async function loadAdminLineup() {
  const playerId = document.getElementById('adminSetLineupPlayer').value;
  const tournamentId = document.getElementById('adminSetLineupWeek').value;
  if (!playerId || !tournamentId) {
    showMsg('adminLineupMsg', 'Select a player and week first.', 'error');
    return;
  }

  // Fetch golfers if not cached
  if (!adminGolfersCache) {
    const { data: golfers } = await supabaseClient.from('golfers').select('id, name, salary').eq('is_active', true).order('name');
    adminGolfersCache = golfers || [];
  }

  // Populate all 5 dropdowns
  const options = '<option value="">-- Empty --</option>' +
    adminGolfersCache.map(g => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)} ($${escapeHtml(g.salary)})</option>`).join('');
  document.querySelectorAll('.admin-golfer-select').forEach(sel => {
    sel.innerHTML = options;
  });

  // Tour Championship (week 27): shrink to a 4-golfer field, hide/disable slot 5
  const { maxPicks, isTourChampionship } = getAdminLineupLimits(tournamentId);
  const slot5Group = document.getElementById('adminSlot5Group');
  const slot5Select = document.querySelector('.admin-golfer-select[data-slot="5"]');
  if (slot5Group) slot5Group.style.display = isTourChampionship ? 'none' : '';
  if (slot5Select) {
    slot5Select.disabled = isTourChampionship;
    if (isTourChampionship) slot5Select.value = '';
  }

  // Load existing lineup
  const { data: lineup } = await supabaseClient
    .from('lineups')
    .select('slot, golfer_id')
    .eq('player_id', playerId)
    .eq('tournament_id', tournamentId)
    .order('slot');

  if (lineup && lineup.length > 0) {
    lineup.forEach(l => {
      const sel = document.querySelector(`.admin-golfer-select[data-slot="${l.slot}"]`);
      if (sel) sel.value = l.golfer_id;
    });
  }

  const playerName = document.getElementById('adminSetLineupPlayer').selectedOptions[0].textContent;
  const weekName = document.getElementById('adminSetLineupWeek').selectedOptions[0].textContent;
  document.getElementById('adminLineupStatus').textContent = `${playerName} — ${weekName} (${lineup?.length || 0} of ${maxPicks} slots filled)`;
  document.getElementById('adminLineupEditor').style.display = 'block';
  updateAdminLineupSalary();
  showMsg('adminLineupMsg', '', '');
}

function updateAdminLineupSalary() {
  const tournamentId = document.getElementById('adminSetLineupWeek').value;
  const { cap } = getAdminLineupLimits(tournamentId);
  const selects = document.querySelectorAll('.admin-golfer-select:not(:disabled)');
  let total = 0;
  const ids = [];
  selects.forEach(sel => {
    const id = sel.value;
    if (id) {
      ids.push(id);
      const golfer = adminGolfersCache?.find(g => g.id === parseInt(id));
      if (golfer) total += golfer.salary;
    }
  });

  document.getElementById('adminLineupSalary').textContent = `Salary: $${total} / $${cap}`;
  document.getElementById('adminLineupSalary').style.color = total > cap ? 'var(--red)' : '';
  document.getElementById('adminLineupCapWarn').textContent = `OVER $${cap} SALARY CAP!`;
  document.getElementById('adminLineupCapWarn').style.display = total > cap ? 'block' : 'none';

  const hasDupes = ids.length !== new Set(ids).size;
  document.getElementById('adminLineupDupeWarn').style.display = hasDupes ? 'block' : 'none';
}

function clearAdminLineupSlots() {
  document.querySelectorAll('.admin-golfer-select').forEach(sel => { sel.value = ''; });
  updateAdminLineupSalary();
}

async function saveAdminLineup() {
  const playerId = parseInt(document.getElementById('adminSetLineupPlayer').value);
  const tournamentId = parseInt(document.getElementById('adminSetLineupWeek').value);
  if (!playerId || !tournamentId) {
    showMsg('adminLineupMsg', 'Select a player and week first.', 'error');
    return;
  }

  const { cap } = getAdminLineupLimits(tournamentId);

  // Collect selections
  const picks = [];
  document.querySelectorAll('.admin-golfer-select:not(:disabled)').forEach(sel => {
    if (sel.value) {
      picks.push({ golfer_id: parseInt(sel.value), slot: parseInt(sel.dataset.slot) });
    }
  });

  // Check for duplicates (the database checks this too)
  const golferIds = picks.map(p => p.golfer_id);
  if (golferIds.length !== new Set(golferIds).size) {
    showMsg('adminLineupMsg', 'Cannot save - duplicate golfer selected.', 'error');
    return;
  }

  // admin_save_lineup() is commissioner-only. It may save AFTER the lock, but it
  // still enforces golfer count, salary cap and usage limits, and it replaces the
  // old lineup in a single step - if anything fails the old lineup is untouched.
  // Leaving every slot empty clears the lineup.
  picks.sort((x, y) => x.slot - y.slot);
  const { error } = await supabaseClient.rpc('admin_save_lineup', {
    p_player_id: playerId,
    p_tournament_id: tournamentId,
    p_golfer_ids: picks.map(p => p.golfer_id),
    p_tiebreaker_golfer_id: null
  });
  if (error) {
    showMsg('adminLineupMsg', 'Not saved: ' + error.message, 'error');
    return;
  }

  showMsg('adminLineupMsg', picks.length === 0 ? 'Lineup cleared.' : `Lineup saved! (${picks.length} golfers)`, 'success');

  // Refresh View All Lineups if showing same week
  if (document.getElementById('viewLineupsWeek').value === String(tournamentId)) {
    viewLineups();
  }
}

function showMsg(id, text, type) {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = text;
    el.className = `admin-msg ${type}`;
  }
}
