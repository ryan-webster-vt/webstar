const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../app/performance-metrics.js');
const row = (overrides = {}) => ({ game_id: '1', home_team: 'Home', away_team: 'Away',
  home_score: '80', away_score: '70', home_team_spread: '-8', home_team_wp: '80',
  game_day: 'March 07, 2026', ...overrides });

test('CSV preserves quoted dates, escaped quotes, multiline fields, and BOM', () => {
  const text = '\uFEFFgame_id,home_team,away_team,home_score,away_score,home_team_spread,home_team_wp,game_day\r\n1,"Home ""A""","Away\nTeam",80,70,-8,80,"March 07, 2026"\r\n';
  const rows = M.parseCSV(text);
  assert.equal(rows[0].home_team, 'Home "A"');
  assert.equal(rows[0].away_team, 'Away\nTeam');
  assert.equal(M.prepare(rows).games[0].date, '2026-03-07');
  assert.throws(() => M.parseCSV('<html>Not CSV</html>'));
});
test('metrics use the correct spread sign, probability scale, and denominator', () => {
  const { games } = M.prepare([row(), row({ game_id: '2', home_score: '60',
    home_team_wp: '50', home_team_spread: '0' })]);
  const s = M.summarize(games);
  assert.equal(games[0].error, 2);
  assert.equal(s.accuracy, 1);
  assert.equal(s.picks, 1);
  assert.equal(s.mae, 6);
  assert.equal(s.bias, -4);
  assert.equal(s.rmse, Math.sqrt(52));
  assert.ok(Math.abs(s.brier - .145) < 1e-12);
});
test('invalid and duplicate rows do not contaminate metrics; season rolls in July', () => {
  const data = M.prepare([row(), row(), row({ game_id: '2', home_score: '' }),
    row({ game_id: '3', home_team_wp: '101' }), row({ game_id: '4', away_score: '80' }),
    row({ game_id: '5', game_day: '', date: '2026-11-09 20:00:00-05:00' })]);
  assert.equal(data.games.length, 2);
  assert.equal(data.skipped, 4);
  assert.deepEqual(data.games.map(g => g.season), [2026, 2027]);
  assert.equal(M.dateKey('2026-02-30'), '');
});
test('daily grouping and calibration include 0% and 100% once', () => {
  const { games } = M.prepare([row({ home_team_wp: '0' }), row({ game_id: '2', home_team_wp: '100' })]);
  const bins = M.calibration(games);
  assert.equal(bins[0].n, 1);
  assert.equal(bins[9].n, 1);
  assert.equal(bins.reduce((sum, b) => sum + b.n, 0), 2);
  assert.equal(M.daily(games)[0].n, 2);
  assert.equal(M.summarize([]).mae, null);
  assert.equal(M.summarize([]).accuracy, null);
});

test('market comparisons use matched games, the right ATS side, and explicit pushes/passes', () => {
  const { games } = M.prepare([
    row({ game_id: '1', closing_home_spread: '-7' }), // Home edge, home covers.
    row({ game_id: '2', closing_home_spread: '-12' }), // Away edge, away covers.
    row({ game_id: '3', closing_home_spread: '-10' }), // Push.
    row({ game_id: '4', closing_home_spread: '-8' }), // Equal lines: pass.
    row({ game_id: '5', closing_home_spread: '-7', home_score: '75' }), // Home loses ATS.
    row({ game_id: '6', home_score: '150' }), // Missing line must not affect paired MAE.
    row({ game_id: '7', closing_home_spread: '' })
  ]);
  assert.deepEqual(games.slice(0, 5).map(g => g.ats), ['win', 'win', 'push', 'pass', 'loss']);
  const b = M.benchmark(games);
  assert.equal(b.n, 5);
  assert.equal(b.wins, 2);
  assert.equal(b.losses, 1);
  assert.equal(b.pushes, 1);
  assert.equal(b.passes, 1);
  assert.equal(b.atsRate, 2 / 3);
  assert.equal(b.modelMae, 2.2);
  assert.equal(b.marketMae, 1.8);
  assert.ok(Math.abs(b.improvement + .4) < 1e-12);
  assert.equal(M.edgeBuckets(games).reduce((n, bucket) => n + bucket.n, 0), 5);
});

test('zero market line is valid; missing lines never become pickem', () => {
  const { games } = M.prepare([row({ closing_home_spread: '0' }), row({ game_id: '2' })]);
  assert.equal(games[0].closingSpread, 0);
  assert.equal(games[0].ats, 'win');
  assert.equal(games[1].closingSpread, null);
  assert.equal(games[1].ats, null);
  assert.equal(M.benchmark([]).atsRate, null);
});

test('flat stakes at -110 count wins, losses and pushes; passes and missing lines have no stake', () => {
  const games = ['win', 'win', 'loss', 'push', 'pass', null].map(ats => ({
    ats, closingSpread: ats === null ? null : 0, absError: 1, marketAbsError: 1, edge: 1
  }));
  const b = M.benchmark(games);
  assert.ok(Math.abs(b.units - (200 / 110 - 1)) < 1e-12);
  assert.equal(b.staked, 4);
  assert.equal(b.roi, b.units / 4);
  assert.equal(M.benchmark([]).units, 0);
  assert.equal(M.benchmark([]).roi, null);
});

test('daily ATS series sorts dates, weights cumulative win rate and carries totals on ungraded days', () => {
  const game = (date, ats) => ({ date, ats, closingSpread: ats === null ? null : 0,
    absError: 1, marketAbsError: 1, edge: 1 });
  const games = [game('2026-11-12', 'loss'), game('2026-11-10', 'win'),
    game('2026-11-10', 'win'), game('2026-11-10', 'loss'),
    game('2026-11-11', 'push'), game('2026-11-11', 'pass'),
    game('2026-11-13', null)];
  const days = M.dailyBenchmark(games);
  assert.deepEqual(days.map(d => d.date), ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']);
  assert.deepEqual(days.map(d => d.atsRate), [2 / 3, null, 0, null]);
  assert.deepEqual(days.map(d => d.cumulativeRate), [2 / 3, 2 / 3, 1 / 2, 1 / 2]);
  assert.equal(days[1].units, 0);
  assert.equal(days[1].cumulativeUnits, days[0].units);
  assert.equal(days[3].cumulativeUnits, M.benchmark(games).units);
  assert.ok(days[3].cumulativeUnits < 0);
  const range = M.dailyBenchmark(games.filter(g => g.date >= '2026-11-12'));
  assert.equal(range[0].cumulativeRate, 0);
  assert.equal(range[0].cumulativeUnits, -1);
  assert.deepEqual(M.dailyBenchmark([]), []);
});

test('push-only and missing-line dates never invent an ATS win rate', () => {
  const { games } = M.prepare([row({ closing_home_spread: '-10' }),
    row({ game_id: '2', game_day: 'March 08, 2026' })]);
  assert.deepEqual(M.dailyBenchmark(games).map(d =>
    [d.atsRate, d.cumulativeRate, d.units, d.cumulativeUnits]),
  [[null, null, 0, 0], [null, null, 0, 0]]);
});
