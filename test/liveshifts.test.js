const test = require('node:test');
const assert = require('node:assert');
const { buildLive, businessDay } = require('../api/_liveshifts');
const { shopFor } = require('../api/timecards');

const stores = [{ id: 'S1', name: 'Burmelin' }, { id: 'S3', name: 'BICASSO 3 Nana' }];
const devices = [{ id: 'D1', name: 'POS 1', store_id: 'S1' }, { id: 'D2', name: 'B2 POS', store_id: 'S1' }, { id: 'D3', name: 'Nana POS', store_id: 'S3' }];
const employees = [{ id: 'E1', name: 'Aye' }, { id: 'E2', name: 'Sunil Gautam' }, { id: 'E3', name: 'Sunil Khanal' }];
// Thai time = UTC + 7
const th = (d, hm) => new Date(Date.parse(`${d}T${hm}:00+07:00`)).toISOString();

test('a day runs 05:00 to 05:00 Thai time', () => {
  assert.strictEqual(businessDay(th('2026-12-11', '04:59')), '2026-12-10');
  assert.strictEqual(businessDay(th('2026-12-11', '05:00')), '2026-12-11');
});

test('tills: Burmelin / Bicasso 2 by POS, late after 10:30 at Burmelin only, still open, yesterday dropped', () => {
  const shifts = [
    { store_id: 'S1', pos_device_id: 'D1', opened_at: th('2026-12-11', '10:42'), opened_by_employee: 'E1', closed_at: null },
    { store_id: 'S1', pos_device_id: 'D2', opened_at: th('2026-12-11', '10:30'), opened_by_employee: 'E2', closed_at: th('2026-12-11', '21:35'), closed_by_employee: 'E2' },
    { store_id: 'S3', pos_device_id: 'D3', opened_at: th('2026-12-11', '14:10'), opened_by_employee: 'E3', closed_at: null },
    { store_id: 'S3', pos_device_id: 'D3', opened_at: th('2026-12-10', '13:00'), closed_at: th('2026-12-11', '00:10') },
  ];
  const r = buildLive({ stores, devices, employees, receipts: [], shifts, day: '2026-12-11', storeShop: shopFor });
  assert.deepStrictEqual(r.tills.map((t) => [t.shop, t.till, t.opened, t.openedBy, t.closed, t.late]), [
    ['Bicasso 2', 'B2 POS', '10:30', 'Sunil Gautam', '21:35', false],
    ['Burmelin', 'POS 1', '10:42', 'Aye', '', true],
    ['Nana', 'Nana POS', '14:10', 'Sunil Khanal', '', false],
  ]);
});

test('a re-opened till is not late again; a till left open since yesterday shows', () => {
  const shifts = [
    { store_id: 'S1', pos_device_id: 'D1', opened_at: th('2026-12-11', '10:00'), closed_at: th('2026-12-11', '12:00') },
    { store_id: 'S1', pos_device_id: 'D1', opened_at: th('2026-12-11', '12:05'), closed_at: null },
    { store_id: 'S3', pos_device_id: 'D3', opened_at: th('2026-12-10', '13:00'), closed_at: null },
  ];
  const r = buildLive({ stores, devices, employees, receipts: [], shifts, day: '2026-12-11', storeShop: shopFor });
  assert.deepStrictEqual(r.tills.map((t) => [t.shop, t.opened, t.late, t.fromBefore]), [
    ['Burmelin', '10:00', false, false], ['Burmelin', '12:05', false, false], ['Nana', '13:00', false, true],
  ]);
});

test('people: first and last sale today, refunds and cancelled skipped, Nana after midnight counts', () => {
  const receipts = [
    { store_id: 'S1', pos_device_id: 'D1', employee_id: 'E1', receipt_date: th('2026-12-11', '15:20') },
    { store_id: 'S1', pos_device_id: 'D1', employee_id: 'E1', receipt_date: th('2026-12-11', '10:55') },
    { store_id: 'S1', pos_device_id: 'D1', employee_id: 'E1', receipt_date: th('2026-12-11', '20:00'), receipt_type: 'REFUND' },
    { store_id: 'S1', pos_device_id: 'D2', employee_id: 'E2', receipt_date: th('2026-12-11', '09:00'), cancelled_at: 'x' },
    { store_id: 'S3', pos_device_id: 'D3', employee_id: 'E3', receipt_date: th('2026-12-12', '00:30') },
    { store_id: 'S3', pos_device_id: 'D3', employee_id: 'E3', receipt_date: th('2026-12-10', '22:00') },
  ];
  const r = buildLive({ stores, devices, employees, receipts, shifts: [], day: '2026-12-11', storeShop: shopFor });
  assert.deepStrictEqual(r.people, [
    { name: 'Aye', shop: 'Burmelin', first: '10:55', last: '15:20', sales: 2 },
    { name: 'Sunil Khanal', shop: 'Nana', first: '00:30', last: '00:30', sales: 1 },
  ]);
});
