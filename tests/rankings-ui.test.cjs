const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('rankings render linked teams and labeled stats with a working mobile sort', async () => {
  class Element {
    constructor() { this.children = []; this.style = {}; this.dataset = {}; this.listeners = {}; }
    appendChild(child) {
      this.children = this.children.filter(element => element !== child);
      this.children.push(child);
    }
    addEventListener(event, handler) { this.listeners[event] = handler; }
    setAttribute() {}
    get rows() { return this.children; }
    get cells() { return this.children; }
  }
  const table = new Element();
  const updated = new Element();
  const mobileSort = new Element();
  const sortControl = new Element();
  const csv = 'Rank,Team,W,L,Total,Date\n' +
    '9,Texas A&M,8,2,19.2,2026-12-17\n' +
    '7,Texas A&M,9,2,20.1,2026-12-18\n' +
    '8,Duke,11,3,22,2026-12-18\n';
  const result = vm.runInNewContext(fs.readFileSync('app/rankings.js', 'utf8'), {
    document: {
      createElement: () => new Element(),
      getElementById: id => ({
        csvTable: table, 'last-updated': updated,
        'rankings-sort': mobileSort, 'rankings-sort-control': sortControl,
      })[id],
    },
    fetch: async () => ({ headers: new Headers(), text: async () => csv }),
    console,
    URLSearchParams,
  });
  await result;
  const row = table.children[1].children;
  assert.equal(row[0].textContent, '7');
  assert.equal(row[1].textContent, '↑2');
  assert.equal(row[2].children[0].textContent, 'Texas A&M');
  assert.equal(row[2].children[0].href, 'team.html?team=Texas+A%26M');
  assert.deepEqual(row.map(cell => cell.dataset.stat), ['Rank', 'Change', 'Team', 'W', 'L', 'Total']);
  assert.equal(row[0].children[0].textContent, '↑2');
  assert.equal(row[3].children[0].textContent, '–2');
  assert.equal(row[3].dataset.sortValue, '9');
  assert.equal(sortControl.hidden, false);
  mobileSort.value = '3:desc';
  mobileSort.listeners.change();
  assert.equal(table.rows[1].cells[0].textContent, '8');
  mobileSort.value = '3:asc';
  mobileSort.listeners.change();
  assert.equal(table.rows[1].cells[0].textContent, '7');
});
