const { test } = require('node:test');
const assert = require('node:assert/strict');

test('a team link loads one chronological schedule and displays the away perspective', async t => {
  t.mock.method(console, 'warn', error => assert.fail(String(error)));
  class Element {
    constructor() {
      this.children = [];
      this.dataset = {};
      this.classList = { contains: () => false, toggle() {}, add: name => { this.className += ' ' + name; } };
      this.listeners = {};
    }
    appendChild(element) { this.children.push(element); }
    append(...children) { this.children.push(...children.map(child =>
      typeof child === 'string' ? { textContent: child, dataset: {}, children: [] } : child)); }
    querySelector() { return this.body ??= new Element(); }
    insertCell() {
      const cell = new Element();
      this.appendChild(cell);
      return cell;
    }
    replaceChildren(...children) { this.children = children; }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    setAttribute() {}
    get cells() { return this.children; }
  }
  const elements = new Map();
  const findRankTargets = element => [
    ...(element.dataset.rankTeam ? [element] : []),
    ...element.children.flatMap(findRankTargets),
  ];
  global.document = {
    documentElement: new Element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement: () => new Element(),
    querySelectorAll: () => [...elements.values()].flatMap(findRankTargets),
  };
  const { teamSheetLink } = await import('../app/team-sheet-link.js');
  const link = teamSheetLink("Texas A&M");
  assert.equal(link.textContent, 'Texas A&M');
  global.window = { location: new URL(link.href, 'https://example.test/app/') };
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    delete global.document;
    delete global.window;
  });
  global.fetch = async url => {
    if (url.startsWith('team-conferences.json')) {
      return { ok: true, json: async () => ({
        season: 2027,
        teams: { 'Texas A&M': 'SEC', Duke: 'ACC', Houston: 'SEC' },
        logos: { 'Texas A&M': 'light-logo.png' },
      }) };
    }
    if (url.startsWith('/current_rankings.csv?')) {
      return { ok: true, text: async () => (
        'Rank,Team,Total,Date\n13,Texas A&M,15,2026-12-17\n' +
        '4,Duke,25,2026-12-19\n11,Texas A&M,17.25,2026-12-19\n2,Houston,26,2026-12-19\n'
      ) };
    }
    assert.equal(url, '/team_sheets.json');
    return {
      ok: true,
      json: async () => ({
        season: 2027, as_of: '2026-12-19', ratings_date: '2026-12-19',
        games: [
          { date: '2026-12-21', home: 'Texas A&M', away: 'TBD', neutral: true,
            conference: false, status: 'Canceled' },
          { date: '2026-12-18', home: 'Duke', away: 'Texas A&M', scores: [75, 81],
            conference: true,
            prediction: { source: 'Archived', spread: -4, probabilities: [62, 38] } },
          { date: '2026-12-03', home: 'Texas A&M', away: 'Houston', scores: [66, 70],
            conference: true },
          { date: '2026-12-22', home: 'Houston', away: 'Texas A&M', status: 'Scheduled',
            conference: true, prediction: { probabilities: [30, 70] } },
          { date: '2026-12-01', home: 'Texas A&M', away: 'Non-D1 College', scores: [71, 74],
            conference: false },
          { date: '2026-12-23', home: 'Non-D1 College', away: 'Texas A&M', status: 'Scheduled',
            conference: false, prediction: { probabilities: [0, 100] } },
        ],
      }),
    };
  };
  await import('../app/team-sheet.js');
  await new Promise(resolve => setImmediate(resolve));
  const rows = elements.get('schedule-rows').children;
  assert.deepEqual(rows.map(row => row.children[0].textContent),
    ['Dec 1', 'Dec 3', 'Dec 18', 'Dec 21', 'Dec 22', 'Dec 23']);
  const [nonD1, lossRow, winRow, { children: neutral }, { children: upcoming }, futureNonD1] = rows;
  const loss = lossRow.children;
  const past = winRow.children;
  assert.deepEqual(past.map(cell => cell.dataset.stat),
    ['Date (ET)', 'Opponent', 'Result / tipoff', 'Win probability', 'Spread']);
  const matchup = cell => {
    const [site, opponent] = cell.children[0].children;
    return [site.textContent, ...opponent.children.map(item => item.textContent).filter(text => text?.trim())];
  };
  assert.deepEqual(matchup(past[1]), ['@', 'Duke', '#4']);
  assert.deepEqual(matchup(loss[1]), ['vs.', 'Houston', '#2']);
  assert.deepEqual(matchup(neutral[1]), ['(N)', 'TBD']);
  assert.equal(nonD1.cells[2].textContent, 'L 71–74');
  assert.equal(futureNonD1.cells[3].textContent, '100.0%');
  assert.equal(lossRow.className, 'stat-table-row team-game-loss');
  assert.equal(winRow.className, 'stat-table-row team-game-win');
  assert.equal(past[2].className, 'team-result');
  assert.equal(loss[1].children[1].textContent, 'Conf. 0–1');
  assert.equal(past[1].children[1].textContent, 'Conf. 1–1');
  assert.equal(upcoming[1].children[1].textContent, 'Conference');
  assert.deepEqual(past.slice(2).map(cell => cell.textContent),
    ['W 81–75', '38.0%', '+4.0']);
  assert.deepEqual(neutral.slice(2).map(cell => cell.textContent), ['Canceled', '—', '—']);
  assert.equal(elements.get('team-overall-record').textContent, '1–1');
  assert.equal(elements.get('team-conference-record').textContent, '1–1');
  assert.equal(elements.get('team-rank').textContent, '#11');
  assert.equal(elements.get('team-rank-change').textContent, '↑2');
  assert.equal(elements.get('team-rank-change').className, 'change-up');
  const conferenceRows = elements.get('team-conference-rankings').body.children;
  assert.deepEqual(conferenceRows.map(row => row.cells[1].children[0].textContent), ['Houston', 'Texas A&M']);
  assert.equal(conferenceRows[1].cells[2].textContent, '17.25');
  assert.match(conferenceRows[1].className, /conference-current-team/);
  assert.equal(elements.get('team-logo').src, 'light-logo.png');
  elements.get('team-logo').listeners.load();
  assert.equal(elements.get('team-logo').hidden, false);
  assert.equal(elements.get('projected-overall').textContent, '2–1');
  assert.equal(elements.get('projected-conference').textContent, '2–1');
  assert.equal(elements.get('undefeated-overall').textContent, '0%');
  assert.equal(elements.get('undefeated-conference').textContent, '0%');
  assert.equal(elements.get('winless-overall').textContent, '0%');
  assert.equal(elements.get('projection-coverage').textContent, '');
});

test('record projections use completed results and multiply remaining probabilities', async () => {
  const { recordProjection, formatChance } = await import('../app/team-projections.js');
  const future = [
    { home: 'Duke', away: 'Virginia', prediction: { probabilities: [80, 20] } },
    { home: 'Clemson', away: 'Duke', prediction: { probabilities: [25, 75] } },
  ];
  const projected = recordProjection(future, 'Duke');
  assert.deepEqual(projected.projected, [2, 0]);
  assert.equal(formatChance(projected.undefeated), '60%');
  assert.equal(formatChance(projected.winless), '5%');

  const result = { home: 'Duke', away: 'NC State', scores: [80, 60],
    prediction: { probabilities: [10, 90] } };
  assert.deepEqual(recordProjection([result, ...future], 'Duke').projected, [3, 0]);
  assert.equal(recordProjection([result, ...future], 'Duke').winless, 0);
  assert.equal(recordProjection(future, 'Duke', 1).undefeated, null);
  assert.equal(recordProjection([], 'Duke').undefeated, null);
  assert.equal(formatChance(0.000001), '<0.01%');
});

test('conference rankings use unweighted averages and sort each conference by Total', async () => {
  const { rankConferences } = await import('../app/conference-rankings.js');
  const rows = [
    { team: 'Duke', total: '27.14' },
    { team: 'Houston', total: '25.12' },
    { team: 'NC State', total: '5.34' },
    { team: 'Virginia', total: '' },
    { team: 'Unassigned', total: '100' },
  ];
  const metadata = { season: 2027, teams: { Duke: 'ACC', Houston: 'Big 12', 'NC State': 'ACC', Virginia: 'ACC' } };
  const conferences = rankConferences(rows, metadata, '2026-12-19');
  assert.deepEqual(conferences.map(({ name, average }) => [name, average.toFixed(2)]),
    [['Big 12', '25.12'], ['ACC', '16.24']]);
  assert.deepEqual(conferences[1].members.map(({ team }) => team), ['Duke', 'NC State']);
  assert.deepEqual(rankConferences(rows, metadata, '2026-03-19'), []);
});
