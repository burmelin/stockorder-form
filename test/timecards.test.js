const test = require('node:test');
const assert = require('node:assert');
const T = require('../finance/timecards');
const { mergeRows, shopFor } = require('../api/timecards');

test('reads separate date and time columns, AM/PM, quoted names, after-midnight clock-out', () => {
  const csv = '﻿Clock in date,Clock in time,Clock out date,Clock out time,Employee,Store,Total hours\n'
    + '13/11/2026,9:52 AM,13/11/2026,9:34 PM,"Aye, Thida",Bicasso 1,11.70\n'
    + '13/11/2026,12:58 PM,14/11/2026,12:05 AM,Sub Kumar,Nana,11.12\n'
    + 'Total,,,,,,22.82\n';
  const r = T.parseTimecards(csv);
  assert.strictEqual(r.dayFirst, true);
  assert.deepStrictEqual(r.cards, [
    { employee: 'Aye, Thida', store: 'Bicasso 1', inAt: '2026-11-13 09:52', outAt: '2026-11-13 21:34' },
    { employee: 'Sub Kumar', store: 'Nana', inAt: '2026-11-13 12:58', outAt: '2026-11-14 00:05' },
  ]);
  assert.deepStrictEqual([r.from, r.to, r.skipped], ['2026-11-13', '2026-11-13', 1]);
});

test('combined date-time cells, month first, out without date rolls to next day, open timecard', () => {
  const csv = 'Employee;Store;Clock in;Clock out\n'
    + 'Mon;Bicasso 2;11/13/2026 10:25;11/13/2026 21:31\n'
    + 'Sub Kumar;Nana;11/13/2026 13:00;00:20\n'
    + 'Pyone;Bicasso 2;11/14/2026 10:00;\n';
  const r = T.parseTimecards(csv);
  assert.strictEqual(r.dayFirst, false);
  assert.strictEqual(r.cards[1].outAt, '2026-11-14 00:20');
  assert.strictEqual(r.cards[2].outAt, '');
  assert.deepStrictEqual([r.from, r.to], ['2026-11-13', '2026-11-14']);
});

test('month names and Buddhist years', () => {
  const r = T.parseTimecards('Date,Employee,Store,Clock in,Clock out\n"Nov 12, 2026",Aye,Bicasso 1,10:01,21:30\n12 พ.ย.,x,y,,\n');
  assert.strictEqual(r.cards[0].inAt, '2026-11-12 10:01');
  const b = T.parseTimecards('Date,Employee,Clock in,Clock out\n12/11/2569,Aye,10:01,21:30\n');
  assert.strictEqual(b.cards[0].inAt, '2026-11-12 10:01');
});

test('not a timecards file', () => {
  assert.ok(T.parseTimecards('Date,Gross sales\n1/1/2026,100').error);
});

test('report: late, early, totals, after-midnight belongs to the evening', () => {
  const cards = [
    { employee: 'Aye', shop: 'Bicasso 1', inAt: '2026-11-13 10:25', outAt: '2026-11-13 21:00' },
    { employee: 'Sub Kumar', shop: 'Nana', inAt: '2026-11-13 12:58', outAt: '2026-11-14 00:05' },
    { employee: 'Aye', shop: 'Bicasso 1', inAt: '2026-11-14 09:55', outAt: '' },
  ];
  const r = T.build(cards, '2026-11-13', '2026-11-14');
  assert.deepStrictEqual(r.days.map((d) => d.date), ['2026-11-14', '2026-11-13']);
  const d13 = r.days[1].lines;
  assert.deepStrictEqual([d13[0].late, d13[0].early, d13[0].hours], [25, 30, 10.58]);
  assert.deepStrictEqual([d13[1].in, d13[1].out, d13[1].late, d13[1].early], ['12:58', '00:05 (next day)', 0, 0]);
  const aye = r.totals.find((p) => p.employee === 'Aye');
  assert.deepStrictEqual([aye.days, aye.late, aye.early, aye.open], [2, 1, 1, 1]);
});

test('uploading an overlapping week replaces those days instead of adding twice', () => {
  const week1 = [{ employee: 'Aye', store: 'Bicasso 1', inAt: '2026-11-06 10:00', outAt: '2026-11-06 21:30' },
    { employee: 'Aye', store: 'Bicasso 1', inAt: '2026-11-12 10:00', outAt: '2026-11-12 21:30' }];
  let rows = mergeRows([], '2026-11-06', '2026-11-12', week1, '2026-11-13');
  assert.strictEqual(rows.length, 3);
  const week2 = [{ employee: 'Aye', store: 'Bicasso 1', inAt: '2026-11-12 10:05', outAt: '2026-11-12 21:30' },
    { employee: 'Aye', store: 'Bicasso 1', inAt: '2026-11-13 10:00', outAt: '2026-11-13 21:30' }];
  rows = mergeRows(rows, '2026-11-12', '2026-11-13', week2, '2026-11-14');
  assert.deepStrictEqual(rows.slice(1).map((r) => r[3]), ['2026-11-06 10:00', '2026-11-12 10:05', '2026-11-13 10:00']);
  assert.deepStrictEqual(rows[0], ['Day', 'Employee', 'Shop', 'Clock in', 'Clock out', 'Hours', 'Loyverse store', 'Uploaded']);
  assert.strictEqual(rows[1][5], 11.5);
});

test('an old shift never clocked out does not wipe the weeks before the new file', () => {
  // saved: 1-7 Dec; new file: 8 Dec plus an 18 Nov card still "Open" (as on 14 Dec 2026)
  const early = [{ employee: 'Sandeep', store: 'Burmelin', inAt: '2026-12-01 10:45', outAt: '2026-12-01 21:30' },
    { employee: 'Kumar Giri', store: 'Burmelin', inAt: '2026-12-05 11:00', outAt: '2026-12-05 21:30' }];
  let rows = mergeRows([], '2026-12-01', '2026-12-07', early, '2026-12-08');
  const file = [{ employee: 'Kumar Giri', store: 'BICASSO 2 Terminal 21', inAt: '2026-11-18 10:46', outAt: 'Open' },
    { employee: 'Sandeep', store: 'Burmelin', inAt: '2026-12-08 10:38', outAt: '2026-12-08 21:19' }];
  rows = mergeRows(rows, '2026-11-18', '2026-12-08', file, '2026-12-14');
  assert.deepStrictEqual(rows.slice(1).map((r) => r[0]), ['2026-11-18', '2026-12-01', '2026-12-05', '2026-12-08']);
  // the late days table then counts the whole month
  const cards = rows.slice(1).map((r) => ({ day: r[0], employee: r[1], shop: r[2], inAt: r[3], outAt: r[4] }));
  const dec = T.lateDays(cards, '2026-12-14').months['2026-12'];
  assert.deepStrictEqual(dec.map((p) => [p.employee, p.used]), [['Kumar Giri', 1], ['Sandeep', 2]]);
});

test('store names map to shops', () => {
  assert.strictEqual(shopFor('bicasso 1'), 'Bicasso 1');
  assert.strictEqual(shopFor('Bicasso Nana'), 'Nana');
  assert.strictEqual(shopFor('Somewhere'), 'Somewhere');
});

test('the real Loyverse export layout: combined date-time, Open and Missing', () => {
  const csv = 'Employee,Store,Clock in,Clock out,Total hours\n'
    + 'Staff A,Burmelin,Missing,04/11/2026 21:17,\n'
    + 'Staff B,Burmelin,13/11/2026 10:08,Open,0.82\n'
    + 'Staff C,BICASSO 3 Nana,12/11/2026 13:45,12/11/2026 23:43,9.95\n'
    + 'Staff B,Burmelin,10/11/2026 10:22,Missing,\n'
    + 'Staff B,Burmelin,08/11/2026 9:56,08/11/2026 20:58,11.02\n';
  const r = T.parseTimecards(csv);
  assert.deepStrictEqual([r.cards.length, r.noClockIn, r.from, r.to], [5, 1, '2026-11-04', '2026-11-13']);
  assert.deepStrictEqual(r.cards[0], { employee: 'Staff A', store: 'Burmelin', inAt: '', outAt: '2026-11-04 21:17' });
  assert.deepStrictEqual(r.cards[1], { employee: 'Staff B', store: 'Burmelin', inAt: '2026-11-13 10:08', outAt: 'Open' });
  assert.strictEqual(r.cards[3].outAt, '');
  assert.strictEqual(r.cards[4].inAt, '2026-11-08 09:56');
  const saved = mergeRows([], r.from, r.to, r.cards, '2026-11-14');
  assert.deepStrictEqual(saved.find((x) => x[3] === '2026-11-13 10:08').slice(3, 6), ['2026-11-13 10:08', 'Open', '']);
  const rep = T.build(saved.slice(1).map((x) => ({ day: x[0], employee: x[1], shop: x[2], inAt: x[3], outAt: x[4] })), r.from, r.to);
  const b13 = rep.days.find((d) => d.date === '2026-11-13').lines[0];
  assert.deepStrictEqual([b13.shop, b13.out, b13.open], ['Burmelin', '', true]);
  assert.strictEqual(rep.days.find((d) => d.date === '2026-11-10').lines[0].open, false);
  assert.strictEqual(shopFor('BICASSO 2 Terminal 21'), 'Bicasso 2');
  assert.strictEqual(shopFor('BICASSO 3 Nana'), 'Nana');
  assert.strictEqual(shopFor('Burmelin'), 'Bicasso 1');
});

test('leave this month: approved day off, sick (half), waiting requests, other months ignored', () => {
  const { leaveFromRows } = require('../api/timecards');
  const H = ['Request ID', 'Requested', 'Employee ID', 'Name', 'Type', 'Date', 'Reason', 'Status', 'Decided', 'Owner note', 'Half day'];
  const row = (name, type, date, status, half = '') => ['', '', '', name, type, date, '', status, '', '', half];
  const out = leaveFromRows([H,
    row('Aye', 'Day off', '2026-11-04', 'Approved'),
    row('Aye', 'Day off', '2026-11-04', 'Approved'),
    row('Aye', 'Sick leave', '2026-11-09', 'Approved', 'First half'),
    row('Aye', 'Day off', '2026-11-20', 'Pending'),
    row('Aye', 'Day off', '2026-11-21', 'Declined'),
    row('Mon', 'Day off', '2026-10-30', 'Approved'),
  ], '2026-11');
  assert.deepStrictEqual(out, [{ name: 'Aye', dayOff: 1, sick: 0.5, pending: 1, dates: { dayOff: [{ date: '2026-11-04', half: false, sick: false }], sick: [{ date: '2026-11-09', half: true, sick: true }], pending: [{ date: '2026-11-20', half: false, sick: false }] } }]);
});

test('clock-in "Missing" is kept (shown as Missing), clock-out "Missing" too; Bicasso 1 shows as Burmelin', () => {
  const csv = 'Clock in date,Clock in time,Clock out date,Clock out time,Employee,Store\n'
    + '06/12/2026,Missing,06/12/2026,9:11 PM,Sandeep,Burmelin\n'
    + 'Missing,Missing,06/12/2026,11:40 PM,Kumar,Nana\n'
    + '06/12/2026,10:02 AM,Missing,Missing,Aye,Burmelin\n';
  const r = T.parseTimecards(csv);
  assert.deepStrictEqual(r.cards, [
    { employee: 'Sandeep', store: 'Burmelin', inAt: '', outAt: '2026-12-06 21:11' },
    { employee: 'Kumar', store: 'Nana', inAt: '', outAt: '2026-12-06 23:40' },
    { employee: 'Aye', store: 'Burmelin', inAt: '2026-12-06 10:02', outAt: '' },
  ]);
  assert.deepStrictEqual([r.from, r.to, r.noClockIn, r.skipped], ['2026-12-06', '2026-12-06', 2, 0]);

  const saved = mergeRows([], '2026-12-06', '2026-12-06', r.cards, '2026-12-07');
  const sandeep = saved.find((x) => x[1] === 'Sandeep');
  assert.deepStrictEqual(sandeep.slice(0, 6), ['2026-12-06', 'Sandeep', 'Bicasso 1', '', '2026-12-06 21:11', '']);

  const cards = saved.slice(1).map((x) => ({ day: x[0], employee: x[1], shop: x[2], inAt: x[3], outAt: x[4] }));
  const rep = T.build(cards, '2026-12-06', '2026-12-06');
  const s = rep.days[0].lines.find((l) => l.employee === 'Sandeep');
  assert.deepStrictEqual([s.shop, s.in, s.out, s.hours, s.late], ['Burmelin', '', '21:11', null, 0]);
  const a = rep.days[0].lines.find((l) => l.employee === 'Aye');
  assert.deepStrictEqual([a.shop, a.in, a.out], ['Burmelin', '10:02', '']);
  assert.strictEqual(rep.totals.find((p) => p.employee === 'Sandeep').noIn, 1);
});

test('Burmelin late rule: on time by 10:30, 7 late days a month, after 1 PM, two late the same day, first-half leave', () => {
  const B = 'Bicasso 1';
  const cards = [];
  // Sunil late (10:45) on 1–8 Dec: the 8th is over 7
  for (let d = 1; d <= 8; d++) cards.push({ day: `2026-12-0${d}`, employee: 'Sunil', shop: B, inAt: `2026-12-0${d} 10:45`, outAt: `2026-12-0${d} 21:30` });
  cards.push(
    { day: '2026-12-01', employee: 'Kumar', shop: 'Bicasso 2', inAt: '2026-12-01 10:30', outAt: '2026-12-01 21:30' },   // on time (10:30)
    { day: '2026-12-02', employee: 'Kumar', shop: 'Bicasso 2', inAt: '2026-12-02 13:00', outAt: '2026-12-02 21:30' },   // late, allowed, but with Sunil
    { day: '2026-12-03', employee: 'Kumar', shop: 'Bicasso 2', inAt: '2026-12-03 13:01', outAt: '2026-12-03 21:30' },   // after 1 PM
    { day: '2026-12-04', employee: 'Sandeep', shop: B, inAt: '2026-12-04 15:45', outAt: '2026-12-04 21:30' },          // first-half leave
    { day: '2026-12-05', employee: 'Sandeep', shop: B, inAt: '', outAt: '2026-12-05 21:30' },                         // forgot to clock in
    { day: '2026-12-04', employee: 'Aye', shop: 'Nana', inAt: '2026-12-04 15:00', outAt: '2026-12-04 23:59' },          // Nana: no rule
  );
  const r = T.build(cards, '2026-12-02', '2026-12-08', { firstHalf: [{ name: 'sandeep', date: '2026-12-04' }] });
  const line = (day, who) => r.days.find((d) => d.date === day).lines.find((l) => l.employee === who);
  assert.deepStrictEqual(line('2026-12-02', 'Sunil').lateRule, { kind: 'late', n: 2, over: false, together: true });   // counts 1 Dec too
  assert.deepStrictEqual(line('2026-12-02', 'Kumar').lateRule, { kind: 'late', n: 1, over: false, together: true });
  assert.deepStrictEqual(line('2026-12-03', 'Kumar').lateRule, { kind: 'veryLate', n: 2, over: false, together: true });
  assert.deepStrictEqual(line('2026-12-08', 'Sunil').lateRule, { kind: 'late', n: 8, over: true, together: false });
  assert.strictEqual(line('2026-12-04', 'Sandeep').lateRule, undefined);
  assert.strictEqual(line('2026-12-04', 'Aye').lateRule, undefined);
  assert.strictEqual(r.days.some((d) => d.date === '2026-12-01'), false);   // 1 Dec counted, not shown
  assert.deepStrictEqual(r.lateMonths, [{ month: '2026-12', people: [
    { employee: 'Kumar', used: 2, veryLate: 1, together: 2, over: 0, noIn: 0 },
    { employee: 'Sandeep', used: 0, veryLate: 0, together: 0, over: 0, noIn: 1 },
    { employee: 'Sunil', used: 8, veryLate: 0, together: 2, over: 1, noIn: 0 },
  ] }]);
});

test('first-half leave read from the Leave tab', () => {
  const { firstHalfFromRows } = require('../api/timecards');
  const rows = [['Request ID', 'Requested', 'Employee ID', 'Name', 'Type', 'Date', 'Reason', 'Status', 'Decided', 'Owner note', 'Half day'],
    ['1', '', '', 'Sandeep', 'Day off', '2026-12-04', '', 'Approved', '', '', 'First half'],
    ['2', '', '', 'Sunil', 'Day off', '2026-12-05', '', 'Approved', '', '', 'Second half'],
    ['3', '', '', 'Kumar', 'Day off', '2026-12-06', '', 'Pending', '', '', 'First half']];
  assert.deepStrictEqual(firstHalfFromRows(rows, '2026-12-01', '2026-12-31'), [{ name: 'Sandeep', date: '2026-12-04' }]);
});

test('double tap: a "Missing" clock-in row with the same person, shop and clock-out is skipped', () => {
  const csv = 'Clock in date,Clock in time,Clock out date,Clock out time,Employee,Store\n'
    + '06/12/2026,10:44 AM,06/12/2026,9:13 PM,Sunil Gautam,Burmelin\n'
    + '06/12/2026,Missing,06/12/2026,9:13 PM,Sunil Gautam,Burmelin\n'
    + '06/12/2026,Missing,06/12/2026,9:11 PM,Sandeep,Burmelin\n'      // real forgot: kept
    + '06/12/2026,Missing,06/12/2026,9:11 PM,Sandeep,Burmelin\n'      // same forgot row twice: one kept
    + '06/12/2026,Missing,06/12/2026,9:13 PM,Kumar,Burmelin\n'        // other person, same time: kept
    + '06/12/2026,10:00 AM,06/12/2026,2:00 PM,Aye,Burmelin\n'         // split shift, both kept
    + '06/12/2026,3:00 PM,06/12/2026,2:00 PM,Aye,Burmelin\n';
  const r = T.parseTimecards(csv);
  assert.strictEqual(r.duplicates, 2);
  assert.strictEqual(r.noClockIn, 2);
  assert.deepStrictEqual(r.cards.filter((c) => c.employee === 'Sunil Gautam'), [
    { employee: 'Sunil Gautam', store: 'Burmelin', inAt: '2026-12-06 10:44', outAt: '2026-12-06 21:13' },
  ]);
  assert.strictEqual(r.cards.filter((c) => c.employee === 'Sandeep').length, 1);
  assert.strictEqual(r.cards.filter((c) => c.employee === 'Aye').length, 2);
  assert.strictEqual(r.cards.filter((c) => c.employee === 'Kumar').length, 1);
});

test('double tap already saved in the sheet: report shows one line and no "forgot to clock in"', () => {
  const cards = [
    { day: '2026-12-06', employee: 'Sunil Gautam', shop: 'Bicasso 1', inAt: '2026-12-06 10:44', outAt: '2026-12-06 21:13' },
    { day: '2026-12-06', employee: 'Sunil Gautam', shop: 'Bicasso 1', inAt: '', outAt: '2026-12-06 21:13' },
    { day: '2026-12-06', employee: 'Sunil Gautam', shop: 'Bicasso 2', inAt: '', outAt: '2026-12-06 21:13' }, // other shop: kept
  ];
  const rep = T.build(cards, '2026-12-06', '2026-12-06');
  const lines = rep.days[0].lines.filter((l) => l.employee === 'Sunil Gautam');
  assert.deepStrictEqual(lines.map((l) => [l.shop, l.in, l.out]), [['Bicasso 2', '', '21:13'], ['Burmelin', '10:44', '21:13']].sort());
  assert.strictEqual(rep.totals[0].noIn, 1);
  const dupOnly = T.build(cards.slice(0, 2), '2026-12-06', '2026-12-06');
  assert.strictEqual(dupOnly.totals[0].noIn, 0);
  const m = dupOnly.lateMonths.flatMap((x) => x.people).find((p) => p.employee === 'Sunil Gautam');
  assert.strictEqual(m ? m.noIn : 0, 0);
});
