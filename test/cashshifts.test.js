const test = require('node:test');
const assert = require('node:assert');
const { buildCash, checkRange } = require('../api/_cashshifts');
const { shopFor } = require('../api/timecards');

const stores = [{ id: 'S1', name: 'Burmelin' }, { id: 'S3', name: 'BICASSO 3 Nana' }];
const devices = [{ id: 'D1', name: 'BICASSO 1', store_id: 'S1' }, { id: 'D2', name: 'B2 POS', store_id: 'S1' }, { id: 'D3', name: 'BICASSO 3', store_id: 'S3' }];
const employees = [{ id: 'E1', name: 'Sandeep' }, { id: 'E2', name: 'Sunil Gautam' }, { id: 'E3', name: 'Sunil Khanal' }];
const th = (d, hm) => new Date(Date.parse(`${d}T${hm}:00+07:00`)).toISOString();
const shift = (o) => ({ store_id: 'S1', pos_device_id: 'D1', starting_cash: 0, cash_payments: 0, cash_refunds: 0, paid_in: 0, paid_out: 0, cash_movements: [], ...o });

test('closing and opening checks per POS, shop names, newest day first', () => {
  const shifts = [
    // 1 Dec: B1 counted 12,785 (expected 13,685 → short 900)
    shift({ opened_at: th('2026-12-01', '09:41'), closed_at: th('2026-12-01', '21:10'), opened_by_employee: 'E1', closed_by_employee: 'E1', starting_cash: 35285, expected_cash: 13685, actual_cash: 12785 }),
    // 2 Dec: B1 started with 12,785 = last count → matches; counted 7,850 vs 785 → over 7,065
    shift({ opened_at: th('2026-12-02', '10:01'), closed_at: th('2026-12-02', '21:05'), starting_cash: 12785, expected_cash: 785, actual_cash: 7850 }),
    // 3 Dec: B1 started with 785, but last count was 7,850 → 7,065 less
    shift({ opened_at: th('2026-12-03', '10:07'), closed_at: th('2026-12-03', '21:00'), starting_cash: 785, expected_cash: 4178, actual_cash: 4178 }),
    // B2 on 3 Dec, first shift seen: no opening check; paid out with a note
    shift({ pos_device_id: 'D2', opened_at: th('2026-12-03', '10:58'), closed_at: th('2026-12-03', '21:16'), opened_by_employee: 'E2', closed_by_employee: 'E2', starting_cash: 27960, cash_payments: 2150, paid_out: 80, expected_cash: 30030, actual_cash: 30030,
      cash_movements: [{ type: 'PAY_OUT', money_amount: 80, comment: 'Water', employee_id: 'E2', created_at: th('2026-12-03', '14:02') }] }),
    // Nana 3 Dec, opened 13:34, still open
    shift({ store_id: 'S3', pos_device_id: 'D3', opened_at: th('2026-12-03', '13:34'), closed_at: null, opened_by_employee: 'E3', starting_cash: 18268, expected_cash: 19868, actual_cash: 0 }),
  ];
  const r = buildCash({ stores, devices, employees, shifts, from: '2026-12-02', to: '2026-12-03', storeShop: shopFor });
  assert.deepStrictEqual(r.shifts.map((s) => [s.day, s.shop, s.pos, s.opened, s.diff, s.startDiff]), [
    ['2026-12-03', 'Bicasso 2', 'B2 POS', '10:58', 0, null],
    ['2026-12-03', 'Burmelin', 'BICASSO 1', '10:07', 0, -7065],
    ['2026-12-03', 'Nana', 'BICASSO 3', '13:34', null, null],
    ['2026-12-02', 'Burmelin', 'BICASSO 1', '10:01', 7065, 0],
  ]);
  const b2 = r.shifts[0];
  assert.deepStrictEqual(b2.moves, [{ type: 'Paid out', amount: 80, note: 'Water', by: 'Sunil Gautam', time: '14:02' }]);
  assert.strictEqual(r.shifts[2].open, true);
  assert.strictEqual(r.shifts[2].counted, null);
  assert.deepStrictEqual(r.summary, { shifts: 4, open: 1, closeOff: 1, over: 7065, short: 0, startOff: 1 });
});

test('a shift belongs to the day it opened, even if it closes after midnight', () => {
  const shifts = [shift({ store_id: 'S3', pos_device_id: 'D3', opened_at: th('2026-12-09', '13:14'), closed_at: th('2026-12-10', '00:05'), starting_cash: 100, expected_cash: 100, actual_cash: 99.5 })];
  const r = buildCash({ stores, devices, employees, shifts, from: '2026-12-10', to: '2026-12-10', storeShop: shopFor });
  assert.strictEqual(r.shifts.length, 0);
  const r2 = buildCash({ stores, devices, employees, shifts, from: '2026-12-09', to: '2026-12-09', storeShop: shopFor });
  assert.strictEqual(r2.shifts[0].closedDay, '2026-12-10');
  assert.strictEqual(r2.shifts[0].diff, -0.5);
  assert.strictEqual(r2.summary.short, -0.5);
});

test('date range checks', () => {
  assert.strictEqual(checkRange('2026-12-01', '2026-12-07'), '');
  assert.match(checkRange('2026-12-07', '2026-12-01'), /after/);
  assert.match(checkRange('2026-10-01', '2026-12-31'), /62 days/);
  assert.match(checkRange('1 Dec', '2026-12-01'), /YYYY/);
});

const { drawerCheck } = require('../api/_cashshifts');
const { planCounts, TAG } = require('../api/_loyverse');

test('Finance drawer vs last closing count, finished days before today only', () => {
  const shifts = [
    { day: '2026-12-10', shop: 'Burmelin', sheetShop: 'Bicasso 1', open: false, closedDay: '2026-12-10', closed: '21:12', counted: 34844 },
    { day: '2026-12-10', shop: 'Nana', sheetShop: 'Nana', open: false, closedDay: '2026-12-10', closed: '15:00', counted: 100 },
    { day: '2026-12-10', shop: 'Nana', sheetShop: 'Nana', open: false, closedDay: '2026-12-11', closed: '00:05', counted: 19868 },
    { day: '2026-12-11', shop: 'Nana', sheetShop: 'Nana', open: true, counted: null },
  ];
  const master = [
    { date: '2026-12-09', shop: 'Bicasso 1', cashIn: 30000, cashOut: 0 },
    { date: '2026-12-10', shop: 'Bicasso 1', cashIn: 4600, cashOut: 350 },
    { date: '2026-12-11', shop: 'Bicasso 1', cashIn: 9999, cashOut: 0 }, // after the day: not counted
    { date: '2026-12-10', shop: 'Nana', cashIn: 19868, cashOut: 0 },
  ];
  assert.deepStrictEqual(drawerCheck(master, shifts, '2026-12-11'), [
    { day: '2026-12-10', shop: 'Burmelin', finance: 34250, counted: 34844, gap: -594 },
    { day: '2026-12-10', shop: 'Nana', finance: 19868, counted: 19868, gap: 0 },
  ]);
});

test('planCounts books closing over/short and starting-cash gaps as Adjustments, from COUNT_FROM', () => {
  const stores = new Map([['S1', 'Bicasso 1']]);
  const shopOf = (s) => stores.get(s.store_id) || '';
  const sh = (o) => ({ store_id: 'S1', pos_device_id: 'D1', starting_cash: 0, expected_cash: 0, actual_cash: 0, ...o });
  const shifts = [
    sh({ opened_at: th('2026-12-10', '10:00'), closed_at: th('2026-12-10', '21:00'), starting_cash: 1000, expected_cash: 5000, actual_cash: 4990 }), // before COUNT_FROM
    sh({ opened_at: th('2026-12-11', '10:05'), closed_at: th('2026-12-11', '21:10'), starting_cash: 4900, expected_cash: 8000, actual_cash: 8050 }),
    sh({ opened_at: th('2026-12-12', '10:00'), closed_at: th('2026-12-12', '21:00'), starting_cash: 8050, expected_cash: 9000, actual_cash: 9000 }),
  ];
  const dates = new Set(['2026-12-10', '2026-12-11', '2026-12-12']);
  const plan = planCounts(shifts, shopOf, dates, [], 'Asia/Bangkok', '2026-12-11');
  assert.deepStrictEqual(plan.map((p) => [p.date, p.shop, p.category, p.cashIn || 0, p.cashOut || 0, p.action]), [
    ['2026-12-11', 'Bicasso 1', 'Adjustment', 0, 90, 'add'],
    ['2026-12-11', 'Bicasso 1', 'Adjustment', 50, 0, 'add'],
  ]);
  assert.match(plan[0].note, /Starting cash ฿4,900 is ฿90 less than the last closing count ฿4,990 · opened 10:05/);
  assert.match(plan[1].note, /Cash count over ฿50 \(counted ฿8,050, expected ฿8,000\) · closed 21:10/);
  // a re-run finds them; one corrected by hand is kept
  const existing = [
    { row: 900, date: '2026-12-11', shop: 'Bicasso 1', category: 'Adjustment', enteredBy: TAG, notes: plan[0].note, cashIn: 0, cashOut: 90 },
    { row: 901, date: '2026-12-11', shop: 'Bicasso 1', category: 'Adjustment', enteredBy: TAG, notes: plan[1].note, cashIn: 40, cashOut: 0 },
  ];
  const again = planCounts(shifts, shopOf, dates, existing, 'Asia/Bangkok', '2026-12-11');
  assert.deepStrictEqual(again.map((p) => [p.action, p.row]), [['unchanged', 900], ['skip', 901]]);
});

// Audit #21 (12 Dec 2026): Cash check names a store the way the daily import does
// (LOYVERSE_STORE_MAP first), so the two can't put the same shift under different shops.
test('cash check follows LOYVERSE_STORE_MAP like the import, before its own name guessing', () => {
  const before = process.env.LOYVERSE_STORE_MAP;
  process.env.LOYVERSE_STORE_MAP = JSON.stringify({ 'BICASSO 3 Nana': 'Nana', 'Nana Square Shop': 'Nana' });
  try {
    const st = [{ id: 'S9', name: 'Nana Square Shop' }];   // a renamed store the guessing would miss
    const sh = [shift({ store_id: 'S9', pos_device_id: 'D9', opened_at: th('2026-12-05', '13:00'), closed_at: th('2026-12-05', '23:50'), expected_cash: 100, actual_cash: 100 })];
    const r = buildCash({ stores: st, devices: [], employees, shifts: sh, from: '2026-12-05', to: '2026-12-05', storeShop: shopFor });
    assert.strictEqual(r.shifts[0].shop, 'Nana');
  } finally {
    if (before === undefined) delete process.env.LOYVERSE_STORE_MAP; else process.env.LOYVERSE_STORE_MAP = before;
  }
});
