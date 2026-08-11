// CVC Fantasy Golf 2026 - Money Page

document.addEventListener('DOMContentLoaded', async () => {
  await Promise.all([loadEntryFees(), loadWeeklyBonuses()]);
});

async function loadEntryFees() {
  const { data: fees } = await supabaseClient.from('entry_fees').select('*, players(id, name)').order('players(name)');
  const isAdmin = getCurrentPlayer()?.is_commissioner || false;
  const tbody = document.getElementById('entryFeeBody');

  if (!fees || fees.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="loading">No entry fee data yet</td></tr>';
    return;
  }

  const sorted = fees.sort((a, b) => (a.players?.name || '').localeCompare(b.players?.name || ''));
  let paidCount = 0;
  let paidTotal = 0;

  tbody.innerHTML = sorted.map(f => {
    if (f.paid) { paidCount++; paidTotal += f.amount; }
    const statusBadge = f.paid
      ? '<span class="money-paid">Paid</span>'
      : '<span class="money-unpaid">Unpaid</span>';
    const dateStr = f.paid_date || '-';
    const adminToggle = isAdmin
      ? `<button class="money-toggle-btn" onclick="togglePaid(${f.id}, ${!f.paid})">${f.paid ? 'Mark Unpaid' : 'Mark Paid'}</button>`
      : '';

    return `<tr>
      <td><strong>${f.players?.name || '-'}</strong></td>
      <td style="text-align:center">$${f.amount}</td>
      <td style="text-align:center">${statusBadge} ${adminToggle}</td>
      <td style="text-align:center">${dateStr}</td>
    </tr>`;
  }).join('');

  const totalOwed = sorted.length * 200;
  document.getElementById('entryFeeTotals').innerHTML = `
    <td colspan="2">Total: ${paidCount} of ${sorted.length} paid</td>
    <td style="text-align:center; color:${paidTotal < totalOwed ? 'var(--red)' : 'var(--augusta)'};">$${paidTotal.toLocaleString()} / $${totalOwed.toLocaleString()}</td>
    <td></td>`;
}

async function togglePaid(feeId, newStatus) {
  const updates = { paid: newStatus };
  if (newStatus) {
    updates.paid_date = new Date().toISOString().split('T')[0];
  } else {
    updates.paid_date = null;
  }
  await supabaseClient.from('entry_fees').update(updates).eq('id', feeId);
  await loadEntryFees();
}

async function loadWeeklyBonuses() {
  const { data: players } = await supabaseClient.from('players').select('id, name').neq('is_guest', true).order('name');
  const { data: tournaments } = await supabaseClient
    .from('tournaments')
    .select('id, week_number, short_name, name, is_complete')
    .eq('is_complete', true)
    .order('sort_order');
  const { data: bonusRows } = await supabaseClient
    .from('weekly_bonuses')
    .select('tournament_id, player_id, bonus_amount, bonus_type, players(name)');
  const { data: scores } = await supabaseClient
    .from('weekly_scores')
    .select('player_id, tournament_id, total_earnings');

  if (!players || !tournaments || tournaments.length === 0) {
    document.getElementById('weeklyBonusBody').innerHTML = '<tr><td colspan="6" class="loading">No completed tournaments yet</td></tr>';
    document.getElementById('winningsBody').innerHTML = '<tr><td colspan="7" class="loading">No data yet</td></tr>';
    return;
  }

  // Weekly bonus winners are pulled from the weekly_bonuses table, which the
  // admin panel populates when a week's earnings are saved (ties get one row
  // per tied player with the bonus split evenly). As a fallback for
  // completed weeks the admin hasn't (re)saved yet, compute the high
  // earner(s) live from weekly_scores so the page isn't blank.
  const bonusByTournament = {};
  (bonusRows || []).forEach(b => { (bonusByTournament[b.tournament_id] = bonusByTournament[b.tournament_id] || []).push(b); });

  const scoreMap = {};
  (scores || []).forEach(s => { scoreMap[`${s.player_id}-${s.tournament_id}`] = parseFloat(s.total_earnings || 0); });

  const playerBonuses = {}; // player_id -> total bonus earned
  players.forEach(p => { playerBonuses[p.id] = 0; });

  const weeklyBonusData = tournaments.map(t => {
    const scheduleInfo = getWeeklyBonusInfo(t.week_number);
    const saved = bonusByTournament[t.id];

    let winners = []; // [{ id, name, share }]
    let earnings = 0;
    let bonusType = scheduleInfo?.type || '-';
    let totalBonus = scheduleInfo?.amount || 0;

    if (saved && saved.length > 0) {
      winners = saved.map(b => ({
        id: b.player_id,
        name: b.players?.name || players.find(p => p.id === b.player_id)?.name || '-',
        share: parseFloat(b.bonus_amount || 0)
      }));
      bonusType = saved[0].bonus_type || bonusType;
      totalBonus = winners.reduce((sum, w) => sum + w.share, 0);
      earnings = scoreMap[`${winners[0].id}-${t.id}`] || 0;
    } else {
      const maxEarnings = Math.max(0, ...players.map(p => scoreMap[`${p.id}-${t.id}`] || 0));
      if (maxEarnings > 0) {
        const tied = players.filter(p => (scoreMap[`${p.id}-${t.id}`] || 0) === maxEarnings);
        const share = Math.round((totalBonus / tied.length) * 100) / 100;
        winners = tied.map(p => ({ id: p.id, name: p.name, share }));
        earnings = maxEarnings;
      }
    }

    winners.forEach(w => {
      playerBonuses[w.id] = (playerBonuses[w.id] || 0) + w.share;
    });

    return {
      week: t.week_number,
      name: t.short_name,
      type: bonusType,
      bonus: totalBonus,
      winner: winners.length > 0 ? winners.map(w => w.name).join(' & ') : '-',
      earnings
    };
  });

  // Render weekly bonus table
  document.getElementById('weeklyBonusBody').innerHTML = weeklyBonusData.map(w => {
    const typeClass = w.type === 'Major' ? 'money-major' : w.bonus === 40 ? 'money-signature' : 'money-fullfield';
    return `<tr>
      <td>Week ${w.week}</td>
      <td>${w.name}</td>
      <td style="text-align:center"><span class="${typeClass}">${w.type}</span></td>
      <td style="text-align:center">$${w.bonus}</td>
      <td><strong>${w.winner}</strong></td>
      <td style="text-align:center">${w.earnings > 0 ? formatCurrency(w.earnings) : '-'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="loading">No completed tournaments yet</td></tr>';

  // Running total of bonus money distributed vs. remaining in the season pot
  const distributed = Object.values(playerBonuses).reduce((a, b) => a + b, 0);
  const remaining = Math.max(0, WEEKLY_BONUS_TOTAL_POT - distributed);
  const potSummary = document.getElementById('bonusPotSummary');
  if (potSummary) {
    potSummary.textContent = `$${distributed.toLocaleString()} distributed of $${WEEKLY_BONUS_TOTAL_POT.toLocaleString()} weekly pot ($${remaining.toLocaleString()} remaining)`;
  }

  await loadWinningsTracker(players, playerBonuses);
}

// Regular season & playoff prize rules (mirrors the bracket math in
// playoffs.js). Regular season prizes and playoff qualification are only
// knowable once the regular season (weeks 1-21) is fully complete; playoff
// round prizes unlock progressively as each round completes.
const REG_SEASON_WINNER_PRIZE = 350;
const REG_SEASON_TIE_POT = 480;
const PLAYOFF_SPOT_BONUS = 130;
const PLAYOFF_FINALS_NO_ADVANCE_BONUS = 130;
const PLAYOFF_FINALIST_ADVANCE_BONUS = 225;
const PLAYOFF_CHAMPION_BONUS = 500;
const SEMIFINAL_WEEKS = [22, 23, 24];
const REG_SEASON_BONUS_CAP = 400000;
const ENTRY_FEE_AMOUNT = 200;

function moneyStr(amount) {
  const n = Number(amount) || 0;
  return '$' + n.toFixed(2).replace(/\.00$/, '');
}

function netStr(amount) {
  const n = Number(amount) || 0;
  return (n < 0 ? '-' : '') + moneyStr(Math.abs(n));
}

async function loadWinningsTracker(players, playerBonuses) {
  const { data: entryFees } = await supabaseClient.from('entry_fees').select('player_id, paid');
  const paidMap = {};
  (entryFees || []).forEach(f => { paidMap[f.player_id] = !!f.paid; });

  const { data: tournaments } = await supabaseClient
    .from('tournaments')
    .select('id, week_number, is_complete, picks_locked, first_tee_time')
    .order('week_number');

  const now = new Date();
  const started = t => t.is_complete || t.picks_locked || (t.first_tee_time && new Date(t.first_tee_time) <= now);

  let scores = [];
  for (let from = 0; ; from += 1000) {
    const { data: batch } = await supabaseClient
      .from('weekly_scores')
      .select('player_id, tournament_id, total_earnings')
      .range(from, from + 999);
    if (!batch || batch.length === 0) break;
    scores = scores.concat(batch);
    if (batch.length < 1000) break;
  }
  const scoreMap = {};
  scores.forEach(s => { scoreMap[`${s.player_id}-${s.tournament_id}`] = parseFloat(s.total_earnings || 0); });

  const { data: playoffResults } = await supabaseClient
    .from('playoff_results')
    .select('player_id, round, tiebreaker_earnings');
  const tiebreakerMap = {};
  (playoffResults || []).forEach(r => { tiebreakerMap[`${r.player_id}-${r.round}`] = parseFloat(r.tiebreaker_earnings || 0); });
  const tiebreakerFor = (playerId, round) => tiebreakerMap[`${playerId}-${round}`] || 0;

  // ----- Regular season standings (weeks 1-21) -----
  const regSeasonT = (tournaments || []).filter(t => t.week_number <= 21);
  const regSeasonComplete = regSeasonT.length === 21 && regSeasonT.every(t => t.is_complete);

  const regStandings = players.map(p => ({
    player_id: p.id,
    total: regSeasonT.reduce((sum, t) => sum + (scoreMap[`${p.id}-${t.id}`] || 0), 0)
  })).sort((a, b) => b.total - a.total);

  // Regular season prize: $350 outright, or the $480 pot split among ties for 1st.
  const regSeasonPrize = {};
  if (regSeasonComplete && regStandings.length > 0) {
    const topTotal = regStandings[0].total;
    const tiedForFirst = regStandings.filter(s => s.total === topTotal);
    const share = tiedForFirst.length > 1 ? REG_SEASON_TIE_POT / tiedForFirst.length : REG_SEASON_WINNER_PRIZE;
    tiedForFirst.forEach(s => { regSeasonPrize[s.player_id] = share; });
  }

  // Playoff field (top 6 of regular season) is only final once the season is complete.
  const qualifierIds = regSeasonComplete ? new Set(regStandings.slice(0, 6).map(s => s.player_id)) : new Set();
  const seed1Id = regStandings[0]?.player_id;
  const seed1Bonus = regSeasonComplete
    ? Math.max(0, Math.min(REG_SEASON_BONUS_CAP, (regStandings[0]?.total || 0) - (regStandings[1]?.total || 0)))
    : 0;

  // ----- Semifinal (weeks 22-24): top 3 of the 6 qualifiers advance -----
  const semiT = (tournaments || []).filter(t => SEMIFINAL_WEEKS.includes(t.week_number)).sort((a, b) => a.week_number - b.week_number);
  const semiComplete = semiT.length === SEMIFINAL_WEEKS.length && semiT.every(t => t.is_complete);

  const semiResults = [...qualifierIds].map(pid => {
    const weekTotals = semiT.map(t => started(t) ? (scoreMap[`${pid}-${t.id}`] || 0) : 0);
    if (pid === seed1Id && seed1Bonus > 0) weekTotals[0] += seed1Bonus;
    const total = weekTotals.reduce((a, b) => a + b, 0);
    return { player_id: pid, total, tiebreaker: tiebreakerFor(pid, 'semifinal') };
  });
  semiResults.sort((a, b) => (b.total - a.total) || (b.tiebreaker - a.tiebreaker));

  const finalistIds = new Set(semiComplete ? semiResults.slice(0, 3).map(r => r.player_id) : []);
  const semiEliminatedIds = new Set(semiComplete ? semiResults.slice(3).map(r => r.player_id) : []);

  // ----- Finals Week 1 (week 25): eliminates the lowest of the 3 finalists -----
  const week25 = (tournaments || []).find(t => t.week_number === 25);
  const week26 = (tournaments || []).find(t => t.week_number === 26);
  const week27 = (tournaments || []).find(t => t.week_number === 27);

  let elimResults = null;
  if (finalistIds.size === 3 && week25 && started(week25)) {
    elimResults = [...finalistIds].map(pid => ({
      player_id: pid,
      wk1: scoreMap[`${pid}-${week25.id}`] || 0,
      tiebreaker: tiebreakerFor(pid, 'finals_w1')
    }));
    elimResults.sort((a, b) => (b.wk1 - a.wk1) || (b.tiebreaker - a.tiebreaker));
  }
  const week25Complete = !!(week25 && week25.is_complete);
  const eliminatedWk1Id = (week25Complete && elimResults) ? elimResults[2].player_id : null;
  const survivorIds = (week25Complete && elimResults) ? [elimResults[0].player_id, elimResults[1].player_id] : [];

  // ----- Championship (weeks 26+27 combined): decides the champion -----
  let champResults = null;
  if (survivorIds.length === 2 && ((week26 && started(week26)) || (week27 && started(week27)))) {
    champResults = survivorIds.map(pid => {
      const wk2 = week26 && started(week26) ? (scoreMap[`${pid}-${week26.id}`] || 0) : 0;
      const wk3 = week27 && started(week27) ? (scoreMap[`${pid}-${week27.id}`] || 0) : 0;
      return { player_id: pid, total: wk2 + wk3, tiebreaker: tiebreakerFor(pid, 'finals_w2') + tiebreakerFor(pid, 'finals_w3') };
    });
    champResults.sort((a, b) => (b.total - a.total) || (b.tiebreaker - a.tiebreaker));
  }
  const week27Complete = !!(week27 && week27.is_complete);
  const championId = (week27Complete && champResults) ? champResults[0].player_id : null;

  // ----- Playoff earnings per player -----
  // All 6 qualifiers earn the $130 playoff-spot bonus immediately. Further
  // money layers on as each round resolves; `tbd` stays true while more
  // money could still be coming for that player.
  const playoffEarnings = {};
  const playoffTBD = {};
  players.forEach(p => {
    playoffEarnings[p.id] = 0;
    playoffTBD[p.id] = false;
    if (!qualifierIds.has(p.id)) return;

    let amount = PLAYOFF_SPOT_BONUS;
    let tbd = true;

    if (semiComplete) {
      if (semiEliminatedIds.has(p.id)) {
        tbd = false; // eliminated in the semifinal - no further rounds apply
      } else if (week25Complete) {
        if (p.id === eliminatedWk1Id) {
          amount += PLAYOFF_FINALS_NO_ADVANCE_BONUS;
          tbd = false;
        } else {
          amount += PLAYOFF_FINALIST_ADVANCE_BONUS;
          if (week27Complete && championId != null) {
            tbd = false;
            if (p.id === championId) amount += PLAYOFF_CHAMPION_BONUS;
          }
        }
      }
    }

    playoffEarnings[p.id] = amount;
    playoffTBD[p.id] = tbd;
  });

  // ----- Render -----
  const rows = players.map(p => {
    const bonuses = playerBonuses[p.id] || 0;
    const regPrizeAmount = regSeasonPrize[p.id] || 0;
    const playoffAmount = playoffEarnings[p.id] || 0;
    const totalEarned = bonuses + (regSeasonComplete ? regPrizeAmount : 0) + playoffAmount;
    return {
      name: p.name,
      bonuses,
      regPrizeAmount,
      playoffAmount,
      isQualifier: qualifierIds.has(p.id),
      playoffTBD: playoffTBD[p.id],
      totalEarned,
      paid: !!paidMap[p.id],
      net: totalEarned - ENTRY_FEE_AMOUNT
    };
  }).sort((a, b) => b.totalEarned - a.totalEarned);

  document.getElementById('winningsBody').innerHTML = rows.map(r => {
    const bonusCell = r.bonuses > 0 ? moneyStr(r.bonuses) : '-';
    const regCell = !regSeasonComplete ? 'TBD' : moneyStr(r.regPrizeAmount);
    let playoffCell;
    if (!regSeasonComplete) {
      playoffCell = 'TBD';
    } else if (!r.isQualifier) {
      playoffCell = moneyStr(0);
    } else {
      playoffCell = moneyStr(r.playoffAmount) + (r.playoffTBD ? ' (TBD)' : '');
    }

    return `<tr>
      <td><strong>${r.name}</strong></td>
      <td style="text-align:center">${bonusCell}</td>
      <td style="text-align:center">${regCell}</td>
      <td style="text-align:center">${playoffCell}</td>
      <td style="text-align:center; font-weight:600;">${moneyStr(r.totalEarned)}</td>
      <td style="text-align:center">${r.paid ? '✅' : '❌'}</td>
      <td style="text-align:center; color:${r.net < 0 ? 'var(--red)' : 'var(--augusta)'};">${netStr(r.net)}</td>
    </tr>`;
  }).join('');
}
