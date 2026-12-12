// Audit #20 (12 Dec 2026): the money rules (which boxes each category may use) live in one file,
// finance/rules.js, used by the Finance screens and by the server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FIELDS, NEEDS_CUSTOMER } = require('../finance/rules');

test('money rules: the server files use the shared list, and the screen has a hint for every category', () => {
  for (const f of ['api/transaction.js', 'api/batch.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(src, /require\('\.\.\/finance\/rules'\)/, f);
    assert.doesNotMatch(src, /'Retail Sale': \[/, f + ' must not keep its own copy');
  }
  const app = fs.readFileSync(path.join(__dirname, '../finance/app.js'), 'utf8');
  const hints = app.slice(app.indexOf('const HINTS = {'), app.indexOf('};', app.indexOf('const HINTS = {')));
  const names = [...hints.matchAll(/^  '([^']+)':/gm)].map((m) => m[1]).filter((n) => n !== 'Credit Opening Balance');
  assert.deepEqual(names.slice().sort(), Object.keys(FIELDS).sort());
  assert.deepEqual(FIELDS['Adjustment'], ['cashIn', 'bankIn', 'cashOut', 'bankOut']);
  assert.deepEqual(NEEDS_CUSTOMER, ['Credit Sale', 'Customer Payment']);
  const html = fs.readFileSync(path.join(__dirname, '../finance/index.html'), 'utf8');
  assert.ok(html.indexOf('/finance/rules.js') > -1 && html.indexOf('/finance/rules.js') < html.indexOf('/finance/app.js'), 'rules.js loads before app.js');
});
