const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const M = require('../app/performance-metrics.js');

// A small DOM stand-in exercises the shipped rendering and filter handlers without dependencies.
class Element {
  constructor(tag = 'div') {
    this.tag = tag; this.children = []; this.attributes = {}; this.value = '';
    this.listeners = {}; this.classList = { add() {} };
  }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  setCustomValidity() {}
  addEventListener(name, handler) { this.listeners[name] = handler; }
  querySelectorAll() { return []; }
  insertRow() { return this.appendChild(new Element('tr')); }
  get options() { return this.children; }
  get firstChild() { return this.children[0]; }
}

test('dashboard renders both ATS series, negative units, range resets and empty states', async () => {
  const html = fs.readFileSync('app/performance.html', 'utf8');
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const get = id => { assert.ok(elements.has(id), `Missing HTML element: ${id}`); return elements.get(id); };
  ['results', 'calibration', 'edge-buckets'].forEach(id => { get(id).tBodies = [new Element('tbody')]; });
  get('season').value = '2027'; get('venue').value = 'all';
  const csv = 'game_id,home_team,away_team,home_score,away_score,home_team_spread,home_team_wp,game_day,closing_home_spread\n' +
    '1,Home,Away,80,70,-8,80,2026-11-10,-7\n' +
    '2,Home,Away,75,70,-8,80,2026-11-11,-7\n' +
    '3,Home,Away,80,70,-8,80,2026-11-12,\n';
  vm.runInNewContext(fs.readFileSync('app/performance.js', 'utf8'), {
    window: { PerformanceMetrics: M },
    document: { getElementById: get, createElement: tag => new Element(tag),
      createElementNS: (_, tag) => new Element(tag) },
    fetch: async () => ({ ok: true, text: async () => csv }),
    AbortSignal, console, Date
  });
  await new Promise(resolve => setImmediate(resolve));
  const svg = id => get(id).children.find(el => el.tag === 'svg');
  const lines = id => svg(id).children.filter(el => el.tag === 'polyline');
  assert.equal(lines('ats-rate-chart').length, 2);
  assert.equal(lines('ats-units-chart').length, 2);
  assert.match(svg('ats-rate-chart').attributes['aria-label'], /Cumulative ATS win rate/);
  assert.match(svg('ats-units-chart').attributes['aria-label'], /-0.1/);
  for (const id of ['ats-rate-chart', 'ats-units-chart', 'accuracy-chart', 'error-chart']) {
    assert.doesNotMatch(JSON.stringify(svg(id)), /NaN|Infinity/);
  }
  get('from').value = '2026-11-11';
  get('filters').listeners.input({ target: { id: 'from' } });
  assert.match(svg('ats-units-chart').attributes['aria-label'], /Cumulative net units: 2026-11-11, -1.0/);
  assert.match(svg('ats-rate-chart').attributes['aria-label'], /Cumulative ATS win rate: 2026-11-11, 0.0%/);
  get('team').value = 'no matching team';
  get('filters').listeners.input({ target: { id: 'team' } });
  assert.equal(svg('ats-rate-chart'), undefined);
  assert.match(get('ats-units-chart').children[0].textContent, /No ATS picks/);
});
