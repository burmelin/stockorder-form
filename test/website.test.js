// Website (burmelin.com) sales from Stripe: Finance rows, Website Bank kept apart from KBank,
// and the items taken off Palladium stock (api/_stripe.js, finance/statement.js, Code.gs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const W = require('../api/_stripe');
const { build, bankRows } = require('../finance/statement');

// ---- Stripe answers, shaped like the real ones (3 Dec 2026 order) ----
const PI = 'pi_test1';
function fakeStripe({ refund = false, fee = 16567 } = {}) {
  const calls = [];
  const get = async (p, params) => {
    calls.push(p);
    if (p === '/balance_transactions') {
      const data = [
        { id: 'txn_1', type: 'charge', amount: 304900, fee, created: Date.parse('2026-12-03T15:19:57Z') / 1000, source: { id: 'ch_1', payment_intent: PI } },
        { id: 'txn_po', type: 'payout', amount: -100, fee: 0, created: Date.parse('2026-12-04T00:00:00Z') / 1000, source: { id: 'po_1' } },
      ];
      if (refund) data.push({ id: 'txn_2', type: 'refund', amount: -159900, fee: 0, created: Date.parse('2026-12-05T03:00:00Z') / 1000, source: { id: 're_1', payment_intent: PI } });
      return { data, has_more: false };
    }
    if (p === '/checkout/sessions') {
      assert.equal(params.payment_intent, PI);
      return { data: [{ id: 'cs_1', metadata: { order_id: 'ORD-1' }, customer_details: { name: 'A Buyer' } }] };
    }
    if (p === '/checkout/sessions/cs_1/line_items') {
      return { has_more: false, data: [
        { id: 'li_1', description: 'Striped Linen Shirt', quantity: 1, price: { unit_amount: 159900, product: { name: 'Striped Linen Shirt', description: 'Color: Navy Stripe | Size: 52' } } },
        { id: 'li_2', description: 'Long Sleeve Linen Shirt', quantity: 1, price: { unit_amount: 145000, product: { name: 'Long Sleeve Linen Shirt', description: 'Color: Olive Green 59# | Size: 52' } } },
      ] };
    }
    throw new Error('unexpected ' + p);
  };
  return { get, calls };
}

test('reads a paid order: amount, real Stripe fee, Bangkok date, items with colour and size', async () => {
  const { get } = fakeStripe();
  const { orders, refunds } = await W.fetchWebsite('2026-12-01', get);
  assert.equal(orders.length, 1);
  assert.equal(refunds.length, 0);
  const o = orders[0];
  assert.deepEqual([o.id, o.date, o.gross, o.fee, o.orderId, o.customer], [PI, '2026-12-03', 3049, 165.67, 'ORD-1', 'A Buyer']);
  assert.deepEqual(o.lines[1], { item: 'Long Sleeve Linen Shirt', colour: 'Olive Green 59#', size: '52', qty: 1, price: 1450 });
});

test('Finance rows: one Retail Sale (Bank In) and one Card Fee (Bank Out), shop Website, marked', async () => {
  const { get } = fakeStripe({ refund: true });
  const wanted = W.wantedRows(await W.fetchWebsite('2026-12-01', get));
  const plan = W.planWebsite(wanted, []);
  assert.deepEqual(plan.map((p) => [p.lvId, p.category, p.bankIn, p.bankOut, p.action]), [
    ['W|' + PI, 'Retail Sale', 3049, 0, 'add'],
    ['WF|' + PI, 'Card Fee', 0, 165.67, 'add'],
    ['WR|re_1', 'Retail Sale', -1599, 0, 'add'],
  ]);
  const row = W.rowFor(plan[0]);
  assert.deepEqual(row.slice(0, 4), ['12/3/2026', 'Website', '', 'Retail Sale']);
  assert.equal(row[6], 3049);
  assert.equal(row[10], 'Stripe');
  assert.equal(row[14], 'W|' + PI);
  assert.match(row[11], /ORD-1.*Striped Linen Shirt Navy Stripe 52/);
});

test('running again adds nothing; a changed fee is updated; edited or deleted rows are kept', async () => {
  const { get } = fakeStripe();
  const wanted = W.wantedRows(await W.fetchWebsite('2026-12-01', get));
  const sheetRow = (p, row, extra = {}) => ({ row, date: p.date, shop: 'Website', category: p.category, bankIn: p.bankIn, bankOut: p.bankOut, enteredBy: 'Stripe', lvId: p.lvId, ...extra });
  assert.deepEqual(W.planWebsite(wanted, wanted.map((p, i) => sheetRow(p, 10 + i))).map((p) => p.action), ['unchanged', 'unchanged']);
  const oldFee = W.planWebsite(wanted, [sheetRow(wanted[0], 10), sheetRow(wanted[1], 11, { bankOut: 100 })]);
  assert.deepEqual(oldFee.map((p) => p.action), ['unchanged', 'update']);
  const edited = W.planWebsite(wanted, [sheetRow(wanted[0], 10, { enteredBy: 'App', bankIn: 3000 })]);
  assert.equal(edited[0].action, 'skip');
  assert.equal(edited[0].kept, true);
  const deleted = W.planWebsite(wanted, [], new Set(['WF|' + PI]));
  assert.deepEqual(deleted.map((p) => p.action), ['add', 'skip']);
});

test('orders before the start day (1 Dec 2026) are left out', () => {
  const data = { orders: [{ id: 'pi_old', date: '2026-08-14', gross: 2810, fee: 49.62, orderId: 'ORD-OLD', customer: '', lines: [{ item: 'X', colour: '', size: '', qty: 1, price: 2810 }] }], refunds: [] };
  assert.deepEqual(W.wantedRows(data), []);
  assert.deepEqual(W.newOrderLines(data, []), []);
});

test('"Website Orders" gets one line per item, once', async () => {
  const { get } = fakeStripe();
  const data = await W.fetchWebsite('2026-12-01', get);
  const lines = W.newOrderLines(data, []);
  assert.deepEqual(lines.map((l) => [l[1], l[2], l[3], l[4], l[5], l[6], l[8]]), [
    ['ORD-1', PI, 'Striped Linen Shirt', 'Navy Stripe', '52', 1, 'To take off'],
    ['ORD-1', PI, 'Long Sleeve Linen Shirt', 'Olive Green 59#', '52', 1, 'To take off'],
  ]);
  assert.deepEqual(W.newOrderLines(data, lines), []);
});

test('syncWebsite writes rows and the order lines, and a second run writes nothing', async () => {
  const { get } = fakeStripe();
  const master = [], tab = [];
  let made = false;
  const sheets = { spreadsheets: {
    batchUpdate: async () => { made = true; },
    values: {
      get: async ({ range }) => { if (!made && /Website Orders/.test(range)) throw new Error('Unable to parse range'); return { data: { values: tab.slice() } }; },
      update: async () => {},
      append: async ({ requestBody }) => { tab.push(...requestBody.values); },
      batchUpdate: async () => {},
    },
  } };
  const deps = { sheets, sheetId: 'X', existing: [], deleted: new Set(), today: '2026-12-15',
    appendMasterRows: async (s, rows) => { master.push(...rows); return { startRow: 100 }; }, verifyWritten: async () => null };
  const r1 = await W.syncWebsite(deps, get);
  assert.deepEqual([r1.added, r1.lines], [2, 2]);
  assert.equal(made, true);
  const existing = master.map((r, i) => ({ row: 100 + i, date: '2026-12-03', shop: r[1], category: r[3], bankIn: +r[6] || 0, bankOut: +r[8] || 0, enteredBy: r[10], lvId: r[14] }));
  const r2 = await W.syncWebsite({ ...deps, existing }, get);
  assert.deepEqual([r2.added, r2.updated, r2.lines], [0, 0, 0]);
});

test('without a Stripe key nothing is read or written', async () => {
  delete process.env.STRIPE_SECRET_KEY;
  assert.deepEqual(await W.syncWebsite({}), { ok: true, off: true });
});

// ---- Website Bank: its own balance, never part of Bank (KBank) ----
const tx = (date, shop, category, a = {}) => ({ row: a.row || 0, date, shop, customer: '', category, notes: '',
  cashIn: a.cashIn || 0, bankIn: a.bankIn || 0, cashOut: a.cashOut || 0, bankOut: a.bankOut || 0, creditAmount: 0 });
const LISTS = { shops: ['Bicasso 1', 'Website', 'Palladium'], customers: [], categories: [{ name: 'Card Fee', type: 'Expense' }] };
const TX = [
  tx('2026-12-01', 'Bicasso 1', 'Opening Balance', { bankIn: 10000 }),
  tx('2026-12-03', 'Bicasso 1', 'Retail Sale', { bankIn: 2000, row: 2 }),
  tx('2026-12-03', 'Website', 'Retail Sale', { bankIn: 3049, row: 3 }),
  tx('2026-12-03', 'Website', 'Card Fee', { bankOut: 165.67, row: 4 }),
];

test('statement: website money is Website Bank, sales and profit count it, KBank does not', () => {
  const s = build(TX, LISTS, '2026-12-03', '2026-12-03');
  assert.equal(s.close.bank, 12000);
  assert.equal(Math.round(s.close.web * 100) / 100, 2883.33);
  assert.equal(Math.round(s.close.total * 100) / 100, 14883.33);
  assert.equal(s.sales.total, 2000 + 3049);
  assert.equal(s.cardFee, 0);
  assert.equal(s.webFee, 165.67);
  const web = s.profit.shops.find((r) => r.shop === 'Website');
  assert.equal(Math.round(web.profit * 100) / 100, 2883.33);
  assert.equal(s.hasWeb, true);
});

test('Bank page leaves website rows out; the Website Bank page shows only them', () => {
  assert.deepEqual(bankRows(TX).map((t) => t.shop), ['Bicasso 1', 'Bicasso 1']);
  const web = bankRows(TX, true);
  assert.deepEqual(web.map((t) => t.category), ['Retail Sale', 'Card Fee']);
  assert.equal(Math.round(web[1]._run * 100) / 100, 2883.33);
});

test('statement without a Website shop shows no Website Bank line', () => {
  const s = build(TX.slice(0, 2), { ...LISTS, shops: ['Bicasso 1'] }, '2026-12-03', '2026-12-03');
  assert.equal(s.hasWeb, false);
});

// ---- Needs you ----
test('Needs you: a line not taken off after 2 hours, or with a problem, is listed', () => {
  const now = Date.parse('2026-12-05T10:00:00+07:00');
  const rows = [
    ['12/3/2026', 'ORD-1', PI, 'Striped Linen Shirt', 'Navy Stripe', '52', 1, 1599, 'Needs colour: which T8028 colour number is "Navy Stripe"?'],
    ['12/3/2026', 'ORD-1', PI, 'Long Sleeve Linen Shirt', 'Olive Green 59#', '52', 1, 1450, 'Taken off 3 Dec 22:30 · T9027 59 52'],
    ['12/5/2026', 'ORD-2', 'pi_2', 'Knit Polo Shirt', 'Green', '58', 1, 680, 'To take off'],
  ];
  const items = W.websiteNeeds(rows, now);
  assert.equal(items.length, 1);
  assert.match(items[0].detail, /Navy Stripe/);
  assert.match(items[0].what, /Website Items/);
});

// ---- Apps Script: taking the pieces off Palladium ----
const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');
function setupScript({ stock, items, lines, logged = [] }) {
  const pal = [['', '', '', '', '', ''], ['ID', 'Product ID', 'Category', 'Color', 'Size', 'Stock']].concat(stock);
  const log = [['Date/Time', 'Store', 'Code', 'Product ID', 'Color', 'Size', 'Qty', 'Stock After', 'Sale ID']].concat(logged);
  const map = [['Website item', 'Website colour', 'Code', 'Colour']].concat(items);
  const orders = [['Paid', 'Order', 'Stripe ID', 'Item', 'Colour', 'Size', 'Qty', 'Price', 'Stock']].concat(lines);
  const grid = (arr) => ({
    getLastRow: () => arr.length,
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => arr.slice(r - 1, r - 1 + nr).map((row) => { const out = []; for (let j = 0; j < nc; j++) out.push(row[c - 1 + j] ?? ''); return out; }),
      setValues: (v) => v.forEach((row, i) => { arr[r - 1 + i] = arr[r - 1 + i] || []; row.forEach((x, j) => { arr[r - 1 + i][c - 1 + j] = x; }); }),
      setValue: (x) => { arr[r - 1][c - 1] = x; },
      setNumberFormat() {}, setFontWeight() { return this; },
    }),
    getDataRange: () => ({ getValues: () => arr.map((row) => row.slice()) }),
    setFrozenRows() {},
  });
  const palSheet = { ...grid(pal), getName: () => 'Palladium Stock' };
  const sheets = { 'Palladium Stock': palSheet, 'Sales Log': grid(log), 'Website Items': grid(map) };
  const ss = { getSheets: () => [palSheet], getSheetByName: (n) => sheets[n] || null };
  const fin = { getSheetByName: (n) => (n === 'Website Orders' ? grid(orders) : null) };
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ OWNER_PASS: 'own-pass' }), getProperty: (k) => (k === 'FINANCE_SHEET_ID' ? 'FIN' : null) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => fin, flush() {} },
    DriveApp: { getFileById: () => ({ getId: () => 'FIN' }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: () => '15 Dec 10:00' },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, pal, log, orders, map };
}
const STOCK = [['T9027592', 'T9027', 'Linen Shirt', '59', '52', 3], ['T802822', 'T8028', 'Striped', '2', '52', 1], ['F116512#30', 'F1165', 'Pant', '12#', '30', 2]];
const ITEMS = [['Long Sleeve Linen Shirt', '', 'T9027', ''], ['Striped Linen Shirt', 'Navy Stripe', 'T8028', '2'], ['Linen Drawstring Pants', '', 'F1165', '']];
const LINE = (item, colour, size, qty = 1, id = PI) => ['12/3/2026', 'ORD-1', id, item, colour, size, qty, 1000, 'To take off'];

test('stock comes off Palladium: colour from the website number, or from Website Items', () => {
  const { ctx, pal, log, orders } = setupScript({ stock: STOCK.map((r) => r.slice()), items: ITEMS, lines: [
    LINE('Long Sleeve Linen Shirt', 'Olive Green 59#', '52'), LINE('Striped Linen Shirt', 'Navy Stripe', '52'), LINE('Linen Drawstring Pants', 'Beige 12#', '30'),
  ] });
  const r = ctx.websiteStockOff();
  assert.equal(r.success, true);
  assert.deepEqual([r.done, r.left], [3, 0]);
  assert.deepEqual(pal.slice(2).map((x) => x[5]), [2, 0, 1]);
  assert.equal(log.length, 4);
  assert.equal(log[1][8], 'WEB-' + PI + '#1');
  assert.match(orders[1][8], /^Taken off .* T9027 59 52$/);
  assert.match(orders[3][8], /F1165 12# 30$/);
});

test('an unknown colour or too few pieces says why, takes nothing, and is tried again later', () => {
  const s = setupScript({ stock: STOCK.map((r) => r.slice()), items: ITEMS, lines: [
    LINE('Striped Linen Shirt', 'Sky Blue Stripe', '52'), LINE('Long Sleeve Linen Shirt', 'Olive Green 59#', '52', 5),
  ] });
  const r = s.ctx.websiteStockOff();
  assert.deepEqual([r.done, r.left], [0, 2]);
  assert.match(s.orders[1][8], /^Needs colour/);
  assert.match(s.orders[2][8], /^Not enough stock: only 3/);
  assert.deepEqual(s.pal.slice(2).map((x) => x[5]), [3, 1, 2]);
  // the owner adds the colour: next run takes it off
  s.map.push(['Striped Linen Shirt', 'Sky Blue Stripe', 'T8028', '2']);
  const again = s.ctx.websiteStockOff();
  assert.equal(again.done, 1);
  assert.equal(s.pal[3][5], 0);
});

test('a line already in Sales Log is never taken off twice', () => {
  const s = setupScript({ stock: STOCK.map((r) => r.slice()), items: ITEMS, lines: [LINE('Long Sleeve Linen Shirt', 'Olive Green 59#', '52')],
    logged: [[new Date(), 'Palladium', 'T9027592', 'T9027', '59', '52', 1, 2, 'WEB-' + PI + '#1']] });
  const r = s.ctx.websiteStockOff();
  assert.equal(r.done, 0);
  assert.equal(s.pal[2][5], 3);
  assert.match(s.orders[1][8], /already/);
});
