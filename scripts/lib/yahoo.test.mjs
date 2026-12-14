import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, list, merge } from './yahoo-client.mjs';
import { matchManagers, parseRoster, parseScoreboard, parseSettings, parseStandings, parseTransactions, weekFinder, yahooSeason } from './yahoo.mjs';

// Fixtures follow the shape of Yahoo's ?format=json responses: collections are objects with
// numeric keys plus "count", and each entity is an array of single-field objects.
const coll = (items, key) => Object.assign({ count: items.length }, ...items.map((v, i) => ({ [i]: { [key]: v } })));
const wrap = (league) => ({ fantasy_content: { league } });
const meta = { league_key: '461.l.522741', league_id: '522741', name: 'Chisai', season: '2025', num_teams: 2, start_week: '1', end_week: '2', is_finished: 1, logo_url: 'https://example.com/l.png' };

const teamFields = (id, name, guid, nickname) => [
  { team_key: `461.l.522741.t.${id}` }, { team_id: String(id) }, { name }, [], { url: 'x' },
  { team_logos: [{ team_logo: { size: 'large', url: `https://example.com/${id}.png` } }] },
  { managers: [{ manager: { manager_id: String(id), nickname, guid } }] },
];
const standingsJson = wrap([
  meta,
  {
    standings: [
      {
        teams: coll(
          [
            [teamFields(1, 'Ants', 'G1', 'Ann'), { team_points: { coverage_type: 'season', total: '250.5' } }, { team_standings: { rank: 2, playoff_seed: '1', outcome_totals: { wins: '1', losses: '1', ties: 0 }, streak: { type: 'loss', value: '1' }, points_for: '250.5', points_against: 240 } }],
            [teamFields(2, 'Bees', 'G2', '--hidden--'), { team_points: { coverage_type: 'season', total: '240' } }, { team_standings: { rank: 1, playoff_seed: '2', outcome_totals: { wins: '1', losses: '1', ties: 0 }, points_for: '240', points_against: 250.5 } }],
          ],
          'team',
        ),
      },
    ],
  },
]);

const settingsJson = wrap([
  meta,
  {
    settings: [
      {
        playoff_start_week: '2',
        num_playoff_teams: '2',
        uses_faab: '1',
        roster_positions: [
          { roster_position: { position: 'QB', count: 1 } },
          { roster_position: { position: 'WR', count: 1 } },
          { roster_position: { position: 'W/R/T', count: 1 } },
          { roster_position: { position: 'BN', count: 2 } },
        ],
      },
    ],
  },
]);

const scoreTeam = (id, pts) => ({ team: [teamFields(id, `T${id}`, `G${id}`, 'x'), { team_points: { coverage_type: 'week', total: String(pts) } }] });
const scoreboard = (week, a, b, playoffs) =>
  wrap([
    meta,
    {
      scoreboard: {
        0: { matchups: { 0: { matchup: { week: String(week), week_start: `2025-09-0${week}`, week_end: `2025-09-0${week + 6}`, is_playoffs: playoffs ? '1' : '0', is_consolation: '0', 0: { teams: { 0: scoreTeam(1, a), 1: scoreTeam(2, b), count: 2 } } } }, count: 1 } },
        week: String(week),
      },
    },
  ]);

const txPlayer = (id, name, td) => ({ player: [[{ player_key: `461.p.${id}` }, { player_id: String(id) }, { name: { full: name } }, { editorial_team_abbr: 'Kc' }, { display_position: 'WR' }], { transaction_data: td }] });
const transactionsJson = wrap([
  meta,
  {
    transactions: coll(
      [
        [{ transaction_key: 'a', type: 'add/drop', status: 'successful', timestamp: String(Date.parse('2025-09-03T12:00:00Z') / 1000), faab_bid: '7' }, { players: { 0: txPlayer(10, 'Wes', [{ type: 'add', source_type: 'waivers', destination_team_key: '461.l.522741.t.1' }]), 1: txPlayer(11, 'Dee', { type: 'drop', source_team_key: '461.l.522741.t.1', destination_type: 'waivers' }), count: 2 } }],
        [{ transaction_key: 'b', type: 'add', status: 'successful', timestamp: '1757000000' }, { players: { 0: txPlayer(12, 'Fay', [{ type: 'add', source_type: 'freeagents', destination_team_key: '461.l.522741.t.2' }]), count: 1 } }],
        [{ transaction_key: 'c', type: 'trade', status: 'successful', timestamp: '1757100000', trader_team_key: '461.l.522741.t.1', tradee_team_key: '461.l.522741.t.2' }, { players: { 0: txPlayer(13, 'Tom', [{ type: 'trade', source_team_key: '461.l.522741.t.1', destination_team_key: '461.l.522741.t.2' }]), count: 1 } }],
        [{ transaction_key: 'd', type: 'commish', status: 'successful', timestamp: '1757100000' }, {}],
      ],
      'transaction',
    ),
  },
]);

const rosterPlayer = (id, pos, slot, pts) => ({
  player: [
    [{ player_key: `461.p.${id}` }, { player_id: String(id) }, { name: { full: `P${id}` } }, { editorial_team_abbr: 'Buf' }, { display_position: pos }, { eligible_positions: [{ position: pos }, ...(pos === 'WR' || pos === 'RB' ? [{ position: 'W/R/T' }] : [])] }],
    { selected_position: [{ coverage_type: 'week' }, { week: '1' }, { position: slot }] },
    { player_stats: { coverage_type: 'week', stats: [] }, player_points: { coverage_type: 'week', week: '1', total: String(pts) } },
  ],
});
const rosterJson = {
  fantasy_content: {
    team: [teamFields(1, 'Ants', 'G1', 'Ann'), { roster: { coverage_type: 'week', week: '1', 0: { players: { 0: rosterPlayer(1, 'QB', 'QB', 20), 1: rosterPlayer(2, 'WR', 'WR', 5), 2: rosterPlayer(3, 'RB', 'W/R/T', 3), 3: rosterPlayer(4, 'WR', 'BN', 15), count: 4 } } } }],
  },
};

test('list and merge unwrap Yahoo collections and entities', () => {
  assert.deepEqual(list({ 0: 'a', 1: 'b', count: 2 }), ['a', 'b']);
  assert.deepEqual(merge([[{ a: 1 }, [], { b: 2 }], { c: 3 }]), { a: 1, b: 2, c: 3 });
});

test('extractCode accepts the redirect address or the bare code', () => {
  assert.equal(extractCode('https://localhost:8080/?code=abc123&state=x'), 'abc123');
  assert.equal(extractCode(' abc123 '), 'abc123');
});

test('settings expand roster slots and map Yahoo flex names', () => {
  const s = parseSettings(settingsJson);
  assert.deepEqual(s.rosterPositions, ['QB', 'WR', 'FLEX', 'BN', 'BN']);
  assert.equal(s.playoffStartWeek, 2);
});

test('standings read records, points and managers; hidden nicknames become null', () => {
  const [a, b] = parseStandings(standingsJson);
  assert.equal(a.name, 'Ants');
  assert.equal(a.wins, 1);
  assert.equal(a.pf, 250.5);
  assert.equal(a.manager.guid, 'G1');
  assert.equal(a.streak, '1L');
  assert.equal(b.manager.nickname, null);
  assert.equal(b.rank, 1);
});

test('scoreboard pairs both teams with their points', () => {
  const [m] = parseScoreboard(scoreboard(1, 120.5, 99));
  assert.equal(m.week, 1);
  assert.deepEqual(m.teams, [{ teamId: 1, points: 120.5 }, { teamId: 2, points: 99 }]);
});

test('transactions convert to Sleeper style moves', () => {
  const keys = new Map([['461.l.522741.t.1', 1], ['461.l.522741.t.2', 2]]);
  const { transactions, players } = parseTransactions(transactionsJson, keys);
  assert.equal(transactions.length, 3);
  const [w, fa, tr] = transactions;
  assert.equal(w.type, 'waiver');
  assert.deepEqual(w.roster_ids, [1]);
  assert.deepEqual(w.adds, { y10: 1 });
  assert.deepEqual(w.drops, { y11: 1 });
  assert.equal(w.settings.waiver_bid, 7);
  assert.equal(fa.type, 'free_agent');
  assert.deepEqual(fa.roster_ids, [2]);
  assert.equal(tr.type, 'trade');
  assert.deepEqual(tr.roster_ids, [1, 2]);
  assert.deepEqual(tr.adds, { y13: 2 });
  assert.deepEqual(tr.drops, { y13: 1 });
  assert.equal(players.y10.name, 'Wes');
  assert.equal(players.y10.team, 'KC');
});

test('roster rows carry lineup slot, eligibility and points', () => {
  const rows = parseRoster(rosterJson);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[2], { id: 'y3', name: 'P3', team: 'BUF', pos: 'RB', eligible: ['RB', 'W/R/T'], slot: 'FLEX', points: 3 });
});

test('weekFinder places a Tuesday move in the week just played', () => {
  const find = weekFinder([{ week: 1, weekStart: '2025-09-04', weekEnd: '2025-09-08' }, { week: 2, weekStart: '2025-09-11', weekEnd: '2025-09-15' }]);
  assert.equal(find(Date.parse('2025-09-09T10:00:00Z')), 1);
  assert.equal(find(Date.parse('2025-09-12T10:00:00Z')), 2);
});

test('managers match by manual map, then by name, else keep a Yahoo id', () => {
  const teams = parseStandings(standingsJson);
  const m = matchManagers(teams, [{ ownerId: 's-ann', manager: 'ann', team: 'Other' }], {});
  assert.deepEqual(m.get(1), { ownerId: 's-ann', how: 'name' });
  assert.deepEqual(m.get(2), { ownerId: 'yahoo:G2', how: 'none' });
  const m2 = matchManagers(teams, [], { G2: 's-bo' });
  assert.equal(m2.get(2).ownerId, 's-bo');
});

test('yahooSeason builds a full season like the Sleeper ones', () => {
  const s = yahooSeason(
    {
      league: wrap([meta]),
      settings: settingsJson,
      standings: standingsJson,
      transactions: transactionsJson,
      scoreboards: { 1: scoreboard(1, 120.5, 99), 2: scoreboard(2, 130, 140, true) },
      rosters: { 1: { 1: parseRoster(rosterJson) } },
    },
    { sleeperPeople: [{ ownerId: 's-ann', manager: 'Ann S', team: 'Ants' }], manualMap: { G2: 's-bo' } },
  );
  assert.equal(s.source, 'yahoo');
  assert.equal(s.season, '2025');
  assert.equal(s.status, 'complete');
  // Yahoo final rank 1 is the champion even though Ants topped the regular season.
  assert.equal(s.champion.team, 'Bees');
  assert.equal(s.champion.ownerId, 's-bo');
  // Matched managers take their Sleeper name.
  assert.equal(s.runnerUp.manager, 'Ann S');
  assert.equal(s.runnerUp.ownerId, 's-ann');
  assert.equal(s.standings[0].team, 'Ants');
  assert.equal(s.games.length, 2);
  assert.equal(s.games[1].playoffs, true);
  assert.deepEqual(s.playoffTeams.sort(), ['s-ann', 's-bo']);
  const ants = s.transactions.find((t) => t.rosterId === 1);
  assert.equal(ants.waivers, 1);
  assert.equal(ants.trades, 1);
  assert.equal(s.txLog.length, 3);
  // Started QB 20 + WR 5 + FLEX RB 3 = 28; best was QB 20 + WR 15 + FLEX WR 5 = 40.
  const ss = s.startSit.find((t) => t.rosterId === 1);
  assert.equal(ss.actual, 28);
  assert.equal(ss.optimal, 40);
});
