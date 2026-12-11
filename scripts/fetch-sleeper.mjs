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
import { API_BASE, LEAGUE_ID, MAX_WEEK, RAW_DIR } from './lib/config.mjs';

const FORCE = process.argv.includes('--force');
const IF_MISSING = process.argv.includes('--if-missing');
const PLAYERS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PAUSE_MS = 150;

let calls = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(urlPath) {
  const url = `${API_BASE}${urlPath}`;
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

async function updatePlayers(leagueIds) {
  const file = path.join(RAW_DIR, 'players.json');
  const metaFile = path.join(RAW_DIR, 'players.meta.json');
  const meta = await readJson(metaFile);
  const age = meta ? Date.now() - Date.parse(meta.fetched_at) : Infinity;
  const ids = await collectPlayerIds(leagueIds);
  const existing = (await readJson(file)) ?? {};
  const missing = [...ids].filter((id) => !existing[id]);

  if (!FORCE && age < PLAYERS_MAX_AGE_MS) {
    console.log(`players: fetched ${Math.round(age / 3600000)}h ago, skipping (${missing.length} unknown ids)`);
    return;
  }
  if (!FORCE && missing.length === 0 && age < 7 * PLAYERS_MAX_AGE_MS) {
    console.log('players: all players known, skipping');
    return;
  }

  console.log('players: fetching full NFL player list (once a day at most)');
  const all = await get('/players/nfl');
  const slim = {};
  for (const id of ids) {
    const p = all?.[id];
    if (!p) continue;
    slim[id] = {
      name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
      pos: p.position ?? null,
      fpos: p.fantasy_positions ?? (p.position ? [p.position] : []),
      team: p.team ?? null,
    };
  }
  await writeJson(file, slim);
  await writeJson(metaFile, { fetched_at: new Date().toISOString(), count: Object.keys(slim).length });
}

async function main() {
  if (IF_MISSING && (await readJson(path.join(RAW_DIR, 'history.json')))) {
    console.log('Cached Sleeper data found in data/raw, skipping fetch.');
    return;
  }
  const state = await get('/state/nfl');
  await writeJson(path.join(RAW_DIR, 'state.json'), state);

  const chain = [];
  const seen = new Set();
  let id = LEAGUE_ID;
  while (id && id !== '0' && !seen.has(id)) {
    seen.add(id);
    const league = await fetchLeague(id, state);
    chain.push({ league_id: id, season: league.season, name: league.name });
    id = league.previous_league_id;
  }
  await writeJson(path.join(RAW_DIR, 'history.json'), {
    current_league_id: LEAGUE_ID,
    seasons: chain,
    fetched_at: new Date().toISOString(),
  });

  await updatePlayers(chain.map((c) => c.league_id));
  console.log(`Done. ${chain.length} season(s), ${calls} API call(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
