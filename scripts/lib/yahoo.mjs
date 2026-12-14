// Turns saved Yahoo Fantasy API responses into the same season shape the site builds from
// Sleeper data, so Yahoo seasons show up in the record book, champions list and season pages.
// Pure functions only: no network, no file system.

import { list, merge } from './yahoo-client.mjs';
import { games as pairGames, startSitAccuracy, transactionLeaders, transactionLog } from './stats.mjs';

const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);
const round2 = (n) => Math.round(n * 100) / 100;
const leagueParts = (json) => merge(json?.fantasy_content?.league);
// Yahoo player ids get a prefix so they can never collide with Sleeper ids.
const pid = (id) => `y${id}`;

/** Yahoo roster slot -> the Sleeper slot name stats.mjs understands. */
const SLOT = { 'W/R/T': 'FLEX', 'W/R': 'WRRB_FLEX', 'W/T': 'REC_FLEX', 'Q/W/R/T': 'SUPER_FLEX', 'D/ST': 'DEF', D: 'IDP_FLEX', 'IR+': 'IR', NA: 'IR' };
const REAL_POSITIONS = new Set(['QB', 'RB', 'WR', 'TE', 'K', 'DEF', 'DL', 'DE', 'DT', 'LB', 'DB', 'CB', 'S']);
const slotName = (p) => SLOT[p] ?? p;

/** League metadata from GET /league/{key}. */
export function parseLeague(json) {
  const l = leagueParts(json);
  return {
    leagueKey: l.league_key,
    leagueId: String(l.league_id ?? ''),
    name: l.name,
    season: String(l.season),
    logo: l.logo_url || null,
    url: l.url ?? null,
    numTeams: num(l.num_teams),
    startWeek: num(l.start_week) || 1,
    endWeek: num(l.end_week) || num(l.current_week),
    finished: String(l.is_finished) === '1',
  };
}

/** Settings from GET /league/{key}/settings: playoff format and lineup slots. */
export function parseSettings(json) {
  const s = merge(leagueParts(json).settings);
  const rosterPositions = [];
  for (const rp of list(s.roster_positions)) {
    const r = rp.roster_position ?? rp;
    for (let i = 0; i < (num(r.count) || 1); i++) rosterPositions.push(slotName(r.position));
  }
  return {
    playoffStartWeek: num(s.playoff_start_week) || null,
    playoffTeams: num(s.num_playoff_teams) || null,
    usesFaab: String(s.uses_faab) === '1',
    rosterPositions,
  };
}

function parseTeam(raw) {
  const t = merge(raw);
  const m = merge(list(t.managers)[0]?.manager ?? {});
  const logo = merge(list(t.team_logos)[0]?.team_logo ?? {}).url ?? null;
  return {
    teamKey: t.team_key,
    teamId: num(t.team_id),
    name: t.name,
    logo,
    manager: {
      guid: m.guid ?? null,
      managerId: m.manager_id ?? null,
      nickname: m.nickname && m.nickname !== '--hidden--' ? m.nickname : null,
    },
    clinchedPlayoffs: String(t.clinched_playoffs) === '1',
    raw: t,
  };
}

/** Teams and final standings from GET /league/{key}/standings. */
export function parseStandings(json) {
  const st = merge(leagueParts(json).standings);
  return list(st.teams).map((x) => {
    const t = parseTeam(x.team);
    const ts = t.raw.team_standings ?? {};
    const o = ts.outcome_totals ?? {};
    return {
      ...t,
      raw: undefined,
      rank: num(ts.rank) || null,
      playoffSeed: num(ts.playoff_seed) || null,
      wins: num(o.wins),
      losses: num(o.losses),
      ties: num(o.ties),
      pf: round2(num(ts.points_for ?? t.raw.team_points?.total)),
      pa: round2(num(ts.points_against)),
      streak: ts.streak ? `${ts.streak.value}${String(ts.streak.type).slice(0, 1).toUpperCase()}` : null,
    };
  });
}

/** Matchups from GET /league/{key}/scoreboard;week=N. */
export function parseScoreboard(json) {
  const sb = leagueParts(json).scoreboard ?? {};
  const inner = merge(sb['0'] ?? sb);
  return list(inner.matchups).map(({ matchup: m }) => {
    const teams = list(m['0']?.teams ?? m.teams).map((x) => {
      const t = merge(x.team);
      return { teamId: num(t.team_id), points: round2(num(t.team_points?.total)) };
    });
    return {
      week: num(m.week),
      weekStart: m.week_start ?? null,
      weekEnd: m.week_end ?? null,
      playoffs: String(m.is_playoffs) === '1',
      consolation: String(m.is_consolation) === '1',
      teams,
    };
  });
}

/**
 * Transactions from GET /league/{key}/transactions, converted to Sleeper's format so the
 * existing counting and move-log code works unchanged. Returns { transactions, players }.
 */
export function parseTransactions(json, teamIdByKey, weekOf = () => null) {
  const players = {};
  const out = [];
  const tid = (key) => teamIdByKey.get(key) ?? null;
  for (const item of list(leagueParts(json).transactions)) {
    const tx = merge(item.transaction);
    if (tx.status && tx.status !== 'successful') continue;
    const adds = {};
    const drops = {};
    let source = null;
    for (const p of list(tx.players)) {
      const pl = merge(p.player);
      const id = pid(pl.player_id);
      players[id] = { name: pl.name?.full ?? `Player ${pl.player_id}`, pos: pl.display_position ?? null, team: pl.editorial_team_abbr?.toUpperCase() ?? null };
      const td = merge(Array.isArray(pl.transaction_data) ? pl.transaction_data[0] : pl.transaction_data ?? {});
      if (td.type === 'add' || td.type === 'trade') adds[id] = tid(td.destination_team_key);
      if (td.type === 'drop') drops[id] = tid(td.source_team_key);
      if (td.type === 'trade' && td.source_team_key) drops[id] = tid(td.source_team_key);
      if (td.type === 'add') source = td.source_type;
    }
    const at = num(tx.timestamp) * 1000 || null;
    let type;
    let rosterIds;
    if (tx.type === 'trade') {
      type = 'trade';
      rosterIds = [tid(tx.trader_team_key), tid(tx.tradee_team_key)].filter((x) => x != null);
    } else if (['add', 'drop', 'add/drop'].includes(tx.type)) {
      // Sleeper calls a drop on its own a free-agent move too, so do the same.
      type = source === 'waivers' ? 'waiver' : 'free_agent';
      const owner = Object.values(adds)[0] ?? Object.values(drops)[0];
      rosterIds = owner == null ? [] : [owner];
    } else {
      continue; // commish moves and anything else
    }
    out.push({
      transaction_id: tx.transaction_key ?? tx.transaction_id,
      type,
      status: 'complete',
      roster_ids: rosterIds,
      adds,
      drops,
      settings: tx.faab_bid != null ? { waiver_bid: num(tx.faab_bid) } : null,
      leg: weekOf(at),
      status_updated: at,
      created: at,
    });
  }
  return { transactions: out, players };
}

/** One team's roster for one week from GET /team/{key}/roster;week=N/players/stats;type=week;week=N. */
export function parseRoster(json) {
  const team = merge(json?.fantasy_content?.team);
  const roster = merge(team.roster ?? {});
  return list(roster['0']?.players ?? roster.players).map(({ player }) => {
    const p = merge(player);
    const sel = merge(p.selected_position);
    return {
      id: pid(p.player_id),
      name: p.name?.full ?? null,
      team: p.editorial_team_abbr?.toUpperCase() ?? null,
      pos: p.display_position ?? null,
      eligible: list(p.eligible_positions).map((e) => e.position ?? e),
      slot: slotName(sel.position),
      points: round2(num(merge(p.player_points ?? {}).total)),
    };
  });
}

/** Week number for a timestamp, from the week start/end dates on the scoreboard. */
export function weekFinder(matchups) {
  const ranges = new Map();
  for (const m of matchups) if (m.weekStart && m.weekEnd) ranges.set(m.week, [Date.parse(`${m.weekStart}T00:00:00Z`), Date.parse(`${m.weekEnd}T23:59:59Z`)]);
  const sorted = [...ranges.entries()].sort((a, b) => a[0] - b[0]);
  return (ms) => {
    if (!ms || !sorted.length) return null;
    for (const [w, [, end]] of sorted) if (ms <= end + 36 * 3600 * 1000) return w; // moves on Tuesday count for the week just played
    return sorted.at(-1)[0];
  };
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Decide which Sleeper user each Yahoo manager is, so records follow the person across the move.
 * Order: the hand-kept map in data/yahoo/managers.json (Yahoo guid -> Sleeper user id), then an exact
 * match of Yahoo nickname or team name against Sleeper display names and team names.
 * Unmatched managers keep a stable "yahoo:<guid>" id.
 */
export function matchManagers(teams, sleeperPeople, manualMap = {}) {
  const byName = new Map();
  for (const p of sleeperPeople) for (const n of [p.manager, p.team]) if (norm(n)) byName.set(norm(n), p.ownerId);
  return new Map(
    teams.map((t) => {
      const guid = t.manager.guid ?? `team-${t.teamId}`;
      const manual = manualMap[guid];
      const auto = byName.get(norm(t.manager.nickname)) ?? byName.get(norm(t.name));
      return [t.teamId, { ownerId: manual || auto || `yahoo:${guid}`, how: manual ? 'manual' : auto ? 'name' : 'none' }];
    }),
  );
}

/**
 * Build one season in the shape scripts/build-stats.mjs produces for Sleeper seasons.
 * raw: { league, settings, standings, scoreboards: {week: json}, transactions, rosters: {teamId: {week: parsedRoster}} }
 */
export function yahooSeason(raw, { sleeperPeople = [], manualMap = {} } = {}) {
  const league = parseLeague(raw.league);
  const settings = parseSettings(raw.settings);
  const teams = parseStandings(raw.standings);
  const owners = matchManagers(teams, sleeperPeople, manualMap);
  // Once a Yahoo manager is matched, show their Sleeper name so they read the same everywhere.
  const sleeperName = new Map(sleeperPeople.map((p) => [p.ownerId, p.manager]));

  const dir = new Map(
    teams.map((t) => [
      t.teamId,
      { rosterId: t.teamId, ownerId: owners.get(t.teamId).ownerId, manager: sleeperName.get(owners.get(t.teamId).ownerId) ?? t.manager.nickname ?? t.name, team: t.name, avatar: t.logo },
    ]),
  );
  const team = (id) => (id == null ? null : dir.get(id) ?? null);

  const standings = teams
    .map((t) => {
      const g = t.wins + t.losses + t.ties;
      return { ...dir.get(t.teamId), wins: t.wins, losses: t.losses, ties: t.ties, winPct: g ? round2((t.wins + t.ties / 2) / g) : 0, pf: t.pf, pa: t.pa, maxPf: null, streak: t.streak, record: null, finalRank: t.rank, seed: t.playoffSeed };
    })
    // Regular-season order, like the Sleeper standings: wins, then points for.
    .sort((a, b) => b.wins - a.wins || b.ties - a.ties || b.pf - a.pf)
    .map((row, i) => ({ rank: i + 1, ...row }));

  // Games, as Sleeper-style matchups so the shared pairing code is used.
  const matchups = Object.values(raw.scoreboards ?? {}).flatMap(parseScoreboard);
  const byWeek = {};
  matchups.forEach((m, i) => {
    if (m.teams.length !== 2) return;
    (byWeek[m.week] ??= []).push(...m.teams.map((t) => ({ matchup_id: i + 1, roster_id: t.teamId, points: t.points })));
  });
  const playoffWeekStart = settings.playoffStartWeek;
  const games = pairGames(byWeek, playoffWeekStart);
  const weeks = Object.keys(byWeek).map(Number).sort((a, b) => a - b);

  // Final placings: Yahoo's final rank once the season is over.
  const byRank = (r) => teams.find((t) => t.rank === r)?.teamId ?? null;
  const playoffTeams = teams
    .filter((t) => (t.playoffSeed && settings.playoffTeams ? t.playoffSeed <= settings.playoffTeams : t.clinchedPlayoffs))
    .map((t) => dir.get(t.teamId).ownerId);

  // Transactions.
  const teamIdByKey = new Map(teams.map((t) => [t.teamKey, t.teamId]));
  const { transactions, players: txPlayers } = raw.transactions ? parseTransactions(raw.transactions, teamIdByKey, weekFinder(matchups)) : { transactions: [], players: {} };

  // Start/sit from weekly rosters.
  const players = { ...txPlayers };
  const ssByWeek = {};
  for (const [teamId, byW] of Object.entries(raw.rosters ?? {})) {
    for (const [w, rows] of Object.entries(byW ?? {})) {
      const pp = {};
      let actual = 0;
      for (const r of rows ?? []) {
        const fpos = r.eligible.filter((p) => REAL_POSITIONS.has(slotName(p))).map(slotName);
        players[r.id] = { name: r.name, pos: r.pos, team: r.team, fpos: fpos.length ? fpos : [slotName(r.pos)] };
        pp[r.id] = r.points;
        if (!['BN', 'IR'].includes(r.slot)) actual += r.points;
      }
      (ssByWeek[w] ??= []).push({ roster_id: Number(teamId), points: round2(actual), players_points: pp });
    }
  }
  const ssWeeks = Object.keys(ssByWeek).map(Number).sort((a, b) => a - b);
  const startSit = ssWeeks.length ? startSitAccuracy(ssByWeek, ssWeeks, settings.rosterPositions, players, dir) : [];

  return {
    source: 'yahoo',
    leagueId: league.leagueKey,
    season: league.season,
    name: league.name,
    avatar: league.logo,
    status: league.finished ? 'complete' : 'in_season',
    playoffWeekStart,
    playoffSpots: settings.playoffTeams,
    weeksPlayed: weeks.length,
    lastWeek: weeks.at(-1) ?? 0,
    standings,
    transactions: transactionLeaders(transactions, dir),
    txLog: transactionLog(transactions, dir, players),
    startSit,
    champion: league.finished ? team(byRank(1)) : null,
    runnerUp: league.finished ? team(byRank(2)) : null,
    third: league.finished ? team(byRank(3)) : null,
    playoffTeams,
    games: games.map((g) => ({ ...g, a: { ...g.a, ...team(g.a.rosterId) }, b: { ...g.b, ...team(g.b.rosterId) } })),
    managerMatches: teams.map((t) => ({ teamId: t.teamId, team: t.name, nickname: t.manager.nickname, guid: t.manager.guid, ...owners.get(t.teamId) })),
  };
}
