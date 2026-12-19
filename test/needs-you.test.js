// Safety warnings from the 12 Dec 2026 audit:
//  - pay-out note words in any order; salary words before collection words (problem 12)
//  - a new payment type is not charged a card fee, and the owner is told (problem 12)
//  - one Loyverse import at a time (import lock)
//  - the "Needs you" list: stuck / failed deliveries and moves, Palladium sales with no money (8, 10)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { classifyMovement, dailyTotals, isCard } = require('../api/_loyverse');
const { takeImportLock, releaseImportLock, IMPORT_LOCK_MS } = require('../api/_google');
const { needsList, SALE_GRACE_MS } = require('../api/_needs');

// ── note words ────────────────────────────────────────────────────
const payout = (comment, amount = 1000) => classifyMovement({ type: 'PAY_OUT', comment, money_amount: amount }, null);

test('pay-out notes: the same category whatever the word order', () => {
  const cases = {
    'Collection Sonu': 'Collection (to Palladium)',
    'Sonu collection': 'Collection (to Palladium)',
    'sonu collected': 'Collection (to Palladium)',
    'received by Sonu': 'Collection (to Palladium)',
    'given to office': 'Collection (to Palladium)',
    'Sonu brought to office': 'Collection (to Palladium)',
    'Sonu brought': 'Collection (to Palladium)',
    'Sonu 5000': 'Collection (to Palladium)',
    'Kumar Advance': 'Salary',
    'Advance Kumar': 'Salary',
    'Salary Sandeep': 'Salary',
    'Sandeep salary': 'Salary',
    'Sonu salary': 'Salary',          // was a collection before: salary words now come first
    'Salary Sonu': 'Salary',
    'Sonu rent': 'Rent',              // a real category word beats the "Sonu" hint
    'House rent': 'Home Expenses',
    'taxi': 'Other Expense',
  };
  for (const [note, cat] of Object.entries(cases)) assert.equal(payout(note).category, cat, note);
  assert.equal(payout('refund customer').refund, true);
});

// ── payment types ─────────────────────────────────────────────────
const STORES = new Map([['s1', 'Bicasso 1']]);
const AT = '2026-12-05T03:00:00.000Z';
const DATES = new Set(['2026-12-05']);
const receipt = (payments) => ({ store_id: 's1', created_at: AT, receipt_date: AT, receipt_type: 'SALE', total_money: payments.reduce((n, p) => n + p.money_amount, 0), payments });

test('card fee only on cards: QR and a new payment type are bank with no fee, and the new type is reported', () => {
  const { totals, warnings } = dailyTotals([
    receipt([{ type: 'CARD', name: 'Card', money_amount: 1000 }]),
    receipt([{ type: 'NONCASH', name: 'Card', money_amount: 500 }]),
    receipt([{ type: 'OTHER', name: 'SCAN', money_amount: 300 }]),
    receipt([{ type: 'OTHER', name: 'Bank Transfer', money_amount: 200 }]),
  ], STORES, DATES);
  assert.equal(totals[0].bank, 2000);
  assert.equal(totals[0].card, 1500, 'only the two card payments carry a fee');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /New payment type "Bank Transfer" \(฿200\)/);
  assert.ok(isCard({ type: 'OTHER', name: 'Visa' }));
  assert.ok(!isCard({ type: 'OTHER', name: 'Transfer' }));
});

// ── import lock ───────────────────────────────────────────────────
// A fake Sheets client holding one "Import Lock" tab, A1:C1
function fakeSheets(start = null) {
  const state = { cell: start, tab: !!start, writes: 0 };
  const sheets = {
    state,
    spreadsheets: {
      batchUpdate: async () => { state.tab = true; },
      values: {
        get: async () => {
          if (!state.tab) throw new Error('Unable to parse range: Import Lock!A1:C1');
          return { data: { values: state.cell ? [state.cell] : [] } };
        },
        update: async ({ requestBody }) => { state.writes++; state.cell = requestBody.values[0]; },
      },
    },
  };
  return sheets;
}
const fast = { settleMs: 0 };

test('import lock: a free lock is taken (tab made on first use) and given back', async () => {
  const sheets = fakeSheets();
  const lock = await takeImportLock(sheets, 'Refresh', fast);
  assert.ok(lock.id && !lock.busy);
  assert.equal(sheets.state.cell[1], lock.id);
  assert.equal(sheets.state.cell[2], 'Refresh');
  await releaseImportLock(sheets, lock);
  assert.equal(sheets.state.cell[1], '');
});

test('import lock: a second import while one runs is told it is busy, and who is running', async () => {
  const sheets = fakeSheets([new Date().toISOString(), 'abc', 'Daily 6 AM import']);
  const lock = await takeImportLock(sheets, 'Refresh', fast);
  assert.deepEqual(lock, { busy: true, who: 'Daily 6 AM import' });
  assert.equal(sheets.state.writes, 0, 'the running import keeps its lock');
});

test('import lock: a lock left by an import that died is taken over', async () => {
  const sheets = fakeSheets([new Date(Date.now() - IMPORT_LOCK_MS - 1000).toISOString(), 'old', 'Refresh']);
  const lock = await takeImportLock(sheets, 'Daily 6 AM import', fast);
  assert.ok(lock.id && !lock.busy);
});

test('import lock: when two start at the same moment, only the last writer goes ahead', async () => {
  const sheets = fakeSheets();
  const [a, b] = await Promise.all([
    takeImportLock(sheets, 'A', { settleMs: 20 }),
    takeImportLock(sheets, 'B', { settleMs: 20 }),
  ]);
  assert.equal([a, b].filter((x) => x.id).length, 1);
  assert.equal([a, b].filter((x) => x.busy).length, 1);
});

test('import lock: releasing never clears another import\'s lock', async () => {
  const sheets = fakeSheets([new Date().toISOString(), 'theirs', 'Refresh']);
  await releaseImportLock(sheets, { id: 'mine' });
  assert.equal(sheets.state.cell[1], 'theirs');
});

// ── Needs you list ────────────────────────────────────────────────
const NOW = Date.parse('2026-12-12T08:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();

test('needs list: failed / stuck / by-hand deliveries and moves, with what to do', () => {
  const items = needsList({
    deliveries: [
      { orderId: 'ORD-1', shop: 'Burmelin', done: ago(60), pcs: 12, status: 'Failed: timeout', problem: 'failed' },
      { orderId: 'ORD-2', shop: 'Bicasso Nana', done: ago(30), pcs: 3, status: 'Adding 12/12 14:30', problem: 'stuck' },
      { orderId: 'ORD-3', shop: 'Burmelin', done: ago(90), pcs: 5, status: 'Added 12/12 13:30 · 4 pcs · not in Loyverse, add by hand: T2051 ×1', problem: 'byhand' },
    ],
    transfers: [{ id: 'T1', from: 'Nana', to: 'Burmelin', sent: ago(20), pcs: 2, status: 'Moving 12/12 14:40', problem: 'stuck' }],
    sales: [],
  }, [], NOW);
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((x) => x.kind), ['transfer', 'delivery', 'delivery', 'delivery'], 'newest first');
  const failed = items.find((x) => /ORD-1/.test(x.detail));
  assert.equal(failed.title, 'Delivery to Burmelin did not reach Loyverse');
  assert.match(failed.what, /Try again/);
  assert.equal(items.find((x) => /ORD-2/.test(x.detail)).title, 'Delivery to Nana is stuck');
  assert.match(items.find((x) => /ORD-3/.test(x.detail)).detail, /T2051 ×1/);
});

test('needs list: a Palladium sale shows only when its money is missing, after a few minutes', () => {
  const rows = [
    { shop: 'Warehouse', category: 'Retail Sale', notes: 'B152 · 1 × 500 · Ref PSpaid01' },
    { shop: 'Warehouse', category: 'Credit Sale', notes: 'B152 · 1 × 500 · Cousin · Ref PSowed01' },
    { shop: 'Bicasso 1', category: 'Retail Sale', notes: 'Ref PSother1' },   // not the drawer
  ];
  const sale = (ref, min) => ({ ref, when: ago(min), pcs: 1, items: ['B152 30/58 ×1'] });
  const items = needsList({ deliveries: [], transfers: [], sales: [
    sale('PSpaid01', 60), sale('PSowed01', 60), sale('PSother1', 60), sale('PSlost01', 60), sale('PSjust01', SALE_GRACE_MS / 60000 - 1),
  ] }, rows, NOW);
  assert.deepEqual(items.map((x) => x.detail.match(/Ref (\w+)/)[1]), ['PSother1', 'PSlost01']);
  assert.equal(items[0].title, 'Palladium sale with no money recorded');
});

// ── Apps Script: ownerNeedsYou ────────────────────────────────────
const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');
function sheet(rows) {
  return {
    getLastRow: () => rows.length,
    getRange: (r, c, nr, nc) => ({ getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => row[c - 1 + j] ?? '')) }),
  };
}
function loadScript(tabs) {
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ OWNER_PASS: 'owner-pass', EMPLOYEE_PASS: 'pal-pass' }) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => tabs[n] || null }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok', getActiveUser: () => ({ getEmail: () => '' }) },
    Utilities: { formatDate: () => '' },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return ctx;
}

test('Apps Script ownerNeedsYou: owner only; lists stuck/failed deliveries and moves and recent Palladium sales', () => {
  const d = (min) => new Date(NOW - min * 60000);
  const order = (id, done, lv, shop = 'Burmelin') => [id, '', shop, '', '', '', '[]', 4, 'Completed', '', done, 'store', shop, lv];
  const ctx = loadScript({
    Orders: sheet([['Order ID'],
      order('A', d(60), 'Failed: Loyverse said no'),
      order('B', d(30), 'Adding 12/12 14:30'),
      order('C', d(5), 'Adding 12/12 14:55'),                 // just now: still going
      order('D', d(60), 'To add'),
      order('E', d(60), 'Added 12/12 14:00 · 4 pcs'),          // fine
      order('F', d(60), 'Added 12/12 14:00 · 3 pcs · not in Loyverse, add by hand: X ×1'),
      order('G', d(60 * 24 * 25), 'Added 17/11 · 3 pcs · not in Loyverse, add by hand: Y ×1'),  // old: still listed until done
      order('I', d(60 * 24 * 25), 'Nothing added 23/11 12:38 · 0 pcs · not in Loyverse, add by hand: FD9042 ×2'),
      order('J', d(60 * 24 * 25), 'Added 17/11 · 3 pcs · not in Loyverse, add by hand: Y ×1 · added by hand 19/12 19:00'),
      order('H', d(60), 'Add by hand', 'Bicasso Nana'),         // old Nana orders: not ours to list
    ]),
    'Shop Transfers': sheet([['Transfer ID'],
      ['T1', d(30), 'Nana', 'Burmelin', '[]', 2, 'Bicasso Nana', 'Moving 12/12 14:30'],
      ['T2', d(30), 'Nana', 'Burmelin', '[]', 2, 'Bicasso Nana', 'Moved 12/12 14:30 · 2 pcs'],
      ['T3', d(90), 'Burmelin', 'Nana', '[]', 1, 'Bicasso 1', 'Failed: timeout'],
    ]),
    'Sales Log': sheet([['Date/Time'],
      [d(60), 'Palladium', 'X', 'B152', '30', '58', 2, 8, 'PSabc123#1'],
      [d(60), 'Palladium', 'X', 'B152', '30', '60', 1, 4, 'PSabc123#2'],
      [d(60 * 24 * 20), 'Palladium', 'X', 'B152', '30', '60', 1, 4, 'PSold0001#1'],   // older than 14 days
      [d(60), 'Bicasso 1', 'X', 'B152', '30', '60', 1, 4, 'abc-1'],                  // a shop sale from before Loyverse
    ]),
  });
  assert.equal(ctx.ownerNeedsYou({ auth: 'pal-pass' }, NOW).success, false, 'Palladium can not read it');
  const r = JSON.parse(JSON.stringify(ctx.ownerNeedsYou({ auth: 'owner-pass' }, NOW)));
  assert.equal(r.success, true);
  assert.deepEqual(r.deliveries.map((x) => x.orderId + ':' + x.problem), ['A:failed', 'B:stuck', 'D:stuck', 'F:byhand', 'G:byhand', 'I:byhand']);
  assert.deepEqual(r.transfers.map((x) => x.id + ':' + x.problem), ['T1:stuck', 'T3:failed']);
  assert.equal(r.sales.length, 1);
  assert.equal(r.sales[0].ref, 'PSabc123');
  assert.equal(r.sales[0].pcs, 3);
  assert.deepEqual(r.sales[0].items, ['B152 30/58 ×2', 'B152 30/60 ×1']);
});

// Audit #15, #16, #17 (12 Dec 2026): the Finance sheet's region, time zone and room left
test('sheet health: warns on a changed region, a non-Bangkok time zone and Master Entry running out', () => {
  const { sheetHealth } = require('../api/_needs');
  const now = Date.parse('2026-12-12T05:00:00Z');
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ row: i + 2, date: '2026-12-01' }));
  assert.deepEqual(sheetHealth({ locale: 'en_US', timeZone: 'Asia/Bangkok' }, { rows: rows(280), nextRow: 950, lastRow: 5010 }, now), []);
  const all = sheetHealth({ locale: 'en_GB', timeZone: 'America/Los_Angeles' }, { rows: rows(280), nextRow: 4900, lastRow: 5010 }, now);
  assert.deepEqual(all.map((x) => x.title), ['Finance sheet region was changed', 'Finance sheet time zone is not Bangkok', 'Master Entry fills up in about 11 days']);
  assert.match(all[0].what, /United States/);
  assert.equal(sheetHealth(null, { rows: rows(10), nextRow: 5011, lastRow: 5010 }, now)[0].title, 'Master Entry is full');
});

// 19 Dec 2026: FD9042 (23 Nov) had no colours/sizes in Loyverse, so none of its 29 pieces were
// added; the sheet said "Added · 0 pcs" and the warning only lasted 3 days. Now it says
// "Nothing added", stays on Needs you until the owner taps "I added them".
test('needs list: a delivery with nothing added says so, and offers "I added them"', () => {
  const items = needsList({ deliveries: [
    { orderId: 'ORD-261123-6435', shop: 'Burmelin', done: ago(60), pcs: 29, status: 'Nothing added 23/11 12:38 · 0 pcs · not in Loyverse, add by hand: FD9042 · Colour 3 · Size 48 ×2', problem: 'byhand' },
  ], transfers: [], sales: [] }, [], NOW);
  assert.equal(items[0].title, 'Delivery to Burmelin did not reach Loyverse: items not found there');
  assert.match(items[0].detail, /29 pcs/);
  assert.match(items[0].detail, /FD9042 · Colour 3 · Size 48 ×2/);
  assert.equal(items[0].action, 'byhand');
  assert.equal(items[0].orderId, 'ORD-261123-6435');
  assert.match(items[0].what, /I added them/);
});

function orderSheet(rows) {
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: () => 14,
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => row[c - 1 + j] ?? '')),
      getValue: () => (rows[r - 1] || [])[c - 1] ?? '',
      setValue(v) { rows[r - 1][c - 1] = v; return this; },
      setFontWeight() { return this; },
      setBackground() { return this; },
    }),
  };
}

test('Apps Script ownerByHandDone: owner only; marks the order once', () => {
  const lv = 'Nothing added 23/11 12:38 · 0 pcs · not in Loyverse, add by hand: FD9042 ×2';
  const tab = orderSheet([
    ['Order ID', 'Date', 'Customer', '', '', '', 'Items', 'Qty', 'Status', '', 'Completed', 'Type', 'Shop', 'Loyverse'],
    ['ORD-1', '', 'Burmelin', '', '', '', '[]', 2, 'Completed', '', '', 'store', 'Burmelin', lv],
    ['ORD-2', '', 'Burmelin', '', '', '', '[]', 2, 'Completed', '', '', 'store', 'Burmelin', 'Added 21/11 · 2 pcs'],
  ]);
  const ctx = loadScript({ Orders: tab });
  ctx.SpreadsheetApp.flush = () => {};
  ctx.Utilities.formatDate = () => '19/12 19:00';
  assert.equal(ctx.ownerByHandDone({ auth: 'pal-pass' }, 'ORD-1').success, false, 'Palladium can not');
  assert.equal(tab.rows[1][13], lv);
  const r = ctx.ownerByHandDone({ auth: 'owner-pass' }, 'ORD-1');
  assert.equal(r.success, true);
  assert.equal(tab.rows[1][13], lv + ' · added by hand 19/12 19:00');
  assert.equal(ctx.ownerByHandDone({ auth: 'owner-pass' }, 'ORD-1').already, true, 'second tap changes nothing');
  assert.equal(tab.rows[1][13], lv + ' · added by hand 19/12 19:00');
  assert.equal(ctx.ownerByHandDone({ auth: 'owner-pass' }, 'ORD-2').success, false, 'nothing to add by hand');
});
