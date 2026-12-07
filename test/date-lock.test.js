// Entries older than 5 days are locked (owner's rule, 5 Dec 2026).
const test = require('node:test');
const assert = require('node:assert/strict');
delete process.env.GOOGLE_PRIVATE_KEY;   // sample mode: no Google calls
const { oldestAllowed, dateLockError, thaiToday } = require('../api/_datelock');
const transaction = require('../api/transaction');
const batch = require('../api/batch');

const call = (handler, method, body) => new Promise((resolve) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(d) { resolve({ code: this.code, body: d }); return this; } };
  handler({ method, body, headers: {} }, res);
});
const daysAgo = (n) => { const t = new Date(thaiToday() + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };

test('on 5 Dec the oldest date allowed is 30 Nov', () => {
  assert.equal(oldestAllowed('2026-12-05'), '2026-11-30');
  assert.equal(oldestAllowed('2026-03-02'), '2026-02-25');
  assert.equal(dateLockError('2026-11-30', 'Entries', '2026-12-05'), null);
  assert.equal(dateLockError('2026-12-05', 'Entries', '2026-12-05'), null);
  assert.match(dateLockError('2026-11-29', 'Entries', '2026-12-05'), /before 30 Nov 2026 are locked.*29 Nov 2026 is too old/);
});

const rent = (date) => ({ category: 'Rent', shop: 'Bicasso 1', date, bankOut: 8000 });

test('a new entry 5 days back is saved, 6 days back is refused', async () => {
  assert.equal((await call(transaction, 'POST', rent(daysAgo(5)))).code, 200);
  const r = await call(transaction, 'POST', rent(daysAgo(6)));
  assert.equal(r.code, 400);
  assert.match(r.body.error, /locked/);
});

test('the day sheet refuses old rows', async () => {
  assert.equal((await call(batch, 'POST', { rows: [rent(daysAgo(0))] })).code, 200);
  const r = await call(batch, 'POST', { rows: [rent(daysAgo(0)), rent(daysAgo(9))] });
  assert.equal(r.code, 400);
  assert.match(r.body.error, /locked/);
});

test('an old entry cannot be changed, moved back, or deleted', async () => {
  const original = { ...rent(daysAgo(10)), customer: '', cashIn: 0, bankIn: 0, cashOut: 0, creditAmount: 0 };
  assert.equal((await call(transaction, 'PUT', { ...rent(daysAgo(1)), row: 10, original })).code, 400);
  assert.equal((await call(transaction, 'DELETE', { row: 10, original })).code, 400);
  const recent = { ...original, date: daysAgo(1) };
  assert.equal((await call(transaction, 'PUT', { ...rent(daysAgo(8)), row: 10, original: recent })).code, 400);
  assert.equal((await call(transaction, 'PUT', { ...rent(daysAgo(2)), row: 10, original: recent })).code, 200);
  assert.equal((await call(transaction, 'DELETE', { row: 10, original: recent })).code, 200);
});
