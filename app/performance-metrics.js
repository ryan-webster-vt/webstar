/* Pure calculations shared by the dashboard and Node's built-in test runner. */
(function (root) {
  'use strict';
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        if (quoted && text[i + 1] === '"') { field += '"'; i++; }
        else quoted = !quoted;
      } else if (c === ',' && !quoted) { row.push(field); field = ''; }
      else if ((c === '\n' || c === '\r') && !quoted) {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (quoted) throw new Error('Unclosed CSV field');
    if (field || row.length) { row.push(field); rows.push(row); }
    const headers = (rows.shift() || []).map(h => h.trim());
    const required = ['game_id', 'home_team', 'away_team', 'home_score', 'away_score',
      'home_team_spread', 'home_team_wp'];
    if (required.some(h => !headers.includes(h))) throw new Error('Unexpected archive columns');
    return rows.filter(r => r.some(c => c.trim())).map(r =>
      Object.fromEntries(headers.map((h, i) => [h, (r[i] || '').trim()])));
  }
  function dateKey(value) {
    const iso = (value || '').match(/^(\d{4}-\d{2}-\d{2})/);
    if (iso) {
      const date = new Date(`${iso[1]}T12:00:00Z`);
      return Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso[1] ? iso[1] : '';
    }
    const months = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    const match = (value || '').match(/^(\w+) (\d{1,2}), (\d{4})$/);
    if (!match || !months.includes(match[1])) return '';
    return dateKey(`${match[3]}-${String(months.indexOf(match[1]) + 1).padStart(2, '0')}-${match[2].padStart(2, '0')}`);
  }
  function number(value) { return value === '' || value == null ? NaN : Number(value); }
  function prepare(rows) {
    const games = new Map();
    let skipped = 0;
    for (const row of rows) {
      const date = dateKey(row.game_day) || dateKey(row.date);
      const home = number(row.home_score), away = number(row.away_score);
      const spread = number(row.home_team_spread), wp = number(row.home_team_wp);
      if (!date || !row.game_id || !row.home_team || !row.away_team ||
          ![home, away, spread, wp].every(Number.isFinite) || home < 0 || away < 0 ||
          home === away || wp < 0 || wp > 100) { skipped++; continue; }
      const p = wp / 100, outcome = Number(home > away);
      const margin = home - away, predicted = -spread, error = margin - predicted;
      const year = Number(date.slice(0, 4));
      const season = Number(date.slice(5, 7)) >= 7 ? year + 1 : year;
      const closing = number(row.closing_home_spread);
      const closingSpread = Number.isFinite(closing) ? closing : null;
      const edge = closingSpread === null ? null : predicted + closingSpread;
      const cover = closingSpread === null ? null : margin + closingSpread;
      const game = { id: String(Number(row.game_id)), date, season,
        home: row.home_team, away: row.away_team, homeScore: home, awayScore: away,
        neutral: ['true', '1', '1.0'].includes((row.is_neutral || '').toLowerCase()),
        p, outcome, predicted, margin, error, absError: Math.abs(error),
        correct: p === 0.5 ? null : Number((p > 0.5) === Boolean(outcome)),
        brier: (p - outcome) ** 2,
        closingSpread, closingSource: row.closing_spread_source || '',
        marketAbsError: closingSpread === null ? null : Math.abs(cover), edge,
        ats: edge === null ? null : Math.abs(edge) < 1e-9 ? 'pass' :
          Math.abs(cover) < 1e-9 ? 'push' : edge * cover > 0 ? 'win' : 'loss' };
      const key = `${game.id}:${date}`;
      if (games.has(key)) skipped++;
      games.set(key, game);
    }
    return { games: [...games.values()].sort((a, b) => a.date.localeCompare(b.date)), skipped };
  }
  function summarize(games) {
    const n = games.length;
    const picks = games.filter(g => g.correct !== null);
    const mean = key => n ? games.reduce((sum, g) => sum + g[key], 0) / n : null;
    return { n, picks: picks.length, wins: picks.reduce((sum, g) => sum + g.correct, 0),
      accuracy: picks.length ? picks.reduce((sum, g) => sum + g.correct, 0) / picks.length : null,
      mae: mean('absError'), rmse: n ? Math.sqrt(games.reduce((s, g) => s + g.error ** 2, 0) / n) : null,
      bias: mean('error'), brier: mean('brier') };
  }
  function daily(games) {
    const groups = new Map();
    games.forEach(g => { if (!groups.has(g.date)) groups.set(g.date, []); groups.get(g.date).push(g); });
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) =>
      ({ date, ...summarize(rows) }));
  }
  function calibration(games) {
    return Array.from({ length: 10 }, (_, i) => {
      const rows = games.filter(g => Math.min(9, Math.floor(g.p * 10)) === i);
      return { low: i * 10, high: (i + 1) * 10, n: rows.length,
        predicted: rows.length ? rows.reduce((s, g) => s + g.p, 0) / rows.length : null,
        actual: rows.length ? rows.reduce((s, g) => s + g.outcome, 0) / rows.length : null };
    });
  }
  function benchmark(games) {
    const paired = games.filter(g => g.closingSpread !== null);
    const n = paired.length;
    const wins = paired.filter(g => g.ats === 'win').length;
    const losses = paired.filter(g => g.ats === 'loss').length;
    const pushes = paired.filter(g => g.ats === 'push').length;
    const passes = paired.filter(g => g.ats === 'pass').length;
    const modelMae = n ? paired.reduce((s, g) => s + g.absError, 0) / n : null;
    const marketMae = n ? paired.reduce((s, g) => s + g.marketAbsError, 0) / n : null;
    const closer = paired.filter(g => g.absError < g.marketAbsError - 1e-9).length;
    const tied = paired.filter(g => Math.abs(g.absError - g.marketAbsError) < 1e-9).length;
    const units = wins * (100 / 110) - losses;
    const staked = wins + losses + pushes;
    return { n, wins, losses, pushes, passes, modelMae, marketMae, closer, tied,
      units, staked, roi: staked ? units / staked : null,
      improvement: n ? marketMae - modelMae : null,
      atsRate: wins + losses ? wins / (wins + losses) : null,
      meanGap: n ? paired.reduce((s, g) => s + Math.abs(g.edge), 0) / n : null };
  }
  function dailyBenchmark(games) {
    const groups = new Map();
    games.forEach(g => {
      if (!groups.has(g.date)) groups.set(g.date, []);
      groups.get(g.date).push(g);
    });
    let wins = 0, losses = 0;
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
      const result = benchmark(rows);
      wins += result.wins;
      losses += result.losses;
      return { date, ...result, cumulativeRate: wins + losses ? wins / (wins + losses) : null,
        cumulativeUnits: wins * (100 / 110) - losses };
    });
  }
  function edgeBuckets(games) {
    return [[0, 1], [1, 3], [3, 5], [5, Infinity]].map(([low, high]) => ({
      label: high === Infinity ? '5+ pts' : `${low}–<${high} pts`,
      ...benchmark(games.filter(g => g.edge !== null && Math.abs(g.edge) >= low && Math.abs(g.edge) < high))
    }));
  }
  const api = { parseCSV, dateKey, prepare, summarize, daily, calibration, benchmark,
    dailyBenchmark, edgeBuckets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PerformanceMetrics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
