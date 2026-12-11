import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bracketResults, games, optimalLineup, standings, teamDirectory, transactionLeaders, transactionLog } from './stats.mjs';

const players = {
  q1: { fpos: ['QB'] }, q2: { fpos: ['QB'] },
  r1: { fpos: ['RB'] }, r2: { fpos: ['RB'] }, r3: { fpos: ['RB'] },
  w1: { fpos: ['WR'] }, w2: { fpos: ['WR'] },
  t1: { fpos: ['TE'] },
};

test('optimal lineup fills fixed slots before flex slots', () => {
  const positions = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'SUPER_FLEX', 'BN', 'BN'];
  const points = { q1: 20, q2: 25, r1: 10, r2: 30, r3: 2, w1: 5, w2: 8, t1: 1 };
  const { total, lineup } = optimalLineup(positions, points, players);
  // QB q2 25, RB r2 30, WR w2 8, TE t1 1, FLEX r1 10, SUPER_FLEX q1 20
  assert.equal(total, 94);
  assert.equal(lineup.length, 6);
});

test('team defenses are recognised by their team code', () => {
  const { total } = optimalLineup(['DEF'], { KC: 12 }, {});
  assert.equal(total, 12);
});

test('empty slots are skipped when no player fits', () => {
  const { total } = optimalLineup(['QB', 'K'], { q1: 10 }, players);
  assert.equal(total, 10);
});

const users = [{ user_id: 'a', display_name: 'Ann', metadata: { team_name: 'Ants' } }, { user_id: 'b', display_name: 'Bo' }];
const rosters = [
  { roster_id: 1, owner_id: 'a', settings: { wins: 5, losses: 2, ties: 0, fpts: 800, fpts_decimal: 50 } },
  { roster_id: 2, owner_id: 'b', settings: { wins: 5, losses: 2, ties: 0, fpts: 900, fpts_decimal: 0 } },
];

test('standings sort by wins then points for', () => {
  const dir = teamDirectory(rosters, users);
  const rows = standings(rosters, dir);
  assert.equal(rows[0].manager, 'Bo');
  assert.equal(rows[0].team, 'Bo');
  assert.equal(rows[1].pf, 800.5);
  assert.equal(rows[1].team, 'Ants');
});

test('transactions count only completed moves, trades count for both sides', () => {
  const dir = teamDirectory(rosters, users);
  const rows = transactionLeaders(
    [
      { type: 'waiver', status: 'complete', roster_ids: [1], adds: { x: 1 }, settings: { waiver_bid: 7 } },
      { type: 'waiver', status: 'failed', roster_ids: [1], adds: { y: 1 } },
      { type: 'free_agent', status: 'complete', roster_ids: [2], adds: { z: 2 } },
      { type: 'trade', status: 'complete', roster_ids: [1, 2] },
      { type: 'commissioner', status: 'complete', roster_ids: [2] },
    ],
    dir,
  );
  const ann = rows.find((r) => r.manager === 'Ann');
  const bo = rows.find((r) => r.manager === 'Bo');
  assert.deepEqual([ann.total, ann.waivers, ann.trades, ann.faabSpent], [2, 1, 1, 7]);
  assert.deepEqual([bo.total, bo.freeAgents, bo.trades], [2, 1, 1]);
});

test('games pair matchups and skip unplayed or bye rows', () => {
  const g = games(
    {
      1: [
        { roster_id: 1, matchup_id: 1, points: 100 },
        { roster_id: 2, matchup_id: 1, points: 90 },
        { roster_id: 3, matchup_id: null, points: 50 },
      ],
      2: [
        { roster_id: 1, matchup_id: 1, points: 0 },
        { roster_id: 2, matchup_id: 1, points: 0 },
      ],
    },
    15,
  );
  assert.equal(g.length, 1);
  assert.equal(g[0].playoffs, false);
});

test('bracket results use the p=1 final', () => {
  const r = bracketResults([
    { r: 1, m: 1, t1: 3, t2: 6, w: 3, l: 6 },
    { r: 2, m: 3, t1: 1, t2: 3, w: 1, l: 3, p: 1 },
    { r: 2, m: 4, t1: 6, t2: 2, w: 2, l: 6, p: 3 },
  ]);
  assert.equal(r.champion, 1);
  assert.equal(r.runnerUp, 3);
  assert.equal(r.third, 2);
  assert.deepEqual(r.playoffTeams.sort(), [1, 2, 3, 6]);
});

import { irEligible, waiverWire } from './stats.mjs';

test('IR eligibility follows the league reserve settings', () => {
  const settings = { reserve_slots: 2, reserve_allow_out: 1 };
  assert.equal(irEligible({ injury: 'IR' }, settings), true);
  assert.equal(irEligible({ injury: 'Out' }, settings), true);
  assert.equal(irEligible({ injury: 'Doubtful' }, settings), false);
  assert.equal(irEligible({ injury: 'Questionable' }, settings), false);
  assert.equal(irEligible({ injury: 'IR' }, { reserve_slots: 0 }), false);
});

test('waiver wire leaves out rostered players, including from trending adds', () => {
  const dir = teamDirectory(rosters, users);
  const w = waiverWire({
    pool: [
      { id: '1', name: 'Taken', pos: 'RB' },
      { id: '2', name: 'Hurt', pos: 'WR', injury: 'IR' },
      { id: '3', name: 'Healthy', pos: 'TE' },
    ],
    trending: { add: [{ player_id: '1', count: 500 }, { player_id: '9', count: 3 }] },
    rosters: [{ roster_id: 1, players: ['1'] }],
    dir,
    settings: { reserve_slots: 1 },
  });
  assert.deepEqual(w.freeAgents.map((p) => p.name), ['Hurt', 'Healthy']);
  assert.equal(w.freeAgents[0].irEligible, true);
  // Player 1 is on a Chisai roster, so only the free agent is listed.
  assert.deepEqual(w.trendingAdds.map((p) => p.name), ['Player 9']);
});

test('waiver wire sorts by % rostered when research data is present', () => {
  const w = waiverWire({
    pool: [
      { id: '1', name: 'Ranked first' },
      { id: '2', name: 'More rostered' },
      { id: '3', name: 'No data' },
    ],
    research: { fetched_at: 'x', week: 14, players: { 1: [10.5, 2], 2: [80, 41.2] } },
  });
  assert.equal(w.hasResearch, true);
  assert.deepEqual(w.freeAgents.map((p) => p.id), ['2', '1', '3']);
  assert.equal(w.freeAgents[0].rostered, 80);
  assert.equal(w.freeAgents[0].started, 41.2);
  assert.equal(w.freeAgents[2].rostered, null);
});

test('waiver wire keeps Sleeper rank order without research data', () => {
  const w = waiverWire({ pool: [{ id: '1' }, { id: '2' }] });
  assert.equal(w.hasResearch, false);
  assert.deepEqual(w.freeAgents.map((p) => p.id), ['1', '2']);
});

test('trending players at positions the league does not start are flagged', () => {
  const w = waiverWire({
    pool: [{ id: '1', pos: 'K' }, { id: '2', pos: 'WR' }],
    trending: { add: [{ player_id: '1', count: 9 }, { player_id: '2', count: 5 }] },
    rosterPositions: ['QB', 'WR', 'FLEX', 'BN'],
  });
  assert.deepEqual(w.trendingAdds.map((p) => p.offLeague), [true, false]);
  assert.deepEqual(w.offLeaguePositions, ['K']);
});

test('transaction log lists completed moves newest first, with each side of a trade', () => {
  const dir = teamDirectory(
    [{ roster_id: 1, owner_id: 'a' }, { roster_id: 2, owner_id: 'b' }],
    [{ user_id: 'a', display_name: 'Ann' }, { user_id: 'b', display_name: 'Bo' }],
  );
  const names = { p1: { name: 'Pat One', pos: 'RB', team: 'SF' }, p2: { name: 'Pete Two', pos: 'WR', team: 'KC' } };
  const log = transactionLog(
    [
      { type: 'waiver', status: 'complete', roster_ids: [1], adds: { p1: 1 }, drops: { p2: 1 }, settings: { waiver_bid: 4 }, leg: 2, status_updated: 100 },
      { type: 'waiver', status: 'failed', roster_ids: [2], adds: { p1: 2 }, leg: 2, status_updated: 100 },
      { type: 'trade', status: 'complete', roster_ids: [1, 2], adds: { p1: 2, p2: 1 }, drops: { p1: 1, p2: 2 },
        draft_picks: [{ season: '2027', round: 2, owner_id: 1, previous_owner_id: 2 }], leg: 3, status_updated: 200 },
      { type: 'commissioner', status: 'complete', roster_ids: [2], leg: 3, status_updated: 300 },
    ],
    dir,
    names,
  );
  assert.equal(log.length, 2);
  assert.equal(log[0].type, 'trade');
  const ann = log[0].sides.find((s) => s.manager === 'Ann');
  assert.deepEqual(ann.adds, ['Pete Two (WR, KC)', '2027 round 2 pick']);
  assert.deepEqual(ann.drops, ['Pat One (RB, SF)']);
  assert.equal(log[1].faab, 4);
  assert.deepEqual(log[1].sides[0].drops, ['Pete Two (WR, KC)']);
});
