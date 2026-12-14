// The Office app (finance/) must load: app.js parses, and every element it looks up by id
// ($('...')) exists in finance/index.html. Catches a moved or renamed card breaking the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'finance');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');

test('finance/app.js parses', () => {
  assert.doesNotThrow(() => new Function(js));
});

test('every $(id) in app.js is in index.html', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const made = new Set([...js.matchAll(/id="([^"$]+)"/g)].map((m) => m[1]));   // built by app.js itself
  const used = [...new Set([...js.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]))];
  const missing = used.filter((id) => !ids.has(id) && !made.has(id));
  assert.deepStrictEqual(missing, []);
});

test('the five tabs are Today, Money, Stock, People, Reports', () => {
  const tabs = [...html.matchAll(/class="tab[^"]*" data-page="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span>/g)].map((m) => m[2]);
  assert.deepStrictEqual(tabs, ['Today', 'Money', 'Stock', 'People', 'Reports']);
  for (const page of ['dashboard', 'money', 'stock', 'settings', 'record', 'detail', 'commission', 'statement']) {
    assert.ok(html.includes(`id="page-${page}"`), page);
  }
});
