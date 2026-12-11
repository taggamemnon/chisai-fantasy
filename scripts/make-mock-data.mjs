#!/usr/bin/env node
// Writes fake Sleeper-shaped data to .mock-data/raw so the site can be built and styled
// without calling the API. Build with it using:  npm run mock && DATA_DIR=.mock-data npm run build

import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve(process.env.DATA_DIR || '.mock-data', 'raw');
let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const ROSTER_POSITIONS = ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'SUPER_FLEX', 'DEF', 'BN', 'BN', 'BN', 'BN', 'BN', 'BN'];
const MANAGERS = ['tagg', 'kenji', 'mari', 'dev', 'sam', 'jordan', 'alexk', 'riley', 'casey', 'morgan'];
const TEAMS = ['Chisai Crushers', 'Big Ben Energy', 'Waiver Wire Wizards', 'Taco Tuesday', 'Gridiron Gang', 'Hail Marys', 'The Replacements', 'Fourth & Long', 'Bench Warmers', 'Red Zone Rebels'];
const NFL = ['KC', 'BUF', 'SF', 'DAL', 'PHI', 'DET', 'MIA', 'BAL', 'CIN', 'GB', 'LAR', 'SEA'];
const POS_COUNTS = { QB: 2, RB: 5, WR: 5, TE: 2, K: 1, DEF: 1 };
const POS_MEAN = { QB: 18, RB: 11, WR: 11, TE: 8, K: 8, DEF: 7 };

async function write(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 1));
}

const players = {};
let nextId = 1000;
function makeRoster() {
  const ids = [];
  for (const [pos, n] of Object.entries(POS_COUNTS)) {
    for (let i = 0; i < n; i++) {
      const id = pos === 'DEF' ? pick(NFL) + (ids.length ? '' : '') : String(nextId++);
      players[id] = { name: pos === 'DEF' ? `${id} Defense` : `Player ${id}`, pos, fpos: [pos], team: pick(NFL) };
      ids.push(id);
    }
  }
  return ids;
}

const seasons = [
  { id: '900000000000000001', season: '2024', status: 'complete', prev: null },
  { id: '900000000000000002', season: '2025', status: 'complete', prev: '900000000000000001' },
  { id: '900000000000000003', season: '2026', status: 'in_season', prev: '900000000000000002' },
];
const PLAYOFF_START = 15;
const CURRENT_WEEK = 14;

for (const s of seasons) {
  const dir = path.join(OUT, 'leagues', s.id);
  const weeks = s.status === 'complete' ? 17 : CURRENT_WEEK;
  // Shuffle which user owns which roster each season, like real leagues do.
  const owners = [...MANAGERS].sort(() => rand() - 0.5);
  const users = MANAGERS.map((m, i) => ({ user_id: `u${i}`, display_name: m, avatar: null, metadata: { team_name: TEAMS[i] } }));
  const rosterPlayers = owners.map(() => makeRoster());
  const totals = owners.map(() => ({ wins: 0, losses: 0, pf: 0, pa: 0 }));
  const allTx = {};

  for (let w = 1; w <= weeks; w++) {
    const order = owners.map((_, i) => i).sort(() => rand() - 0.5);
    const rows = [];
    order.forEach((ri, idx) => {
      const pp = {};
      for (const id of rosterPlayers[ri]) pp[id] = Math.round(Math.max(0, POS_MEAN[players[id].pos] + (rand() - 0.4) * 16) * 100) / 100;
      // The manager starts a decent but not perfect lineup.
      const starters = [];
      let points = 0;
      const byPos = (p) => rosterPlayers[ri].filter((id) => players[id].pos === p);
      const take = (id) => { starters.push(id); points += pp[id]; };
      take(byPos('QB')[rand() < 0.8 ? 0 : 1]);
      byPos('RB').slice(0, 3).forEach(take);
      byPos('WR').slice(0, 3).forEach(take);
      take(byPos('TE')[0]);
      take(byPos('K')[0]);
      take(byPos('DEF')[0]);
      const isPlayoff = w >= PLAYOFF_START;
      rows.push({
        roster_id: ri + 1,
        matchup_id: isPlayoff && idx >= 4 ? null : Math.floor(idx / 2) + 1,
        points: Math.round(points * 100) / 100,
        starters,
        players: rosterPlayers[ri],
        players_points: pp,
      });
    });
    if (w < PLAYOFF_START) {
      for (let i = 0; i < rows.length; i += 2) {
        const [a, b] = [rows[i], rows[i + 1]];
        const ta = totals[a.roster_id - 1];
        const tb = totals[b.roster_id - 1];
        ta.pf += a.points; ta.pa += b.points; tb.pf += b.points; tb.pa += a.points;
        if (a.points >= b.points) { ta.wins++; tb.losses++; } else { tb.wins++; ta.losses++; }
      }
    }
    await write(path.join(dir, 'matchups', `${w}.json`), rows);

    const tx = [];
    const n = Math.floor(rand() * 8);
    for (let k = 0; k < n; k++) {
      const rid = 1 + Math.floor(rand() * owners.length);
      const type = rand() < 0.1 ? 'trade' : rand() < 0.5 ? 'waiver' : 'free_agent';
      const add = String(nextId++);
      players[add] = { name: `Player ${add}`, pos: 'WR', fpos: ['WR'], team: pick(NFL) };
      const other = (rid % owners.length) + 1;
      const back = String(nextId++);
      players[back] = { name: `Player ${back}`, pos: 'RB', fpos: ['RB'], team: pick(NFL) };
      tx.push({
        type,
        status: rand() < 0.9 ? 'complete' : 'failed',
        roster_ids: type === 'trade' ? [rid, other] : [rid],
        adds: type === 'trade' ? { [add]: rid, [back]: other } : { [add]: rid },
        drops: type === 'trade' ? { [add]: other, [back]: rid } : rand() < 0.8 ? { [back]: rid } : null,
        status_updated: Date.UTC(Number(s.season), 8, 1 + w * 7, 10 + k),
        settings: type === 'waiver' ? { waiver_bid: Math.floor(rand() * 20) } : null,
        leg: w,
        created: Date.now(),
      });
    }
    allTx[w] = tx;
    await write(path.join(dir, 'transactions', `${w}.json`), tx);
  }

  const rosters = owners.map((_, i) => {
    const t = totals[i];
    return {
      roster_id: i + 1,
      owner_id: users[MANAGERS.indexOf(owners[i])].user_id,
      players: rosterPlayers[i],
      settings: { wins: t.wins, losses: t.losses, ties: 0, fpts: Math.floor(t.pf), fpts_decimal: Math.round((t.pf % 1) * 100), fpts_against: Math.floor(t.pa), fpts_against_decimal: Math.round((t.pa % 1) * 100) },
      metadata: { streak: '2W' },
    };
  });
  const seeds = rosters.map((r) => r.roster_id).sort((a, b) => totals[b - 1].wins - totals[a - 1].wins).slice(0, 6);
  const winners = s.status === 'complete'
    ? [
        { r: 1, m: 1, t1: seeds[2], t2: seeds[5], w: seeds[2], l: seeds[5] },
        { r: 1, m: 2, t1: seeds[3], t2: seeds[4], w: seeds[4], l: seeds[3] },
        { r: 2, m: 3, t1: seeds[0], t2: seeds[4], w: seeds[0], l: seeds[4] },
        { r: 2, m: 4, t1: seeds[1], t2: seeds[2], w: seeds[2], l: seeds[1] },
        { r: 3, m: 5, t1: seeds[0], t2: seeds[2], w: s.season === '2024' ? seeds[0] : seeds[2], l: s.season === '2024' ? seeds[2] : seeds[0], p: 1 },
        { r: 3, m: 6, t1: seeds[4], t2: seeds[1], w: seeds[1], l: seeds[4], p: 3 },
      ]
    : [];

  await write(path.join(dir, 'league.json'), {
    league_id: s.id, name: 'Chisai Fantasy League (mock)', season: s.season, status: s.status, previous_league_id: s.prev,
    roster_positions: ROSTER_POSITIONS, total_rosters: 10, avatar: null,
    settings: { reserve_slots: 2, reserve_allow_out: 1, playoff_week_start: PLAYOFF_START, last_scored_leg: s.status === 'complete' ? 17 : CURRENT_WEEK - 1 },
  });
  await write(path.join(dir, 'users.json'), users);
  await write(path.join(dir, 'rosters.json'), rosters);
  await write(path.join(dir, 'winners_bracket.json'), winners);
  await write(path.join(dir, 'losers_bracket.json'), []);
  await write(path.join(dir, 'meta.json'), { complete: s.status === 'complete', mock: true });
}

// Player pool for the waiver wire: every mock player plus some free agents, a few of them hurt.
const INJURIES = [null, null, null, null, 'Questionable', 'Out', 'IR', 'Doubtful', 'PUP'];
for (let i = 0; i < 60; i++) {
  const id = String(nextId++);
  const pos = pick(['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'K']);
  players[id] = { name: `Free Agent ${id}`, pos, fpos: [pos], team: pick(NFL) };
}
const pool = Object.entries(players).map(([id, p], i) => ({
  id, ...p, injury: pick(INJURIES), status: 'Active', rank: i + 1, age: 22 + Math.floor(rand() * 12), exp: Math.floor(rand() * 10),
}));
const ids = Object.keys(players);
await write(path.join(OUT, 'player_pool.json'), pool);
await write(path.join(OUT, 'players.meta.json'), { fetched_at: new Date().toISOString() });
await write(path.join(OUT, 'trending.json'), {
  fetched_at: new Date().toISOString(),
  add: Array.from({ length: 10 }, (_, i) => ({ player_id: pick(ids), count: 5000 - i * 400 })),
});

const research = {};
for (const p of pool) if (rand() < 0.9) research[p.id] = [Math.round(rand() * 1000) / 10, Math.round(rand() * 600) / 10];
await write(path.join(OUT, 'research.json'), { fetched_at: new Date().toISOString(), season: '2026', week: CURRENT_WEEK, players: research });

await write(path.join(OUT, 'state.json'), { season: '2026', week: CURRENT_WEEK, display_week: CURRENT_WEEK, season_type: 'regular' });
await write(path.join(OUT, 'players.json'), players);
await write(path.join(OUT, 'history.json'), {
  current_league_id: seasons.at(-1).id,
  seasons: [...seasons].reverse().map((s) => ({ league_id: s.id, season: s.season })),
  fetched_at: new Date().toISOString(),
});
console.log(`Mock data written to ${OUT}`);
