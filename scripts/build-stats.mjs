#!/usr/bin/env node
// Reads the cached Sleeper data in data/raw/ and writes src/data/site.json,
// which is everything the Astro pages need. No API calls happen here.

import fs from 'node:fs/promises';
import path from 'node:path';
import { RAW_DIR, SITE_JSON, YAHOO_DIR, YAHOO_MANAGERS } from './lib/config.mjs';
import { yahooSeason } from './lib/yahoo.mjs';
import {
  bracketResults,
  completedWeeks,
  games,
  standings,
  startSitAccuracy,
  teamDirectory,
  transactionLeaders,
  transactionLog,
  waiverWire,
} from './lib/stats.mjs';

const TOP = 5;

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function readWeeks(dir) {
  const out = {};
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return out;
  }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    out[Number(path.basename(f, '.json'))] = await readJson(path.join(dir, f), []);
  }
  return out;
}

async function loadSeason(leagueId, state, players) {
  const dir = path.join(RAW_DIR, 'leagues', leagueId);
  const league = await readJson(path.join(dir, 'league.json'));
  if (!league) return null;
  const users = await readJson(path.join(dir, 'users.json'), []);
  const rosters = await readJson(path.join(dir, 'rosters.json'), []);
  const winners = await readJson(path.join(dir, 'winners_bracket.json'), []);
  const matchups = await readWeeks(path.join(dir, 'matchups'));
  const txByWeek = await readWeeks(path.join(dir, 'transactions'));
  const transactions = Object.values(txByWeek).flat();

  const dir_ = teamDirectory(rosters, users);
  const playoffWeekStart = Number(league.settings?.playoff_week_start) || null;
  const weeks = completedWeeks(league, state, matchups);
  const weekSet = new Set(weeks);
  const scoredMatchups = Object.fromEntries(Object.entries(matchups).filter(([w]) => weekSet.has(Number(w))));
  const seasonGames = games(scoredMatchups, playoffWeekStart);
  const results = bracketResults(winners);
  // Only name a champion once the season is over.
  const bracket = league.status === 'complete' ? results : { ...results, champion: null, runnerUp: null, third: null };

  const team = (rid) => (rid == null ? null : dir_.get(rid) ?? null);

  return {
    leagueId,
    season: String(league.season),
    name: league.name,
    avatar: league.avatar ?? null,
    status: league.status,
    playoffWeekStart,
    playoffSpots: Number(league.settings?.playoff_teams) || null,
    weeksPlayed: weeks.length,
    lastWeek: weeks.at(-1) ?? 0,
    standings: standings(rosters, dir_),
    transactions: transactionLeaders(transactions, dir_),
    txLog: transactionLog(transactions, dir_, players),
    startSit: startSitAccuracy(scoredMatchups, weeks, league.roster_positions ?? [], players, dir_),
    champion: team(bracket.champion),
    runnerUp: team(bracket.runnerUp),
    third: team(bracket.third),
    playoffTeams: bracket.playoffTeams.map((rid) => team(rid)?.ownerId).filter(Boolean),
    games: seasonGames.map((g) => ({ ...g, a: { ...g.a, ...team(g.a.rosterId) }, b: { ...g.b, ...team(g.b.rosterId) } })),
  };
}

/**
 * Seasons imported from Yahoo (data/yahoo/<season>/). A season that fails to load is skipped with
 * a warning so the site still builds.
 */
async function loadYahooSeasons(sleeperSeasons) {
  let dirs = [];
  try {
    dirs = (await fs.readdir(YAHOO_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const sleeperYears = new Set(sleeperSeasons.map((s) => s.season));
  const sleeperPeople = sleeperSeasons.flatMap((s) => s.standings);
  const manualMap = (await readJson(YAHOO_MANAGERS, {}))?.map ?? {};
  const out = [];
  for (const name of dirs.sort()) {
    const dir = path.join(YAHOO_DIR, name);
    try {
      const league = await readJson(path.join(dir, 'league.json'));
      if (!league) continue;
      const rosters = {};
      for (const f of await fs.readdir(path.join(dir, 'rosters')).catch(() => [])) {
        if (/^\d+\.json$/.test(f)) rosters[path.basename(f, '.json')] = await readJson(path.join(dir, 'rosters', f), {});
      }
      const s = yahooSeason(
        {
          league,
          settings: await readJson(path.join(dir, 'settings.json')),
          standings: await readJson(path.join(dir, 'standings.json')),
          transactions: await readJson(path.join(dir, 'transactions.json')),
          scoreboards: await readWeeks(path.join(dir, 'scoreboard')),
          rosters,
        },
        { sleeperPeople, manualMap },
      );
      if (sleeperYears.has(s.season)) continue;
      const unmatched = s.managerMatches.filter((m) => m.how === 'none');
      console.log(`Yahoo ${s.season}: ${s.standings.length} teams, ${s.games.length} games. Managers matched to Sleeper: ${s.managerMatches.length - unmatched.length}/${s.managerMatches.length}.`);
      for (const m of unmatched) console.log(`  Not matched: ${m.team} (${m.nickname ?? 'name hidden'}), guid ${m.guid}. Add it to data/yahoo/managers.json.`);
      delete s.managerMatches;
      out.push(s);
    } catch (err) {
      console.warn(`Skipping Yahoo data in ${name}: ${err.message}`);
    }
  }
  return out;
}

function gameRecords(seasons) {
  const all = seasons.flatMap((s) => s.games.map((g) => ({ ...g, season: s.season })));
  const sides = all.flatMap((g) => [
    { season: g.season, week: g.week, playoffs: g.playoffs, team: g.a.team, manager: g.a.manager, ownerId: g.a.ownerId, points: g.a.points, opponent: g.b.team, oppPoints: g.b.points },
    { season: g.season, week: g.week, playoffs: g.playoffs, team: g.b.team, manager: g.b.manager, ownerId: g.b.ownerId, points: g.b.points, opponent: g.a.team, oppPoints: g.a.points },
  ]);
  const byDesc = (f) => (x, y) => f(y) - f(x);
  const byAsc = (f) => (x, y) => f(x) - f(y);
  const result = (g) => {
    const [w, l] = g.a.points >= g.b.points ? [g.a, g.b] : [g.b, g.a];
    return { season: g.season, week: g.week, playoffs: g.playoffs, winner: w.team, winnerManager: w.manager, winnerPoints: w.points, loser: l.team, loserManager: l.manager, loserPoints: l.points, margin: Math.round((w.points - l.points) * 100) / 100, combined: Math.round((w.points + l.points) * 100) / 100 };
  };
  const results = all.map(result);
  return {
    highestScore: [...sides].sort(byDesc((s) => s.points)).slice(0, TOP),
    // Lowest scores only count regular-season games, since consolation games are often tanked.
    lowestScore: sides.filter((s) => !s.playoffs).sort(byAsc((s) => s.points)).slice(0, TOP),
    biggestBlowout: [...results].sort(byDesc((r) => r.margin)).slice(0, TOP),
    closestGame: results.filter((r) => r.margin > 0).sort(byAsc((r) => r.margin)).slice(0, TOP),
    highestCombined: [...results].sort(byDesc((r) => r.combined)).slice(0, TOP),
  };
}

function seasonRecords(seasons) {
  const rows = seasons.flatMap((s) =>
    s.standings.map((r) => {
      const tx = s.transactions.find((t) => t.rosterId === r.rosterId);
      const ss = s.startSit.find((t) => t.rosterId === r.rosterId);
      return { season: s.season, complete: s.status === 'complete', team: r.team, manager: r.manager, wins: r.wins, losses: r.losses, ties: r.ties, pf: r.pf, games: r.wins + r.losses + r.ties, transactions: tx?.total ?? 0, txBreakdown: tx ? { waivers: tx.waivers, freeAgents: tx.freeAgents, trades: tx.trades } : null, accuracy: ss?.accuracy ?? null };
    }),
  );
  const done = rows.filter((r) => r.complete && r.games > 0);
  return {
    mostPoints: [...done].sort((a, b) => b.pf - a.pf).slice(0, TOP),
    fewestPoints: [...done].sort((a, b) => a.pf - b.pf).slice(0, TOP),
    bestRecord: [...done].sort((a, b) => b.wins / b.games - a.wins / a.games || b.pf - a.pf).slice(0, TOP),
    mostTransactions: rows.filter((r) => r.transactions > 0).sort((a, b) => b.transactions - a.transactions || a.season.localeCompare(b.season)).slice(0, TOP),
    bestStartSit: done.filter((r) => r.accuracy != null).sort((a, b) => b.accuracy - a.accuracy).slice(0, TOP),
  };
}

function allTime(seasons, latestNames) {
  const by = new Map();
  for (const s of seasons) {
    for (const r of s.standings) {
      if (!by.has(r.ownerId)) {
        by.set(r.ownerId, { ownerId: r.ownerId, manager: r.manager, team: r.team, avatar: r.avatar, seasons: 0, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0, titles: 0, runnerUps: 0, playoffApps: 0, transactions: 0, titleYears: [] });
      }
      const a = by.get(r.ownerId);
      a.seasons++;
      a.wins += r.wins;
      a.losses += r.losses;
      a.ties += r.ties;
      a.pf += r.pf;
      a.pa += r.pa;
      a.transactions += s.transactions.find((t) => t.rosterId === r.rosterId)?.total ?? 0;
      if (s.playoffTeams.includes(r.ownerId)) a.playoffApps++;
      if (s.champion?.ownerId === r.ownerId) {
        a.titles++;
        a.titleYears.push(s.season);
      }
      if (s.runnerUp?.ownerId === r.ownerId) a.runnerUps++;
    }
  }
  return [...by.values()]
    .map((a) => {
      const games = a.wins + a.losses + a.ties;
      const latest = latestNames.get(a.ownerId);
      return {
        ...a,
        manager: latest?.manager ?? a.manager,
        team: latest?.team ?? a.team,
        avatar: latest?.avatar ?? a.avatar,
        pf: Math.round(a.pf * 100) / 100,
        pa: Math.round(a.pa * 100) / 100,
        winPct: games ? Math.round(((a.wins + a.ties / 2) / games) * 1000) / 10 : 0,
      };
    })
    .sort((x, y) => y.titles - x.titles || y.winPct - x.winPct || y.pf - x.pf);
}

function recordBook(seasons, latestNames) {
  return { allTime: allTime(seasons, latestNames), games: gameRecords(seasons), seasons: seasonRecords(seasons) };
}

async function main() {
  const history = await readJson(path.join(RAW_DIR, 'history.json'));
  if (!history) {
    console.warn('No cached Sleeper data found in data/raw. Run `npm run fetch` first. Writing an empty site.json.');
    await fs.mkdir(path.dirname(SITE_JSON), { recursive: true });
    await fs.writeFile(SITE_JSON, JSON.stringify({ empty: true, generatedAt: new Date().toISOString() }, null, 1));
    return;
  }
  const state = await readJson(path.join(RAW_DIR, 'state.json'), {});
  const players = await readJson(path.join(RAW_DIR, 'players.json'), {});

  const seasons = [];
  for (const { league_id } of history.seasons) {
    const s = await loadSeason(league_id, state, players);
    if (s) seasons.push(s);
  }
  seasons.push(...(await loadYahooSeasons(seasons)));
  // Newest season first. Show the newest one that has games as the "featured" season.
  seasons.sort((a, b) => Number(b.season) - Number(a.season));
  const featured = seasons.find((s) => s.weeksPlayed > 0) ?? seasons[0];
  // The Transactions page always shows the current league year, even before week 1.
  const current = seasons[0];

  // Waiver wire uses the current league's rosters and IR settings.
  const currentId = history.seasons[0]?.league_id;
  const currentDir = path.join(RAW_DIR, 'leagues', currentId ?? '');
  const currentLeague = await readJson(path.join(currentDir, 'league.json'), {});
  const currentRosters = await readJson(path.join(currentDir, 'rosters.json'), []);
  const playersMeta = await readJson(path.join(RAW_DIR, 'players.meta.json'), {});
  const waivers = {
    ...waiverWire({
      pool: await readJson(path.join(RAW_DIR, 'player_pool.json'), []),
      trending: await readJson(path.join(RAW_DIR, 'trending.json'), {}),
      research: await readJson(path.join(RAW_DIR, 'research.json'), null),
      rosters: currentRosters,
      dir: teamDirectory(currentRosters, await readJson(path.join(currentDir, 'users.json'), [])),
      settings: currentLeague.settings ?? {},
      rosterPositions: currentLeague.roster_positions ?? [],
      players,
    }),
    playersAt: playersMeta.fetched_at ?? null,
  };

  const latestNames = new Map();
  for (const s of [...seasons].reverse()) for (const r of s.standings) latestNames.set(r.ownerId, r);

  const site = {
    generatedAt: new Date().toISOString(),
    fetchedAt: history.fetched_at,
    nflWeek: state.display_week ?? state.week ?? null,
    league: { name: seasons[0]?.name ?? 'Chisai', avatar: seasons[0]?.avatar ?? null, currentSeason: seasons[0]?.season, status: seasons[0]?.status },
    featured: featured && { ...featured, games: undefined, txLog: undefined },
    currentTransactions: current && {
      season: current.season,
      status: current.status,
      lastWeek: current.lastWeek,
      leaders: current.transactions,
      log: current.txLog,
    },
    seasons: seasons.map((s) => ({
      season: s.season,
      leagueId: s.leagueId,
      source: s.source ?? 'sleeper',
      status: s.status,
      weeksPlayed: s.weeksPlayed,
      champion: s.champion,
      runnerUp: s.runnerUp,
      third: s.third,
      regularSeasonWinner: s.standings[0] ?? null,
      topScorer: [...s.standings].sort((a, b) => b.pf - a.pf)[0] ?? null,
    })),
    waivers,
    seasonDetails: seasons.map((s) => ({ ...s, games: undefined, txLog: undefined })),
    recordBook: recordBook(seasons, latestNames),
    // The same record book without the Yahoo season, for the "Sleeper seasons only" switch.
    recordBookSleeper: seasons.some((s) => s.source === 'yahoo') ? recordBook(seasons.filter((s) => s.source !== 'yahoo'), latestNames) : null,
  };

  await fs.mkdir(path.dirname(SITE_JSON), { recursive: true });
  await fs.writeFile(SITE_JSON, JSON.stringify(site, null, 1));
  console.log(`Wrote ${path.relative(process.cwd(), SITE_JSON)}: ${seasons.length} season(s), featured ${featured?.season}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
