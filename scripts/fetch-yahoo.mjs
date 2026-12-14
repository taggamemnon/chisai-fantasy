#!/usr/bin/env node
// One-time import of the last Yahoo season (before Chisai moved to Sleeper) into data/yahoo/.
// The saved files are committed, so the site never needs to call Yahoo for this season again.
//
// Needs YAHOO_CLIENT_ID, YAHOO_CLIENT_SECRET and either YAHOO_REFRESH_TOKEN or YAHOO_AUTH_CODE
// (see scripts/lib/yahoo-client.mjs). Normally run by the "Import Yahoo season" GitHub Action.
//
// Usage: npm run fetch:yahoo                       (league 522741, 2025 season)
//        npm run fetch:yahoo -- --season 2025 --league 522741
//        npm run fetch:yahoo -- --force            (download again even if already saved)
//        npm run fetch:yahoo -- --no-rosters       (skip weekly lineups; no start/sit for the season)
//
// Calls: about 4 + one per week + one per team per week (about 220 for 12 teams and 17 weeks).
// Anything already saved is skipped, so a run that stops part way can simply be run again.

import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './lib/config.mjs';
import { YahooClient, list, merge } from './lib/yahoo-client.mjs';
import { parseLeague, parseRoster, parseStandings } from './lib/yahoo.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const FORCE = process.argv.includes('--force');
const ROSTERS = !process.argv.includes('--no-rosters');
const LEAGUE = arg('league', process.env.YAHOO_LEAGUE_ID || '522741');
const SEASON = arg('season', process.env.YAHOO_SEASON || '2025');
const OUT = path.join(DATA_DIR, 'yahoo', String(SEASON));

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

/**
 * Every transaction in the league, a page at a time in case Yahoo caps the list.
 * The pages are joined into one response so it parses like a single call.
 */
async function allTransactions(yahoo, key) {
  const PAGE = 50;
  let first = null;
  const items = [];
  const seen = new Set();
  for (let start = 0; start < 5000; start += PAGE) {
    const json = await yahoo.get(`/league/${key}/transactions;start=${start};count=${PAGE}`);
    if (!json) break;
    first ??= json;
    const page = list(merge(json.fantasy_content?.league).transactions);
    const fresh = page.filter((t) => {
      const k = merge(t.transaction).transaction_key;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    items.push(...fresh);
    if (page.length < PAGE || !fresh.length) break;
  }
  if (!first) return null;
  const transactions = Object.assign({ count: items.length }, ...items.map((t, i) => ({ [i]: t })));
  const league = first.fantasy_content.league;
  return { fantasy_content: { ...first.fantasy_content, league: [league[0], { transactions }] } };
}

async function main() {
  const meta = await readJson(path.join(OUT, 'meta.json'));
  if (meta?.complete && !FORCE) {
    console.log(`Yahoo ${SEASON} is already saved in ${path.relative(process.cwd(), OUT)}. Use --force to download it again.`);
    return;
  }

  const yahoo = await YahooClient.fromEnv();
  const gameKey = await yahoo.nflGameKey(SEASON);
  const key = `${gameKey}.l.${LEAGUE}`;
  console.log(`Importing Yahoo league ${key} (${SEASON})`);

  // Small resources are always fetched fresh.
  const league = await yahoo.get(`/league/${key}`);
  if (!league) throw new Error(`League ${key} not found. Is the signed-in Yahoo account a member of it?`);
  await writeJson(path.join(OUT, 'league.json'), league);
  await writeJson(path.join(OUT, 'settings.json'), await yahoo.get(`/league/${key}/settings`));
  const standingsJson = await yahoo.get(`/league/${key}/standings`);
  await writeJson(path.join(OUT, 'standings.json'), standingsJson);
  await writeJson(path.join(OUT, 'transactions.json'), await allTransactions(yahoo, key));

  const info = parseLeague(league);
  const teams = parseStandings(standingsJson);
  console.log(`  ${info.name}: ${teams.length} teams, weeks ${info.startWeek}-${info.endWeek}, ${info.finished ? 'finished' : 'not finished'}`);

  for (let w = info.startWeek; w <= info.endWeek; w++) {
    const file = path.join(OUT, 'scoreboard', `${w}.json`);
    if (!FORCE && (await readJson(file))) continue;
    await writeJson(file, await yahoo.get(`/league/${key}/scoreboard;week=${w}`));
  }

  if (ROSTERS) {
    for (const t of teams) {
      const file = path.join(OUT, 'rosters', `${t.teamId}.json`);
      const saved = (!FORCE && (await readJson(file))) || {};
      for (let w = info.startWeek; w <= info.endWeek; w++) {
        if (saved[w]) continue;
        const json = await yahoo.get(`/team/${t.teamKey}/roster;week=${w}/players/stats;type=week;week=${w}`);
        // Keep one untouched response for reference; the rest are trimmed to what the site uses.
        if (t === teams[0] && w === info.startWeek) await writeJson(path.join(OUT, 'rosters', '_sample-raw.json'), json);
        saved[w] = parseRoster(json);
        await writeJson(file, saved);
      }
    }
  }

  await writeJson(path.join(OUT, 'meta.json'), {
    league_key: key,
    league_id: LEAGUE,
    season: String(SEASON),
    complete: info.finished,
    rosters: ROSTERS,
    fetched_at: new Date().toISOString(),
  });
  console.log(`Done: ${yahoo.calls} Yahoo calls. Saved to ${path.relative(process.cwd(), OUT)}.`);
  console.log('Teams (match these to Sleeper users in data/yahoo/managers.json if the site shows them separately):');
  for (const t of teams) console.log(`  ${t.teamId}. ${t.name} | ${t.manager.nickname ?? '(name hidden)'} | guid ${t.manager.guid}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
