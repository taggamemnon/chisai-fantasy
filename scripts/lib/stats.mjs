// Pure functions that turn raw Sleeper data into the numbers the site shows.
// Nothing here touches the network or the file system, so it is easy to test.

const round2 = (n) => Math.round(n * 100) / 100;

/** Sleeper stores season points as an integer plus a hundredths field. */
export const pts = (whole, decimal) => round2(Number(whole || 0) + Number(decimal || 0) / 100);

// Which player positions can fill each lineup slot.
export const SLOT_ELIGIBILITY = {
  QB: ['QB'],
  RB: ['RB'],
  WR: ['WR'],
  TE: ['TE'],
  K: ['K'],
  DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'],
  WRRB_FLEX: ['RB', 'WR'],
  REC_FLEX: ['WR', 'TE'],
  SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
  DL: ['DL', 'DE', 'DT'],
  LB: ['LB'],
  DB: ['DB', 'CB', 'S'],
  IDP_FLEX: ['DL', 'DE', 'DT', 'LB', 'DB', 'CB', 'S'],
};
const NON_STARTING = new Set(['BN', 'IR', 'TAXI']);

/** Positions a player can play. Team defenses use the team code as their id. */
export function playerPositions(id, players) {
  const p = players?.[id];
  if (p?.fpos?.length) return p.fpos;
  if (p?.pos) return [p.pos];
  if (/^[A-Z]{2,3}$/.test(String(id))) return ['DEF'];
  return [];
}

/**
 * Best possible lineup score for one week.
 * Slots are filled from the most restrictive (e.g. QB) to the least (e.g. SUPER_FLEX),
 * each with the highest scorer still available. Because Sleeper's flex slots are nested
 * supersets of the fixed positions, this greedy fill gives the true optimum.
 */
export function optimalLineup(rosterPositions, playersPoints, players) {
  const slots = rosterPositions
    .filter((s) => !NON_STARTING.has(s))
    .map((s) => ({ slot: s, ok: SLOT_ELIGIBILITY[s] ?? [s] }))
    .sort((a, b) => a.ok.length - b.ok.length);

  const pool = Object.entries(playersPoints ?? {})
    .map(([id, p]) => ({ id, points: Number(p) || 0, pos: playerPositions(id, players) }))
    .sort((a, b) => b.points - a.points);

  const used = new Set();
  let total = 0;
  const lineup = [];
  for (const { slot, ok } of slots) {
    const pick = pool.find((p) => !used.has(p.id) && p.pos.some((x) => ok.includes(x)));
    if (!pick) continue;
    used.add(pick.id);
    total += pick.points;
    lineup.push({ slot, id: pick.id, points: pick.points });
  }
  return { total: round2(total), lineup };
}

/** Map roster_id -> { ownerId, team, manager, avatar } for one season. */
export function teamDirectory(rosters, users) {
  const byUser = new Map(users.map((u) => [u.user_id, u]));
  const dir = new Map();
  for (const r of rosters) {
    const u = byUser.get(r.owner_id);
    dir.set(r.roster_id, {
      rosterId: r.roster_id,
      ownerId: r.owner_id ?? `roster-${r.roster_id}`,
      manager: u?.display_name ?? `Team ${r.roster_id}`,
      team: u?.metadata?.team_name || u?.display_name || `Team ${r.roster_id}`,
      avatar: u?.avatar ?? null,
    });
  }
  return dir;
}

/** Regular-season standings, using Sleeper's own win/loss and points totals. */
export function standings(rosters, dir) {
  return rosters
    .map((r) => {
      const s = r.settings ?? {};
      const games = (s.wins ?? 0) + (s.losses ?? 0) + (s.ties ?? 0);
      return {
        ...dir.get(r.roster_id),
        wins: s.wins ?? 0,
        losses: s.losses ?? 0,
        ties: s.ties ?? 0,
        winPct: games ? round2(((s.wins ?? 0) + (s.ties ?? 0) / 2) / games) : 0,
        pf: pts(s.fpts, s.fpts_decimal),
        pa: pts(s.fpts_against, s.fpts_against_decimal),
        maxPf: s.ppts != null ? pts(s.ppts, s.ppts_decimal) : null,
        streak: r.metadata?.streak ?? null,
        record: r.metadata?.record ?? null,
      };
    })
    .sort((a, b) => b.wins - a.wins || b.ties - a.ties || b.pf - a.pf)
    .map((row, i) => ({ rank: i + 1, ...row }));
}

/** Transaction counts per team. Only completed moves count; commissioner moves are left out. */
export function transactionLeaders(transactions, dir) {
  const counts = new Map();
  const bump = (rid) => {
    if (!counts.has(rid)) {
      counts.set(rid, { ...dir.get(rid), total: 0, waivers: 0, freeAgents: 0, trades: 0, faabSpent: 0, adds: 0 });
    }
    return counts.get(rid);
  };
  for (const rid of dir.keys()) bump(rid);

  for (const tx of transactions) {
    if (tx.status !== 'complete') continue;
    if (tx.type === 'trade') {
      for (const rid of tx.roster_ids ?? []) {
        const c = bump(rid);
        c.trades++;
        c.total++;
      }
    } else if (tx.type === 'waiver' || tx.type === 'free_agent') {
      const rid = tx.roster_ids?.[0];
      if (rid == null) continue;
      const c = bump(rid);
      if (tx.type === 'waiver') {
        c.waivers++;
        c.faabSpent += Number(tx.settings?.waiver_bid ?? 0);
      } else {
        c.freeAgents++;
      }
      c.adds += Object.keys(tx.adds ?? {}).length;
      c.total++;
    }
  }
  return [...counts.values()].filter((c) => c.team).sort((a, b) => b.total - a.total || b.trades - a.trades);
}

/**
 * Every completed move in a season, newest first, with player names filled in.
 * Each move lists the teams in it and what each one added and dropped. For a trade,
 * "adds" is what that team received (players and draft picks) and "drops" what it sent away.
 */
export function transactionLog(transactions, dir, players = {}) {
  const label = (id) => {
    const p = players?.[id];
    if (!p) return /^[A-Z]{2,3}$/.test(String(id)) ? `${id} D/ST` : `Player ${id}`;
    const meta = [p.pos, p.team].filter(Boolean).join(', ');
    return meta ? `${p.name} (${meta})` : p.name;
  };
  const out = [];
  for (const tx of transactions) {
    if (tx.status !== 'complete') continue;
    if (!['waiver', 'free_agent', 'trade'].includes(tx.type)) continue;
    const rids = tx.type === 'trade' ? tx.roster_ids ?? [] : (tx.roster_ids ?? []).slice(0, 1);
    const sides = rids
      .map((rid) => {
        const t = dir.get(rid);
        if (!t) return null;
        const adds = Object.entries(tx.adds ?? {}).filter(([, r]) => r === rid).map(([id]) => label(id));
        const drops = Object.entries(tx.drops ?? {}).filter(([, r]) => r === rid).map(([id]) => label(id));
        for (const pk of tx.draft_picks ?? []) {
          const name = `${pk.season} round ${pk.round} pick`;
          if (pk.owner_id === rid) adds.push(name);
          if (pk.previous_owner_id === rid) drops.push(name);
        }
        for (const b of tx.waiver_budget ?? []) {
          if (b.receiver === rid) adds.push(`$${b.amount} FAAB`);
          if (b.sender === rid) drops.push(`$${b.amount} FAAB`);
        }
        return { rosterId: rid, team: t.team, manager: t.manager, avatar: t.avatar ?? null, adds, drops };
      })
      .filter(Boolean);
    if (!sides.length) continue;
    out.push({
      id: tx.transaction_id ?? null,
      type: tx.type,
      week: Number(tx.leg) || null,
      at: Number(tx.status_updated ?? tx.created) || null,
      faab: tx.type === 'waiver' && tx.settings?.waiver_bid != null ? Number(tx.settings.waiver_bid) : null,
      sides,
    });
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || (b.week ?? 0) - (a.week ?? 0));
}

/**
 * Pair up each week's matchups into games.
 * matchupsByWeek: { [week]: matchup[] }. Returns one entry per game.
 */
export function games(matchupsByWeek, playoffWeekStart) {
  const out = [];
  for (const [weekStr, rows] of Object.entries(matchupsByWeek)) {
    const week = Number(weekStr);
    const groups = new Map();
    for (const m of rows ?? []) {
      if (m.matchup_id == null) continue;
      if (!groups.has(m.matchup_id)) groups.set(m.matchup_id, []);
      groups.get(m.matchup_id).push(m);
    }
    for (const pair of groups.values()) {
      if (pair.length !== 2) continue;
      const [a, b] = pair;
      const pa = Number(a.points ?? 0);
      const pb = Number(b.points ?? 0);
      if (pa === 0 && pb === 0) continue; // not played yet
      out.push({
        week,
        playoffs: Boolean(playoffWeekStart && week >= playoffWeekStart),
        a: { rosterId: a.roster_id, points: round2(pa) },
        b: { rosterId: b.roster_id, points: round2(pb) },
      });
    }
  }
  return out.sort((x, y) => x.week - y.week);
}

/**
 * Start/sit accuracy: points scored by the starters each week, compared with the best
 * lineup the manager could have set from the same roster.
 */
export function startSitAccuracy(matchupsByWeek, weeks, rosterPositions, players, dir) {
  const acc = new Map();
  for (const week of weeks) {
    for (const m of matchupsByWeek[week] ?? []) {
      if (!m.players_points) continue;
      const actual = Number(m.points ?? 0);
      const optimal = optimalLineup(rosterPositions, m.players_points, players).total;
      if (optimal <= 0) continue;
      if (!acc.has(m.roster_id)) {
        acc.set(m.roster_id, { ...dir.get(m.roster_id), actual: 0, optimal: 0, weeks: 0, perfectWeeks: 0, worstWeek: null });
      }
      const a = acc.get(m.roster_id);
      const lost = round2(Math.max(0, optimal - actual));
      a.actual += actual;
      a.optimal += optimal;
      a.weeks++;
      if (lost < 0.01) a.perfectWeeks++;
      if (!a.worstWeek || lost > a.worstWeek.lost) a.worstWeek = { week, lost };
    }
  }
  return [...acc.values()]
    .filter((a) => a.team)
    .map((a) => ({
      ...a,
      actual: round2(a.actual),
      optimal: round2(a.optimal),
      benchLeft: round2(a.optimal - a.actual),
      accuracy: a.optimal ? round2((a.actual / a.optimal) * 100) : 0,
    }))
    .sort((x, y) => y.accuracy - x.accuracy);
}

/** Champion, runner-up and third place from Sleeper's winners bracket (roster ids). */
export function bracketResults(winnersBracket) {
  const wb = winnersBracket ?? [];
  const final = wb.find((g) => g.p === 1) ?? [...wb].sort((a, b) => b.r - a.r || a.m - b.m)[0];
  const third = wb.find((g) => g.p === 3);
  const playoffTeams = new Set();
  for (const g of wb) {
    if (typeof g.t1 === 'number') playoffTeams.add(g.t1);
    if (typeof g.t2 === 'number') playoffTeams.add(g.t2);
  }
  return {
    champion: final?.w ?? null,
    runnerUp: final?.l ?? null,
    third: third?.w ?? null,
    playoffTeams: [...playoffTeams],
  };
}

/** Weeks that are fully scored for a season. */
export function completedWeeks(league, state, matchupsByWeek) {
  const weeks = Object.keys(matchupsByWeek).map(Number).sort((a, b) => a - b);
  const played = weeks.filter((w) => (matchupsByWeek[w] ?? []).some((m) => Number(m.points) > 0));
  if (league.status === 'complete') return played;
  const last = Number(league.settings?.last_scored_leg ?? 0) || Math.max(0, Number(state?.week ?? 0) - 1);
  return played.filter((w) => w <= last);
}

// Injury designations that Sleeper lets a league allow on IR, and the league setting for each.
// IR and PUP are always allowed when the league has IR slots.
const RESERVE_RULES = [
  { status: 'Out', key: 'reserve_allow_out' },
  { status: 'Doubtful', key: 'reserve_allow_doubtful' },
  { status: 'Sus', key: 'reserve_allow_sus', label: 'Suspended' },
  { status: 'COV', key: 'reserve_allow_cov', label: 'COVID' },
  { status: 'NA', key: 'reserve_allow_na', label: 'Not with team (NA)' },
  { status: 'DNR', key: 'reserve_allow_dnr', label: 'Did not report' },
];

/** Which injury statuses this league accepts in IR slots. Empty when the league has no IR. */
export function irRules(settings) {
  if (!Number(settings?.reserve_slots)) return [];
  return ['IR', 'PUP', ...RESERVE_RULES.filter((r) => settings[r.key]).map((r) => r.label ?? r.status)];
}

/** Can this player go in one of the league's IR slots right now? */
export function irEligible(player, settings) {
  if (!Number(settings?.reserve_slots)) return false;
  const inj = String(player?.injury ?? '').toUpperCase();
  const status = String(player?.status ?? '');
  if (inj === 'IR' || inj === 'PUP' || status === 'Injured Reserve' || status === 'Physically Unable to Perform') return true;
  const rule = RESERVE_RULES.find((r) => r.status.toUpperCase() === inj);
  return rule ? Boolean(settings[rule.key]) : false;
}

/**
 * Waiver wire: the best players nobody in the league has rostered, and what is trending
 * across all of Sleeper. pool is sorted by Sleeper's search rank (most relevant first).
 */
export function waiverWire({ pool = [], trending = {}, research = null, rosters = [], dir, settings = {}, players = {}, rosterPositions = [], limit = 60 }) {
  // Positions this league can start. Others (e.g. K in a league without kickers) are flagged so
  // the page can hide them by default.
  const leaguePositions = new Set(rosterPositions.flatMap((s) => SLOT_ELIGIBILITY[s] ?? []));
  const pct = research?.players ?? {};
  const hasResearch = Object.keys(pct).length > 0;
  const owner = new Map();
  for (const r of rosters) {
    for (const id of [...(r.players ?? []), ...(r.reserve ?? []), ...(r.taxi ?? [])]) owner.set(String(id), r.roster_id);
  }
  const byId = new Map(pool.map((p) => [p.id, p]));
  const decorate = (p) => ({
    id: p.id,
    name: p.name,
    pos: p.pos,
    team: p.team,
    injury: p.injury ?? null,
    irEligible: irEligible(p, settings),
    age: p.age ?? null,
    exp: p.exp ?? null,
    rostered: pct[p.id]?.[0] ?? null,
    started: pct[p.id]?.[1] ?? null,
  });
  // With % rostered available, show the most rostered free agents first, like the Sleeper app.
  let available = pool.filter((p) => !owner.has(p.id));
  if (hasResearch) {
    available = available
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (pct[b.p.id]?.[0] ?? -1) - (pct[a.p.id]?.[0] ?? -1) || a.i - b.i)
      .map(({ p }) => p);
  }
  const freeAgents = available.slice(0, limit).map(decorate);
  const trend = (rows) =>
    (rows ?? []).map(({ player_id, count }) => {
      const id = String(player_id);
      const p = byId.get(id) ?? (players[id] ? { id, ...players[id] } : { id, name: `Player ${id}`, pos: null, team: null });
      const rid = owner.get(id);
      return { ...decorate(p), count, rosteredBy: rid != null ? dir?.get(rid)?.team ?? null : null };
    });
  const trendingFree = trend(trending.add)
    .filter((p) => !p.rosteredBy)
    .map((p) => ({ ...p, offLeague: Boolean(leaguePositions.size && p.pos && !leaguePositions.has(p.pos)) }));
  return {
    reserveSlots: Number(settings.reserve_slots) || 0,
    irRules: irRules(settings),
    freeAgents,
    // Only players nobody in Chisai has, since those are the ones you can pick up.
    trendingAdds: trendingFree,
    offLeaguePositions: [...new Set(trendingFree.filter((p) => p.offLeague).map((p) => p.pos))],
    trendingAt: trending.fetched_at ?? null,
    hasResearch,
    researchAt: hasResearch ? research.fetched_at ?? null : null,
    researchWeek: hasResearch ? research.week ?? null : null,
  };
}
