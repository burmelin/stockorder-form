// Salary advances: who an advance belongs to, what they owe, and the pay after a deduction.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nameInNote, staffNamesFromRows, advancesFor, salariesFromRows, deductionsFromRows } = require('../api/_advances');
const { planMovements } = require('../api/_loyverse');

const NAMES = ['Kumar Giri', 'Sunil GTM', 'Pyone Cho', 'Bharati'];
const adv = (row, date, notes, cashOut, a = {}) => ({ row, date, shop: a.shop || 'Bicasso 1', category: a.category || 'Salary', cashOut, bankOut: a.bankOut || 0, notes });

test('advances: the note names the person by full or first name', () => {
  assert.equal(nameInNote('Kumar Advance · 14:10', NAMES), 'Kumar Giri');
  assert.equal(nameInNote('advance sunil', NAMES), 'Sunil GTM');
  assert.equal(nameInNote('Pyone Cho advance', NAMES), 'Pyone Cho');
  assert.equal(nameInNote('advance', NAMES), '');
  // two people called Kumar: the first name alone is not enough
  assert.equal(nameInNote('Kumar advance', ['Kumar Giri', 'Kumar Rai']), '');
  assert.equal(nameInNote('Kumar Rai advance', ['Kumar Giri', 'Kumar Rai']), 'Kumar Rai');
});

test('advances: owed carries over, the deduction is what the owner typed', () => {
  const rows = [
    adv(10, '2026-10-05', 'Kumar Advance · 12:00', 3000),
    adv(11, '2026-10-20', 'Kumar advance', 0, { shop: 'Palladium', bankOut: 2000 }),
    adv(12, '2026-11-03', 'Kumar Advance · 18:30', 1000),
    adv(13, '2026-11-04', 'Salary Kumar', 9000),                       // a salary, not an advance
    adv(14, '2026-11-06', 'advance', 500, { shop: 'Nana' }),           // nobody named
    adv(15, '2026-12-01', 'Kumar advance', 700),                       // after the month
    adv(16, '2026-11-07', 'Sunil advance', 400, { category: 'Other Expense' }),
  ];
  const salaries = salariesFromRows([['Kumar Giri', '15,000'], ['Sunil GTM', 12000]]);
  const deductions = deductionsFromRows([['2026-10', 'Kumar Giri', 4000], ['2026-11', 'Kumar Giri', 1500], ['bad', 'x', 1]]);

  const nov = advancesFor(rows, NAMES, salaries, deductions, '2026-11', '');
  const k = nov.staff.find((s) => s.name === 'Kumar Giri');
  // 3000 + 2000 + 1000 taken, 4000 taken off in October
  assert.deepEqual([k.salary, k.taken, k.owes, k.took, k.cut, k.owesAfter], [15000, 1000, 2000, 0, 0, 2000]);   // the 4 Nov salary is October's pay
  // every advance behind the total is listed, this month's marked
  assert.deepEqual(k.items.map((i) => [i.row, i.thisMonth]), [[10, false], [11, false], [12, true]]);
  assert.equal(k.earlierCuts, 4000);
  assert.deepEqual(nov.unmatched.map((u) => u.row), [14]);
  const s = nov.staff.find((x) => x.name === 'Sunil GTM');
  assert.deepEqual([s.salary, s.owes, s.took], [12000, 0, 0]);

  const oct = advancesFor(rows, NAMES, salaries, deductions, '2026-10', '');
  const ko = oct.staff.find((x) => x.name === 'Kumar Giri');
  assert.deepEqual([ko.taken, ko.owes], [5000, 5000]);
});

test('advances: a Loyverse pay-out noted "Kumar Advance" is booked as Salary', () => {
  const AT = '2026-11-09T07:00:00Z';
  const shifts = [{ store_id: 's1', opened_at: AT, cash_movements: [{ type: 'PAY_OUT', money_amount: 2000, comment: 'Kumar Advance', created_at: AT }] }];
  const [a] = planMovements(shifts, new Map([['s1', 'Bicasso 1']]), new Set(['2026-11-09']), {}, new Map(), []).actions;
  assert.equal(a.category, 'Salary');
  assert.equal(a.cashOut, 2000);
  assert.match(a.note, /^Kumar Advance · /);
});

test('advances: every staff member is listed, Palladium too', () => {
  const rows = [['ID', 'Name', 'Works at'], ['E1', 'Kumar  Giri', 'Bicasso 1'], ['E2', 'Aung', 'Palladium'], ['E3', '', 'Nana'], ['E4', 'Kumar Giri', 'Bicasso 2']];
  assert.deepEqual(staffNamesFromRows(rows), ['Kumar Giri', 'Aung']);
  assert.deepEqual(staffNamesFromRows([['ID']]), []);
});

test('advances: only advances from the start day count', () => {
  const rows = [adv(1, '2026-07-20', 'Kumar Salary Advanced', 2000), adv(2, '2026-11-10', 'Kumar advance', 5000)];
  const all = advancesFor(rows, NAMES, {}, [], '2026-11', '').staff.find((x) => x.name === 'Kumar Giri');
  const fromNov = advancesFor(rows, NAMES, {}, [], '2026-11', '2026-11-01').staff.find((x) => x.name === 'Kumar Giri');
  assert.equal(all.owes, 7000);
  assert.deepEqual([fromNov.owes, fromNov.items.length], [5000, 1]);
});

test('advances: a name that could be two people waits for the owner to pick', () => {
  const names = ['Kumar Giri', 'Sub Kumar', 'Sunil', 'Sunil GTM'];
  assert.equal(nameInNote('Kumar advance', names), '');
  assert.equal(nameInNote('Sib Kumar November Advance', names), '');
  assert.equal(nameInNote('Sub Kumar advance', names), 'Sub Kumar');
  assert.equal(nameInNote('Kumar Giri advance', names), 'Kumar Giri');
  assert.equal(nameInNote('Sunil advance', names), '');
  assert.equal(nameInNote('Sunil GTM advance', names), 'Sunil GTM');
  const { advanceKey, ownersFromRows, openingsFromRows } = require('../api/_advances');
  const rows = [adv(640, '2026-11-07', 'Sib Kumar November Advance · 21:14', 2000, { shop: 'Nana' }), adv(660, '2026-11-10', 'Kumar advance · 21:01', 5000, { shop: 'Bicasso 2' })];
  const before = advancesFor(rows, names, {}, [], '2026-11');
  assert.deepEqual(before.unmatched.map((u) => u.row), [640, 660]);
  const owners = ownersFromRows([[advanceKey(rows[0]), 'Sub Kumar'], [advanceKey(rows[1]), 'Kumar Giri']]);
  const openings = openingsFromRows([['2026-10-15', 'Kumar Giri', '1,000', 'October advance'], ['', '', 5]]);
  const after = advancesFor(rows, names, {}, [], '2026-11', '2026-11-01', { owners, openings });
  assert.equal(after.unmatched.length, 0);
  assert.equal(after.staff.find((p) => p.name === 'Sub Kumar').owes, 2000);
  const k = after.staff.find((p) => p.name === 'Kumar Giri');
  assert.equal(k.owes, 6000);
  assert.ok(k.items.some((i) => i.earlier && i.amount === 1000));
});

test('salary: pay-outs on the 1st to the 5th count for last month', () => {
  const { salaryMonth, monthOver } = require('../api/_advances');
  assert.equal(salaryMonth('2026-12-01'), '2026-11');
  assert.equal(salaryMonth('2026-01-05'), '2025-12');
  assert.equal(salaryMonth('2026-11-29'), '2026-11');
  assert.equal(salaryMonth('2026-12-06'), '2026-12');
  assert.equal(monthOver('2026-11', '2026-12-05'), false);
  assert.equal(monthOver('2026-11', '2026-12-06'), true);
  assert.equal(monthOver('2026-12', ''), false);
});

test('salary: "Name Salary" pay-outs are what they took; unclear ones wait for a pick', () => {
  const { advanceKey, ownersFromRows } = require('../api/_advances');
  const names = ['Kumar Giri', 'Sunil', 'Sunil GTM', 'Phyoe'];
  const rows = [
    adv(1, '2026-12-10', 'Kumar advance · 21:01', 5000),
    adv(2, '2026-12-29', 'Kumar salary · 20:41', 12000),
    adv(3, '2027-01-02', 'Kumar Giri Salary', 3000),           // still December pay
    adv(4, '2027-01-08', 'Kumar salary', 9999),                // January pay: not counted
    adv(5, '2026-12-30', 'Sunil salary · 21:16', 16000),       // two Sunils
    adv(6, '2026-12-30', 'Sonu Salary', 22000, { shop: 'Palladium' }),
    adv(7, '2026-12-30', 'Commission 2 person', 900, { category: 'Commission' }),
  ];
  const r = advancesFor(rows, names, { 'Kumar Giri': 17000 }, [], '2026-12', '2026-11-01', { today: '2026-12-20' });
  const k = r.staff.find((p) => p.name === 'Kumar Giri');
  assert.deepEqual([k.took, k.salaryItems.map((i) => i.row), k.owes, k.cut], [15000, [2, 3], 5000, 0]);
  assert.equal(r.monthOver, false);
  assert.deepEqual(r.unmatchedSalary.map((u) => u.row), [5, 6]);
  const owners = ownersFromRows([[advanceKey(rows[4]), 'Sunil GTM'], [advanceKey(rows[5]), '-']]);
  const r2 = advancesFor(rows, names, {}, [], '2026-12', '2026-11-01', { owners });
  assert.equal(r2.unmatchedSalary.length, 0);
  assert.equal(r2.staff.find((p) => p.name === 'Sunil GTM').took, 16000);
});

test('payback: taking less salary while owing an advance pays it back once the month is over', () => {
  const rows = [
    adv(1, '2026-11-10', 'Kumar advance', 5000),
    adv(2, '2026-11-25', 'Kumar advance', 5000),
    adv(3, '2026-11-29', 'Kumar salary', 17000),               // November: before paybacks start
    adv(4, '2026-12-30', 'Kumar salary', 15000),               // should get 19000: 4000 back
    adv(5, '2027-01-30', 'Kumar salary', 10000),               // should get 18000, owes 6000
    adv(6, '2026-12-30', 'Phyoe salary', 15000),               // takes more than she should
  ];
  const salaries = { 'Kumar Giri': 17000, Phyoe: 12000 };
  const commissions = { '2026-12': { 'Kumar Giri': 2000 }, '2027-01': { 'Kumar Giri': 1000 } };
  const names = ['Kumar Giri', 'Phyoe'];
  const nov = advancesFor(rows, names, salaries, [], '2026-11', '2026-11-01', { commissions, today: '2026-12-20' });
  assert.deepEqual(['owes', 'took', 'cut'].map((f) => nov.staff[0][f]), [10000, 17000, 0]);
  // December still running: nothing counted yet
  const decRunning = advancesFor(rows, names, salaries, [], '2026-12', '2026-11-01', { commissions, today: '2027-01-03' });
  assert.deepEqual(['owes', 'took', 'cut'].map((f) => decRunning.staff[0][f]), [10000, 15000, 0]);
  const dec = advancesFor(rows, names, salaries, [], '2026-12', '2026-11-01', { commissions, today: '2027-01-06' });
  assert.deepEqual(['owes', 'took', 'cut', 'owesAfter'].map((f) => dec.staff[0][f]), [10000, 15000, 4000, 6000]);
  assert.deepEqual([dec.staff[1].took, dec.staff[1].cut], [15000, 0]);
  // January: December's 4000 is already off; 8000 less but only 6000 owed
  const jan = advancesFor(rows, names, salaries, [], '2027-01', '2026-11-01', { commissions, today: '2027-02-10' });
  assert.deepEqual(['earlierCuts', 'owes', 'cut', 'owesAfter'].map((f) => jan.staff[0][f]), [4000, 6000, 6000, 0]);
});

test('commission per person matches the Staff cards (days off over 2 cost 1/30)', () => {
  const { commissionByPerson } = require('../api/_commission');
  const sale = (date, shop, cash) => ({ date, shop, category: 'Retail Sale', cashIn: cash, bankIn: 0, credit: 0 });
  const rows = [sale('2026-12-03', 'Bicasso 1', 50000), sale('2026-12-04', 'Bicasso 2', 10000), sale('2026-12-04', 'Nana', 30000)];
  const c = commissionByPerson(rows, '2026-12', { bicasso: ['A', 'B'], nana: ['C'] }, { leave: { A: 5 }, saved: { B: 1 } });
  // 3% of 60000 / 2 = 900, bonus 350 + 50 = 400 → 1300 each; A has 3 extra days off
  assert.deepEqual(c, { A: 1300 - Math.round(1300 / 30 * 3), B: 1300, C: 300 });
});

test('advances: pay taken but not typed in POS counts as taken, no cash row', () => {
  const { takenFromRows } = require('../api/_advances');
  const rows = [adv(20, '2026-11-30', 'Sunil salary · 21:16', 16000)];
  const taken = takenFromRows([['2026-11-30', 'Sunil GTM', '12,197', 'Nov commission'], ['', 'Sunil GTM', 5], ['2026-12-02', 'Nobody', 9]]);
  const nov = advancesFor(rows, NAMES, { 'Sunil GTM': 16000 }, [], '2026-11', '2026-11-01', { taken });
  const s = nov.staff.find((x) => x.name === 'Sunil GTM');
  assert.equal(s.took, 28197);
  assert.deepEqual(s.salaryItems.map((i) => [i.shop, i.amount]), [['Bicasso 1', 16000], ['not typed', 12197]]);
  const dec = advancesFor(rows, NAMES, {}, [], '2026-12', '2026-11-01', { taken });
  assert.equal(dec.staff.find((x) => x.name === 'Sunil GTM').took, 0);
});

// ---- Closing a pay month (Payday → Close) ----
const { closedFromRows } = require('../api/_advances');
const PAY = { 'Kumar Giri': 15000, 'Sunil GTM': 12000 };
const DEC_COMM = { '2026-12': { 'Kumar Giri': 3000 }, '2027-01': {} };

test('close: took more than they should get is carried into next month as owed', () => {
  const rows = [
    adv(1, '2026-12-30', 'Kumar Giri salary · 20:00', 20000),           // should get 18,000: 2,000 too much
    adv(2, '2026-12-31', 'Sunil salary · 20:00', 12000),                // right amount
  ];
  const closed = closedFromRows([['2026-12', 'Kumar Giri', 18000, 20000, '2027-01-03'], ['2026-12', 'Sunil GTM', 12000, 12000, '2027-01-03']]);
  const dec = advancesFor(rows, NAMES, PAY, [], '2026-12', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-01-03' });
  const k = dec.staff.find((s) => s.name === 'Kumar Giri');
  assert.deepEqual([k.took, k.overpaid, k.owes, k.owesAfter, k.closedShouldGet], [20000, 2000, 0, 2000, 18000]);
  assert.deepEqual(dec.closed, { closedOn: '2027-01-03' });
  assert.equal(dec.staff.find((s) => s.name === 'Sunil GTM').overpaid, 0);

  const jan = advancesFor(rows, NAMES, PAY, [], '2027-01', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-01-10' });
  const kj = jan.staff.find((s) => s.name === 'Kumar Giri');
  assert.deepEqual([kj.owes, kj.carriedIn], [2000, 2000]);
  assert.ok(kj.items.some((i) => i.carried && i.fromMonth === '2026-12' && i.amount === 2000 && i.thisMonth));
});

test('close: without closing, taking too much is not carried (as before)', () => {
  const rows = [adv(1, '2026-12-30', 'Kumar Giri salary', 20000)];
  const jan = advancesFor(rows, NAMES, PAY, [], '2027-01', '2026-11-01', { commissions: DEC_COMM, today: '2027-01-10' });
  assert.equal(jan.staff.find((s) => s.name === 'Kumar Giri').owes, 0);
});

test('close: salary taken after the closing day counts for the next month', () => {
  const rows = [
    adv(1, '2027-01-02', 'Kumar Giri salary', 18000),   // before closing: December pay
    adv(2, '2027-01-04', 'Kumar Giri salary', 5000),    // after closing on 3 Jan: January pay
  ];
  const closed = closedFromRows([['2026-12', 'Kumar Giri', 18000, 18000, '2027-01-03']]);
  const dec = advancesFor(rows, NAMES, PAY, [], '2026-12', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-01-05' });
  assert.equal(dec.staff.find((s) => s.name === 'Kumar Giri').took, 18000);
  const jan = advancesFor(rows, NAMES, PAY, [], '2027-01', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-01-05' });
  assert.equal(jan.staff.find((s) => s.name === 'Kumar Giri').took, 5000);
  // not closed: both still count for December (the 1st-5th rule)
  const open = advancesFor(rows, NAMES, PAY, [], '2026-12', '2026-11-01', { commissions: DEC_COMM, today: '2027-01-05' });
  assert.equal(open.staff.find((s) => s.name === 'Kumar Giri').took, 23000);
});

test('close: should get is kept as saved at closing, and a shortfall pays back an advance', () => {
  const rows = [
    adv(1, '2026-12-10', 'Kumar advance', 4000),
    adv(2, '2026-12-30', 'Kumar Giri salary', 15000),   // 3,000 less than the 18,000 saved
  ];
  // commission changed after closing (5,000 now): the saved 18,000 still counts
  const closed = closedFromRows([['2026-12', 'Kumar Giri', 18000, 15000, '2026-12-31']]);
  const comm = { '2026-12': { 'Kumar Giri': 5000 } };
  const dec = advancesFor(rows, NAMES, PAY, [], '2026-12', '2026-11-01', { closed, commissions: comm, today: '2026-12-31' });
  const k = dec.staff.find((s) => s.name === 'Kumar Giri');
  assert.deepEqual([k.owes, k.cut, k.overpaid, k.owesAfter], [4000, 3000, 0, 1000]);
  const jan = advancesFor(rows, NAMES, PAY, [], '2027-01', '2026-11-01', { closed, commissions: comm, today: '2027-01-10' });
  const kj = jan.staff.find((s) => s.name === 'Kumar Giri');
  assert.deepEqual([kj.owes, kj.earlierCuts], [1000, 3000]);
});

test('close: overpay carried, then paid back by taking less the month after', () => {
  const rows = [
    adv(1, '2026-12-30', 'Kumar Giri salary', 20000),   // 2,000 too much in December
    adv(2, '2027-01-30', 'Kumar Giri salary', 14000),   // January: should get 15,000, took 1,000 less
  ];
  const closed = closedFromRows([['2026-12', 'Kumar Giri', 18000, 20000, '2027-01-02'], ['2027-01', 'Kumar Giri', 15000, 14000, '2027-01-31']]);
  const jan = advancesFor(rows, NAMES, PAY, [], '2027-01', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-01-31' });
  const k = jan.staff.find((s) => s.name === 'Kumar Giri');
  assert.deepEqual([k.owes, k.cut, k.owesAfter], [2000, 1000, 1000]);
  const feb = advancesFor(rows, NAMES, PAY, [], '2027-02', '2026-11-01', { closed, commissions: DEC_COMM, today: '2027-02-10' });
  assert.equal(feb.staff.find((s) => s.name === 'Kumar Giri').owes, 1000);
});

test('close: rows from the sheet are read safely', () => {
  const c = closedFromRows([['Month', 'Name'], ['2026-12', 'Kumar Giri', '18,000', '20000', '2027-01-03'], ['2026-12', '', '', '', '2027-01-03'], ['bad', 'x', 1, 1, '2027-01-03']]);
  assert.deepEqual(c, { '2026-12': { closedOn: '2027-01-03', people: { 'Kumar Giri': { shouldGet: 18000, took: 20000 } } } });
});
