// Audit problems 2 and 6 (12 Dec 2026): a Loyverse row edited or deleted in Finance must not
// come back on the next import, and hand-typed pay-outs are matched by amount.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planSync, planMovements, planCounts, planFees, payoutClash, dropDeleted, deletedEntry, deletedKeys, isImported, TAG } = require('../api/_loyverse');

const STORES = new Map([['s1', 'Bicasso 1']]);
const DAY = '2026-12-10';
const DATES = new Set([DAY]);
const AT = '2026-12-10T05:00:00.000Z'; // 12:00 Bangkok
const AT2 = '2026-12-10T08:30:00.000Z'; // 15:30 Bangkok
const out = (amount, comment, at = AT) => ({ type: 'PAY_OUT', money_amount: amount, comment, created_at: at });
const shifts = (moves) => [{ id: 'sh1', store_id: 's1', opened_at: AT, cash_movements: moves }];
const row = (o) => ({ row: 100, date: DAY, shop: 'Bicasso 1', customer: '', category: 'Other Expense', cashIn: 0, bankIn: 0, cashOut: 0, bankOut: 0, credit: 0, enteredBy: TAG, notes: '', lvId: '', ...o });
const asRow = (a, i, extra = {}) => row({ row: 200 + i, category: a.category, cashIn: a.cashIn || 0, cashOut: a.cashOut || 0, bankOut: a.bankOut || 0, notes: a.note, lvId: a.lvId, ...extra });

test('every imported row carries a Loyverse mark; same-minute twins get different marks', () => {
  const { actions } = planMovements(shifts([out(100, 'Water'), out(100, 'Water')]), STORES, DATES, {}, new Map(), []);
  assert.equal(actions.length, 2);
  assert.ok(actions.every((a) => a.lvId && a.action === 'add'));
  assert.notEqual(actions[0].lvId, actions[1].lvId);
});

test('a pay-out edited in Finance (note, amount and category changed) is kept, not added again', () => {
  const moves = shifts([out(14000, 'Sandeep')]);
  const [first] = planMovements(moves, STORES, DATES, {}, new Map(), []).actions;
  // the edit saves Entered By "App" and a new note; column O keeps the mark
  const edited = asRow(first, 0, { enteredBy: 'App', category: 'Salary', cashOut: 13000, notes: 'Sandeep Salary Nov' });
  const [again] = planMovements(moves, STORES, DATES, {}, new Map(), [edited]).actions;
  assert.equal(again.action, 'skip');
  assert.equal(again.kept, true);
  assert.equal(again.row, 200);
  assert.match(again.reason, /changed in Finance/);
});

test('a sales row edited in Finance, even moved to another date, is kept', () => {
  const total = { date: DAY, shop: 'Bicasso 1', cash: 800, bank: 500, credit: 0, account: null, receipts: 3, refunds: 0 };
  const [first] = planSync([total], [], DAY);
  assert.equal(first.lvId, 'S|2026-12-10|Bicasso 1');
  const edited = row({ category: 'Retail Sale', date: '2026-12-09', cashIn: 700, bankIn: 500, enteredBy: 'App', lvId: first.lvId });
  const [p] = planSync([total], [edited], DAY);
  assert.equal(p.action, 'skip');
  assert.equal(p.kept, true);
});

test('cash counts and card fees edited in Finance are kept', () => {
  const sh = [{ id: 'X', store_id: 's1', pos_device_id: 'D', opened_at: AT, closed_at: AT2, starting_cash: 0, expected_cash: 1000, actual_cash: 990 }];
  const [c] = planCounts(sh, (s) => STORES.get(s.store_id), DATES, [], 'Asia/Bangkok', DAY);
  assert.equal(c.action, 'add');
  const cEdited = asRow(c, 0, { enteredBy: 'App', notes: 'short, staff paid it back' });
  assert.equal(planCounts(sh, (s) => STORES.get(s.store_id), DATES, [cEdited], 'Asia/Bangkok', DAY)[0].kept, true);

  const t = { date: DAY, shop: 'Bicasso 1', cash: 0, bank: 1000, card: 1000, credit: 0, account: null };
  const [f] = planFees([t], [], 2.89);
  const fEdited = asRow(f, 1, { enteredBy: 'App', bankOut: 25, notes: 'real fee' });
  const [again] = planFees([t], [fEdited], 2.89);
  assert.equal(again.action, 'skip');
  assert.equal(again.kept, true);
});

test('a Loyverse row deleted in Finance does not come back', () => {
  const moves = shifts([out(300, 'Taxi')]);
  const [first] = planMovements(moves, STORES, DATES, {}, new Map(), []).actions;
  // with a mark
  const entry = deletedEntry(asRow(first, 0));
  const plan = dropDeleted(planMovements(moves, STORES, DATES, {}, new Map(), []).actions, deletedKeys([entry]));
  assert.equal(plan[0].action, 'skip');
  assert.match(plan[0].reason, /deleted in Finance/);
  // an older row without a mark: its day/shop/note key is remembered instead
  const old = deletedEntry(asRow(first, 0, { lvId: '' }));
  const plan2 = dropDeleted(planMovements(moves, STORES, DATES, {}, new Map(), []).actions, deletedKeys([old]));
  assert.equal(plan2[0].action, 'skip');
  // a row typed by hand is not remembered (it never came from Loyverse)
  assert.equal(deletedEntry(row({ enteredBy: 'App' })), null);
});

test('a hand-typed pay-out matches the Loyverse pay-out of the same amount; the others are still added', () => {
  const moves = shifts([out(19000, 'Collected by Sonu'), out(300, 'Taxi', AT2)]);
  const hand = row({ row: 935, enteredBy: 'App', category: 'Collection (to Palladium)', cashOut: 19000, notes: 'collection' });
  const acts = planMovements(moves, STORES, DATES, {}, new Map(), [hand]).actions;
  assert.deepEqual(acts.map((a) => [a.cashOut, a.action, a.row]), [[19000, 'skip', 935], [300, 'add', undefined]]);
});

test('a hand-typed pay-out with a different amount holds the day back for a check', () => {
  // the owner typed one 500 row for the day's 200 + 300 pay-outs
  const moves = shifts([out(200, 'Water'), out(300, 'Taxi', AT2)]);
  const hand = row({ row: 940, enteredBy: 'App', cashOut: 500, notes: 'expenses' });
  const acts = planMovements(moves, STORES, DATES, {}, new Map(), [hand]).actions;
  assert.deepEqual(acts.map((a) => a.action), ['skip', 'skip']);
  assert.ok(acts.every((a) => /different amount/.test(a.reason)));
});

test('an edited Loyverse row still counts as imported (not as typed by hand)', () => {
  const edited = row({ enteredBy: 'App', lvId: 'M|x|PAYOUT|300', cashOut: 300 });
  assert.equal(isImported(edited), true);
  assert.match(payoutClash([edited], [{ category: 'Other Expense', shop: 'Bicasso 1', date: DAY, cashOut: 300 }]), /Save your entries anyway/);
  // and it does not hold back the other pay-outs of the day
  const acts = planMovements(shifts([out(200, 'Water', AT2)]), STORES, DATES, {}, new Map(), [edited]).actions;
  assert.equal(acts[0].action, 'add');
});

// Audit problem 5: a Loyverse row written before the mark existed, edited in Finance before an
// import had marked it. The edit now writes a mark (markForEdit) so the import still finds it.
const { markForEdit, legacyKeyOf } = require('../api/_loyverse');

test('markForEdit: unmarked Loyverse rows get a mark; marked or hand-typed rows get none', () => {
  assert.equal(markForEdit(row({ category: 'Retail Sale' })), 'S|2026-12-10|Bicasso 1');
  assert.equal(markForEdit(row({ category: 'Card Fee' })), 'F|2026-12-10|Bicasso 1');
  assert.equal(markForEdit(row({ notes: 'Water · 12:00' })), 'L|2026-12-10|Bicasso 1|Water · 12:00');
  assert.equal(markForEdit(row({ lvId: 'M|x' })), null);
  assert.equal(markForEdit(row({ enteredBy: 'App' })), null);
});

test('an old unmarked pay-out edited in Finance is kept, not added again', () => {
  const moves = shifts([out(14000, 'Sandeep')]);
  const [first] = planMovements(moves, STORES, DATES, {}, new Map(), []).actions;
  const old = asRow(first, 0, { lvId: '' });                    // written before the mark existed
  const mark = markForEdit(old);
  assert.equal(mark, legacyKeyOf(old));
  // the edit: new note, new amount, Entered By "App", column O = the old key
  const edited = { ...old, enteredBy: 'App', notes: 'Sandeep Salary Nov', cashOut: 13000, lvId: mark };
  const [again] = planMovements(moves, STORES, DATES, {}, new Map(), [edited]).actions;
  assert.equal(again.action, 'skip');
  assert.equal(again.kept, true);
  assert.equal(again.row, 200);
  // without the mark (the old behaviour) it would have been added a second time
  const [before] = planMovements(moves, STORES, DATES, {}, new Map(), [{ ...edited, lvId: '' }]).actions;
  assert.notEqual(before.action, 'unchanged');
});

test('an old unmarked cash count edited in Finance is kept', () => {
  const sh = [{ id: 'X', store_id: 's1', pos_device_id: 'D', opened_at: AT, closed_at: AT2, starting_cash: 0, expected_cash: 1000, actual_cash: 990 }];
  const [c] = planCounts(sh, (s) => STORES.get(s.store_id), DATES, [], 'Asia/Bangkok', DAY);
  const old = asRow(c, 0, { lvId: '' });
  const edited = { ...old, enteredBy: 'App', notes: 'short, staff paid it back', lvId: markForEdit(old) };
  const [p] = planCounts(sh, (s) => STORES.get(s.store_id), DATES, [edited], 'Asia/Bangkok', DAY);
  assert.equal(p.kept, true);
  assert.equal(p.row, 200);
});
