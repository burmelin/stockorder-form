// Exchange (14 Dec 2026): shirts paid by card come back (card refunds 1,200 + 1,200), the
// customer takes a 1,700 pant and gets 700 cash from the drawer as a "Cash refund" pay-out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planMovements, TAG } = require('../api/_loyverse');

const STORES = new Map([['s1', 'Bicasso 1']]);
const DAY = '2026-12-14';
const DATES = new Set([DAY]);
const AT = '2026-12-14T08:07:00.000Z'; // 15:07 Bangkok
const shifts = (moves) => [{ id: 'sh1', store_id: 's1', opened_at: AT, cash_movements: moves }];
const out = (amount, comment) => ({ type: 'PAY_OUT', money_amount: amount, comment, created_at: AT });
const refunds = (list) => new Map([[`${DAY}|Bicasso 1`, list]]);

test('cash back on an exchange moves the money from bank to cash', () => {
  const [a] = planMovements(shifts([out(700, 'Cash refund')]), STORES, DATES, {}, refunds([1200, 1200]), []).actions;
  assert.equal(a.action, 'add');
  assert.equal(a.category, 'Adjustment');
  assert.equal(a.cashOut, 700);
  assert.equal(a.bankIn, 700);
  assert.match(a.note, /Exchange/);
});

test('a refund pay-out equal to one card refund still works as before', () => {
  const [a] = planMovements(shifts([out(1200, 'Cash refund')]), STORES, DATES, {}, refunds([1200, 1200]), []).actions;
  assert.equal(a.action, 'add');
  assert.match(a.note, /Refund paid from the drawer/);
});

test('cash back larger than the day\'s card refunds is left for a person to check', () => {
  const [a] = planMovements(shifts([out(3000, 'Cash refund')]), STORES, DATES, {}, refunds([1200, 1200]), []).actions;
  assert.equal(a.action, 'skip');
  assert.match(a.reason, /enter it by hand/);
});

test('two cash-back pay-outs cannot use the same card refund twice', () => {
  const { actions } = planMovements(shifts([out(700, 'Cash refund'), { ...out(2000, 'Cash refund'), created_at: '2026-12-14T09:00:00.000Z' }]),
    STORES, DATES, {}, refunds([1200, 1200]), []);
  assert.equal(actions[0].action, 'add');
  assert.equal(actions[1].action, 'skip');
});

test('cash back already entered by hand is not added again', () => {
  const hand = { row: 960, date: DAY, shop: 'Bicasso 1', customer: '', category: 'Adjustment', cashIn: 0, bankIn: 700, cashOut: 700, bankOut: 0, credit: 0, enteredBy: 'Claude', notes: 'Exchange', lvId: '' };
  const [a] = planMovements(shifts([out(700, 'Cash refund')]), STORES, DATES, {}, refunds([1200, 1200]), [hand]).actions;
  assert.equal(a.action, 'skip');
  assert.match(a.reason, /already entered by hand/);
  assert.notEqual(hand.enteredBy, TAG);
});
