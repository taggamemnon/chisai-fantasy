#!/usr/bin/env node
// Fetches league data from the Sleeper API and caches the raw responses in data/raw/.
//
// Sleeper asks that the API is not hammered, so this script is careful:
//   * Seasons that are finished (status "complete") are cached forever and never re-fetched.
//   * Only weeks that have started are fetched for the current season.
//   * The 5 MB player list is fetched at most once a day, then trimmed to the players we use.
//   * Calls are made one at a time with a short pause, and 429 responses are retried with backoff.
//
// Usage: npm run fetch                 (normal run)
//        npm run fetch -- --force      (ignore the cache for the current season and players)
//        npm run fetch -- --if-missing (only fetch when there is no cached data at all; used by
//                                       hosting builds so deploys never hit the API otherwise)

import fs from 'node:fs/promises';
import path from 'node:path';
import { API_BASE, API_COM_BASE, LEAGUE_ID, MAX_WEEK, RAW_DIR } from './lib/config.mjs';
import { SLOT_ELIGIBILITY } from './lib/stats.mjs';

const FORCE = process.argv.includes('--force');
const IF_MISSING = process.argv.includes('--if-missing');
// 20 hours, so a once-a-day scheduled run is never skipped by a few minutes.
const PLAYERS_MAX_AGE_MS = 20 * 60 * 60 * 1000;
// Fetch extra, since players already rostered in Chisai are filtered out on the page.
const TRENDING_LIMIT = 50;
const PAUSE_MS = 150;

let calls = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(urlPath, base = API_BASE) {
  const url = `${base}${urlPath}`;
  for (let attempt = 1; attempt <= 5; attempt++) {
    calls++;
    const res = await fetch(url, { headers: { 'User-Agent': 'chisai-fantasy-site' } });
    if (res.ok) {
      await sleep(PAUSE_MS);
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) {
      const wait = 2000 * attempt;
      console.warn(`  ${res.status} on ${urlPath}, retrying in ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    throw new Error(`Sleeper API ${res.status} for ${urlPath}`);
  }
  throw new Error(`Sleeper API kept failing for ${urlPath}`);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 1) + '\n');
}

/** Weeks to fetch for a league, based on its status and the NFL state. */
function weeksToFetch(league, state) {
  if (league.status === 'pre_draft' || league.status === 'drafting') return 0;
  if (league.status === 'complete' || String(league.season) !== String(state.season)) return MAX_WEEK;
  // In season: fetch through the current week (it may be partly scored).
  const week = Number(state.leg || state.week || 0);
  return Math.max(0, Math.min(MAX_WEEK, week));
}

async function fetchLeague(leagueId, state) {
  const dir = path.join(RAW_DIR, 'leagues', leagueId);
  const meta = await readJson(path.join(dir, 'meta.json'));
  const cachedLeague = await readJson(path.join(dir, 'league.json'));

  if (meta?.complete && cachedLeague) {
    console.log(`${cachedLeague.season} (${leagueId}): finished season, using cache`);
    return cachedLeague;
  }

  const league = await get(`/league/${leagueId}`);
  if (!league) throw new Error(`League ${leagueId} not found`);
  console.log(`${league.season} (${leagueId}): status ${league.status}, fetching`);

  await writeJson(path.join(dir, 'league.json'), league);
  await writeJson(path.join(dir, 'users.json'), (await get(`/league/${leagueId}/users`)) ?? []);
  await writeJson(path.join(dir, 'rosters.json'), (await get(`/league/${leagueId}/rosters`)) ?? []);
  await writeJson(path.join(dir, 'winners_bracket.json'), (await get(`/league/${leagueId}/winners_bracket`)) ?? []);
  await writeJson(path.join(dir, 'losers_bracket.json'), (await get(`/league/${leagueId}/losers_bracket`)) ?? []);

  const weeks = weeksToFetch(league, state);
  const isComplete = league.status === 'complete';
  // When a season has just finished, refresh every week once so final scores are cached.
  const refreshAll = FORCE || (isComplete && !meta?.complete);
  for (let week = 1; week <= weeks; week++) {
    const mFile = path.join(dir, 'matchups', `${week}.json`);
    const tFile = path.join(dir, 'transactions', `${week}.json`);
    // Earlier weeks of the current season rarely change, but stat corrections and late
    // waivers do happen, so re-fetch the last two weeks and anything missing.
    const recent = !isComplete && week >= weeks - 1;
    if (refreshAll || recent || !(await readJson(mFile))) {
      const matchups = (await get(`/league/${leagueId}/matchups/${week}`)) ?? [];
      await writeJson(mFile, matchups);
    }
    if (refreshAll || recent || !(await readJson(tFile))) {
      const tx = (await get(`/league/${leagueId}/transactions/${week}`)) ?? [];
      await writeJson(tFile, tx);
    }
  }

  await writeJson(path.join(dir, 'meta.json'), {
    league_id: leagueId,
    season: league.season,
    status: league.status,
    complete: isComplete,
    weeks_fetched: weeks,
    fetched_at: new Date().toISOString(),
  });
  return league;
}

/** Collect every player id that shows up in the cached data, so the player file stays small. */
async function collectPlayerIds(leagueIds) {
  const ids = new Set();
  for (const id of leagueIds) {
    const dir = path.join(RAW_DIR, 'leagues', id);
    for (const sub of ['matchups', 'transactions']) {
      let files = [];
      try {
        files = await fs.readdir(path.join(dir, sub));
      } catch {
        continue;
      }
      for (const f of files) {
        const rows = (await readJson(path.join(dir, sub, f))) ?? [];
        for (const row of rows) {
          for (const p of row.players ?? []) ids.add(String(p));
          for (const p of Object.keys(row.adds ?? {})) ids.add(p);
          for (const p of Object.keys(row.drops ?? {})) ids.add(p);
        }
      }
    }
    const rosters = (await readJson(path.join(dir, 'rosters.json'))) ?? [];
    for (const r of rosters) for (const p of r.players ?? []) ids.add(String(p));
  }
  return ids;
}

const slimPlayer = (id, p) => ({
  name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
  pos: p.position ?? null,
  fpos: p.fantasy_positions ?? (p.position ? [p.position] : []),
  team: p.team ?? null,
});

/**
 * Downloads the full player list (about 5 MB) at most once a day and saves two small files:
 *   players.json      every player that appears in the league's history (names for old games)
 *   player_pool.json  active NFL players at positions this league starts, used for the
 *                     waiver wire page (injury status, rank, age)
 */
async function updatePlayers(leagueIds, rosterPositions) {
  const file = path.join(RAW_DIR, 'players.json');
  const metaFile = path.join(RAW_DIR, 'players.meta.json');
  const meta = await readJson(metaFile);
  const age = meta ? Date.now() - Date.parse(meta.fetched_at) : Infinity;

  if (!FORCE && age < PLAYERS_MAX_AGE_MS) {
    console.log(`players: fetched ${Math.round(age / 3600000)}h ago, skipping`);
    return;
  }

  console.log('players: fetching full NFL player list (once a day at most)');
  const all = (await get('/players/nfl')) ?? {};
  const ids = await collectPlayerIds(leagueIds);
  const slim = {};
  for (const id of ids) if (all[id]) slim[id] = slimPlayer(id, all[id]);

  // Keep every active player at a position Chisai starts (a few thousand), plus anyone currently
  // trending, so trending players always have names even on days the list isn't re-downloaded.
  const positions = new Set(rosterPositions.flatMap((s) => SLOT_ELIGIBILITY[s] ?? [s]));
  const trending = (await readJson(path.join(RAW_DIR, 'trending.json'))) ?? {};
  const trendingIds = new Set((trending.add ?? []).map((t) => String(t.player_id)));
  const pool = Object.entries(all)
    .filter(([id, p]) => trendingIds.has(id) || (p.active && p.team && (p.fantasy_positions ?? [p.position]).some((x) => positions.has(x))))
    .map(([id, p]) => ({
      id,
      ...slimPlayer(id, p),
      injury: p.injury_status ?? null,
      status: p.status ?? null,
      rank: p.search_rank ?? null,
      age: p.age ?? null,
      exp: p.years_exp ?? null,
    }))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));

  await writeJson(file, slim);
  await writeJson(path.join(RAW_DIR, 'player_pool.json'), pool);
  await writeJson(metaFile, { fetched_at: new Date().toISOString(), count: Object.keys(slim).length, pool: pool.length });
}

/** Most added players across all of Sleeper in the last 24 hours (1 small call). */
async function updateTrending() {
  const out = { fetched_at: new Date().toISOString(), lookback_hours: 24 };
  out.add = (await get(`/players/nfl/trending/add?lookback_hours=24&limit=${TRENDING_LIMIT}`)) ?? [];
  await writeJson(path.join(RAW_DIR, 'trending.json'), out);
}

/**
 * % rostered and % started across all Sleeper leagues, as shown in the Sleeper mobile app.
 * This endpoint is NOT in Sleeper's public docs, so it may change or vanish. It is called at
 * most once a day, and any failure is logged and ignored: the site then hides those columns.
 */
async function updateResearch(state) {
  const file = path.join(RAW_DIR, 'research.json');
  const cached = await readJson(file);
  const age = cached?.fetched_at ? Date.now() - Date.parse(cached.fetched_at) : Infinity;
  if (!FORCE && age < PLAYERS_MAX_AGE_MS) {
    console.log(`research: fetched ${Math.round(age / 3600000)}h ago, skipping`);
    return;
  }
  const type = ['regular', 'post'].includes(state.season_type) ? state.season_type : null;
  const week = Number(state.display_week || state.week || 0);
  if (!type || !week) {
    console.log('research: no NFL week in progress, skipping');
    return;
  }
  try {
    const raw = await get(`/players/nfl/research/${type}/${state.season}/${week}`, API_COM_BASE);
    // Seen as { [player_id]: { owned, started } }; also accept an array of { player_id, owned, started }.
    const entries = Array.isArray(raw)
      ? raw.map((r) => [String(r.player_id ?? r.playerId), r])
      : Object.entries(raw ?? {});
    // Keep only players the site can show, so the committed file stays small.
    const keep = new Set([
      ...((await readJson(path.join(RAW_DIR, 'player_pool.json'))) ?? []).map((p) => p.id),
      ...Object.keys((await readJson(path.join(RAW_DIR, 'players.json'))) ?? {}),
    ]);
    const players = {};
    for (const [id, r] of entries) {
      if (keep.size && !keep.has(id)) continue;
      const owned = Number(r?.owned);
      const started = Number(r?.started);
      if (Number.isFinite(owned)) players[id] = [Math.round(owned * 10) / 10, Number.isFinite(started) ? Math.round(started * 10) / 10 : null];
    }
    if (!Object.keys(players).length) throw new Error('empty or unrecognised response');
    await writeJson(file, { fetched_at: new Date().toISOString(), season: state.season, week, players });
    console.log(`research: saved % rostered for ${Object.keys(players).length} players`);
  } catch (err) {
    console.warn(`research: skipped (${err.message}). The site will hide % rostered.`);
  }
}

async function main() {
  if (IF_MISSING && (await readJson(path.join(RAW_DIR, 'history.json')))) {
    console.log('Cached Sleeper data found in data/raw, skipping fetch.');
    return;
  }
  const state = await get('/state/nfl');
  await writeJson(path.join(RAW_DIR, 'state.json'), state);

  const chain = [];
  let rosterPositions = [];
  const seen = new Set();
  let id = LEAGUE_ID;
  while (id && id !== '0' && !seen.has(id)) {
    seen.add(id);
    const league = await fetchLeague(id, state);
    if (!chain.length) rosterPositions = league.roster_positions ?? [];
    chain.push({ league_id: id, season: league.season, name: league.name });
    id = league.previous_league_id;
  }
  await writeJson(path.join(RAW_DIR, 'history.json'), {
    current_league_id: LEAGUE_ID,
    seasons: chain,
    fetched_at: new Date().toISOString(),
  });

  await updateTrending();
  await updatePlayers(chain.map((c) => c.league_id), rosterPositions);
  await updateResearch(state);
  console.log(`Done. ${chain.length} season(s), ${calls} API call(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
