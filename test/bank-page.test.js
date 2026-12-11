const test = require('node:test');
const assert = require('node:assert');
const Statement = require('../finance/statement.js');

const row = (r, date, bankIn, bankOut, extra = {}) => ({ row: r, date, shop: 'Bicasso 1', category: 'Retail Sale', cashIn: 0, cashOut: 0, bankIn, bankOut, creditAmount: 0, notes: '', ...extra });

test('Bank page keeps only bank rows, oldest first, with a running balance', () => {
  const tx = [
    row(5, '2026-12-02', 0, 120, { category: 'Card Fee' }),
    row(2, '2026-12-01', 4000, 0),
    row(3, '2026-12-01', 0, 0, { cashIn: 900 }),   // cash only: not on the Bank page
    row(4, '2026-12-02', 3000, 0),
  ];
  const out = Statement.bankRows(tx);
  assert.deepStrictEqual(out.map((t) => t.row), [2, 4, 5]);
  assert.deepStrictEqual(out.map((t) => t._run), [4000, 7000, 6880]);
});

test('last running balance = Home Bank figure (all Bank In − all Bank Out)', () => {
  const tx = [row(2, '2026-11-01', 500, 0), row(3, '2026-11-30', 0, 700, { category: 'Rent' }), row(4, '2026-12-05', 1200, 30)];
  const home = tx.reduce((n, t) => n + t.bankIn - t.bankOut, 0);
  const out = Statement.bankRows(tx);
  assert.strictEqual(out[out.length - 1]._run, home);
});
