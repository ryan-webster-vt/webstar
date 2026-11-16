(function () {
  'use strict';
  const M = window.PerformanceMetrics;
  const $ = id => document.getElementById(id);
  const pct = n => n == null ? '—' : `${(n * 100).toFixed(1)}%`;
  const fixed = (n, digits = 1) => n == null ? '—' : n.toFixed(digits);
  const signed = n => n == null ? '—' : `${n > 0 ? '+' : ''}${fixed(n)}`;
  let games = [], filtered = [], page = 0, skipped = 0, loaded = false;
  const pageSize = 25;
  function cell(row, value, className) {
    const td = document.createElement('td');
    td.textContent = value;
    if (className) td.className = className;
    row.appendChild(td);
  }
  function seasonDates() {
    const rows = games.filter(g => g.season === Number($('season').value));
    for (const id of ['from', 'through']) {
      $(id).min = rows[0]?.date || '';
      $(id).max = rows.at(-1)?.date || '';
    }
    $('from').value = rows[0]?.date || '';
    $('through').value = rows.at(-1)?.date || '';
  }
  function chart(id, rows, key, max, suffix) {
    const percent = key === 'accuracy';
    trendChart(id, rows, [{ key, label: percent ? 'Daily winner accuracy' : 'Daily mean absolute margin error' }],
      { min: 0, max, format: value => percent ? pct(value) : `${fixed(value)}${suffix}` });
  }
  function trendChart(id, rows, series, { min, max, format, empty }) {
    const host = $(id);
    host.replaceChildren();
    if (!rows.some(row => series.some(s => row[s.key] != null))) {
      const p = document.createElement('p'); p.className = 'chart-empty';
      p.textContent = loaded ? empty || 'No games match these filters.' : 'Waiting for archive data.';
      host.appendChild(p); return;
    }
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 520 240'); svg.classList.add('trend-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', series.map(s => `${s.label}: ${rows.map(r => `${r.date}, ${r[s.key] == null ? 'no graded picks' : format(r[s.key])}`).join('; ')}`).join('. '));
    const add = (tag, attrs, label) => {
      const el = document.createElementNS(ns, tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      if (label != null) el.textContent = label;
      svg.appendChild(el); return el;
    };
    for (let i = 0; i <= 4; i++) {
      const y = 20 + i * 45;
      add('line', { x1: 48, x2: 496, y1: y, y2: y, class: 'grid' });
      add('text', { x: 40, y: y + 4, 'text-anchor': 'end' }, format(max - (max - min) * i / 4));
    }
    const start = Date.parse(rows[0].date), end = Date.parse(rows.at(-1).date);
    if (min < 0 && max > 0) {
      const y = 200 - (0 - min) / (max - min) * 180;
      add('line', { x1: 48, x2: 496, y1: y, y2: y, class: 'zero-line' });
    }
    series.forEach((s, index) => {
      const className = index ? 'cumulative' : 'daily';
      let segment = [];
      const flush = () => {
        if (segment.length) add('polyline', { points: segment.join(' '), class: `trend ${className}` });
        segment = [];
      };
      rows.forEach(row => {
        if (row[s.key] == null) { flush(); return; }
        const x = end === start ? 272 : 48 + (Date.parse(row.date) - start) / (end - start) * 448;
        const y = 200 - (row[s.key] - min) / (max - min) * 180;
        segment.push(`${x},${y}`);
      });
      flush();
      rows.filter(row => row[s.key] != null).forEach(row => {
        const x = end === start ? 272 : 48 + (Date.parse(row.date) - start) / (end - start) * 448;
        const y = 200 - (row[s.key] - min) / (max - min) * 180;
        const dot = add('circle', { cx: x, cy: y, r: index ? 3 : 4, class: className, tabindex: 0 });
        const title = document.createElementNS(ns, 'title');
        const detail = row.wins == null ? `${row.n} games` :
          `${row.wins}–${row.losses}–${row.pushes} ATS today; ${row.passes} passes`;
        const label = `${row.date}: ${s.label} ${format(row[s.key])} (${detail})`;
        title.textContent = label;
        dot.setAttribute('aria-label', label);
        dot.appendChild(title);
      });
    });
    add('text', { x: 48, y: 226 }, rows[0].date);
    if (rows.length > 1) add('text', { x: 496, y: 226, 'text-anchor': 'end' }, rows.at(-1).date);
    host.appendChild(svg);
  }
  function renderTable() {
    const sorted = [...filtered].sort((a, b) => {
      if ($('sort').value === 'error') return b.absError - a.absError || b.date.localeCompare(a.date);
      if ($('sort').value === 'confidence') return Math.abs(b.p - .5) - Math.abs(a.p - .5) || b.date.localeCompare(a.date);
      return b.date.localeCompare(a.date) || a.home.localeCompare(b.home);
    });
    const body = $('results').tBodies[0]; body.replaceChildren();
    sorted.slice(page * pageSize, (page + 1) * pageSize).forEach(g => {
      const tr = document.createElement('tr');
      [g.date, `${g.away} ${g.neutral ? 'vs.' : 'at'} ${g.home}${g.neutral ? ' (neutral)' : ''}`,
        `${g.awayScore}–${g.homeScore}`, signed(-g.predicted), signed(g.closingSpread), signed(g.edge),
        pct(g.p), `${fixed(g.absError)} pts`, g.marketAbsError === null ? '—' : `${fixed(g.marketAbsError)} pts`].forEach(v => cell(tr, v));
      cell(tr, g.correct == null ? 'No pick (50%)' : g.correct ? 'Correct' : 'Miss',
        g.correct == null ? '' : g.correct ? 'wp-high' : 'wp-low');
      const atsLabels = { win: 'Win', loss: 'Loss', push: 'Push', pass: 'Pass (equal lines)' };
      cell(tr, atsLabels[g.ats] || 'No closing line', g.ats === 'win' ? 'wp-high' : g.ats === 'loss' ? 'wp-low' : '');
      body.appendChild(tr);
    });
    if (!sorted.length) { const tr = body.insertRow(); cell(tr, loaded ? 'No games match these filters.' : 'Archive data unavailable.'); tr.firstChild.colSpan = 11; }
    $('result-count').textContent = `${filtered.length.toLocaleString()} evaluated games · spreads and edges are from the home team's perspective. Missing closing lines are shown as —.`;
    $('page-label').textContent = sorted.length ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, sorted.length)} of ${sorted.length}` : '0 games';
    $('previous').disabled = page === 0;
    $('next').disabled = (page + 1) * pageSize >= sorted.length;
  }
  function metricCards(id, cards) {
    $(id).replaceChildren();
    cards.forEach(([title, value, note]) => {
      const card = document.createElement('article'); card.className = 'metric';
      for (const [tag, text] of [['h3', title], ['strong', value], ['p', note]]) {
        const el = document.createElement(tag); el.textContent = text; card.appendChild(el);
      }
      $(id).appendChild(card);
    });
  }
  function renderBenchmark() {
    const b = M.benchmark(filtered);
    $('benchmark-coverage').textContent = b.n ?
      `${b.n} of ${filtered.length} filtered games have a closing-spread benchmark (${pct(b.n / filtered.length)} coverage). Both MAEs use these same ${b.n} games.` :
      'No closing spreads are available for these filters yet. Missing lines are excluded from all market comparisons.';
    metricCards('benchmark-metrics', [
      ['ATS win rate', pct(b.atsRate), `${b.wins} wins · ${b.losses} losses · ${b.pushes} pushes · ${b.passes} passes`],
      ['Paired margin MAE', b.n ? `${fixed(b.modelMae)} / ${fixed(b.marketMae)}` : '—', 'Model / market · points · lower is better'],
      ['MAE improvement', b.n ? `${signed(b.improvement)} pts` : '—', 'Market MAE minus model MAE · positive favors model'],
      ['Mean absolute line difference', b.n ? `${fixed(b.meanGap)} pts` : '—', `${b.closer} model closer · ${b.n - b.closer - b.tied} market closer · ${b.tied} tied`]
    ]);
    metricCards('ats-metrics', [
      ['Net units (−110)', signed(b.units), 'Flat 1-unit stake per pick · selected range'],
      ['Units staked', fixed(b.staked, 0), `${b.wins + b.losses + b.pushes} picks · pushes included`],
      ['Return on stake', pct(b.roi), 'Net units / units staked · assumed −110 odds'],
      ['Break-even win rate', pct(110 / 210), 'Excludes pushes · assumed −110 odds']
    ]);
    const days = M.dailyBenchmark(filtered);
    const hasBets = b.staked > 0;
    const empty = 'No ATS picks with closing lines match these filters.';
    trendChart('ats-rate-chart', hasBets ? days : [], [
      { key: 'atsRate', label: 'Daily ATS win rate' },
      { key: 'cumulativeRate', label: 'Cumulative ATS win rate' }
    ], { min: 0, max: 1, format: pct, empty });
    const values = days.flatMap(d => [d.units, d.cumulativeUnits]);
    trendChart('ats-units-chart', hasBets ? days : [], [
      { key: 'units', label: 'Daily net units' },
      { key: 'cumulativeUnits', label: 'Cumulative net units' }
    ], { min: Math.min(0, Math.floor(Math.min(0, ...values))),
      max: Math.max(1, Math.ceil(Math.max(0, ...values))), format: signed, empty });
    const body = $('edge-buckets').tBodies[0]; body.replaceChildren();
    M.edgeBuckets(filtered).forEach(bucket => {
      const tr = body.insertRow();
      [bucket.label, bucket.n, `${bucket.wins}–${bucket.losses}–${bucket.pushes}`, bucket.passes,
        pct(bucket.atsRate), fixed(bucket.modelMae), fixed(bucket.marketMae)].forEach(v => cell(tr, v));
    });
  }
  function render() {
    const invalidDates = $('from').value && $('through').value && $('from').value > $('through').value;
    $('through').setCustomValidity(invalidDates ? 'Choose an end date on or after the start date.' : '');
    const query = $('team').value.trim().toLowerCase();
    filtered = games.filter(g => !invalidDates && g.season === Number($('season').value) &&
      (!$('from').value || g.date >= $('from').value) && (!$('through').value || g.date <= $('through').value) &&
      ($('venue').value === 'all' || g.neutral === ($('venue').value === 'neutral')) &&
      (!query || g.home.toLowerCase().includes(query) || g.away.toLowerCase().includes(query)));
    if (loaded) $('status').textContent = invalidDates ? 'Choose an end date on or after the start date.' :
      `Archive coverage: ${games[0]?.date || '—'} to ${games.at(-1)?.date || '—'} · ${games.length.toLocaleString()} unique evaluated games${skipped ? ` · ${skipped} invalid or duplicate rows excluded` : ''}.`;
    const s = M.summarize(filtered);
    const cards = [
      ['Winner accuracy', pct(s.accuracy), `${s.wins} correct / ${s.picks} directional picks`],
      ['Mean absolute error', s.mae == null ? '—' : `${fixed(s.mae)} pts`, `${s.n} games · lower is better`],
      ['Brier score', fixed(s.brier, 3), 'Probability error · 0.250 for a 50% forecast'],
      ['Root mean squared error', s.rmse == null ? '—' : `${fixed(s.rmse)} pts`, `Home margin bias: ${s.bias > 0 ? '+' : ''}${fixed(s.bias)} pts`]
    ];
    metricCards('metrics', cards);
    renderBenchmark();
    const days = M.daily(filtered);
    chart('accuracy-chart', days, 'accuracy', 1, '%');
    chart('error-chart', days, 'mae', Math.max(5, Math.ceil(Math.max(0, ...days.map(d => d.mae)) / 5) * 5), '');
    const body = $('calibration').tBodies[0]; body.replaceChildren();
    M.calibration(filtered).forEach(b => {
      const tr = body.insertRow();
      [`${b.low}–${b.high}%${b.high === 100 ? ' (includes 100%)' : ''}`, b.n,
        pct(b.predicted), pct(b.actual), b.n ? fixed((b.actual - b.predicted) * 100) : '—'].forEach(v => cell(tr, v));
    });
    renderTable();
  }
  async function load() {
    $('refresh').disabled = true;
    $('status').textContent = 'Loading archived predictions…';
    try {
      const response = await fetch(`/archived_results.csv?t=${Date.now()}`, {
        cache: 'no-store', signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = M.prepare(M.parseCSV(await response.text()));
      const previousSeason = $('season').value;
      games = data.games; skipped = data.skipped; loaded = true;
      $('season').replaceChildren();
      [...new Set(games.map(g => g.season))].sort((a, b) => b - a).forEach(year => {
        const option = document.createElement('option'); option.value = year;
        option.textContent = `${year - 1}–${String(year).slice(-2)}`; $('season').appendChild(option);
      });
      if ([...$('season').options].some(o => o.value === previousSeason)) $('season').value = previousSeason;
      $('filters').querySelectorAll('input, select, button').forEach(el => { el.disabled = !games.length; });
      seasonDates(); page = 0; render();
      if (!games.length) $('status').textContent = 'No completed predictions are available in the archive yet.';
    } catch (error) {
      $('status').textContent = `Could not load archived results. ${loaded ? 'Previously loaded data remains visible. ' : ''}Use Refresh data to retry.`;
      console.error('Performance archive:', error);
    } finally { $('refresh').disabled = false; }
  }
  $('filters').addEventListener('submit', event => event.preventDefault());
  $('filters').addEventListener('input', event => {
    if (event.target.id === 'season') seasonDates();
    page = 0; render();
  });
  $('reset').addEventListener('click', () => {
    $('venue').value = 'all'; $('team').value = ''; seasonDates(); page = 0; render();
  });
  $('sort').addEventListener('change', () => { page = 0; renderTable(); });
  $('previous').addEventListener('click', () => { page--; renderTable(); });
  $('next').addEventListener('click', () => { page++; renderTable(); });
  $('refresh').addEventListener('click', load);
  render(); load();
})();
