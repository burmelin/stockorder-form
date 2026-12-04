// Moving stock between Burmelin and Nana (4 Dec 2026)
//  - planTransfer (api/_shopstock.js): lines -> new Loyverse stock for both shops, all or nothing
//  - Apps Script (apps-script/Code.gs): transferClaim, transferResult, transferList (Shop Transfers tab)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { variantIndex, planTransfer } = require('../api/_shopstock');

const ITEMS = [
  { item_name: 'B152 Polo', option1_name: 'Colour', option2_name: 'Size',
    variants: [{ variant_id: 'p58', option1_value: '30', option2_value: '58' }, { variant_id: 'p60', option1_value: '30', option2_value: '60' }] },
  { item_name: 'F1165-3# Pant', option1_name: 'Size', variants: [{ variant_id: 'f32', option1_value: '32' }] },
  { item_name: 'BZ001 Blazer', variants: [{ variant_id: 'bz' }] },
  { item_name: 'T2051 Short Pant', option1_name: 'Length', variants: [{ variant_id: 't1', option1_value: 'A' }, { variant_id: 't2', option1_value: 'B' }] },
];
const idx = variantIndex(ITEMS);
const B = [
  { variant_id: 'p58', store_id: 'burm', in_stock: 5 },
  { variant_id: 'p60', store_id: 'burm', in_stock: 1 },
  { variant_id: 'f32', store_id: 'burm', in_stock: 2 },
  { variant_id: 'bz', store_id: 'burm', in_stock: 3 },
];
const N = [
  { variant_id: 'p58', store_id: 'nana', in_stock: 1 },
];

test('planTransfer: sender goes down, the other shop goes up, in one list', () => {
  const plan = planTransfer(idx, B, N, [
    { pid: 'B152', col: '30', sz: '58', qty: 2 },
    { pid: 'B152', col: '30', sz: '58', qty: 1 },     // same size twice: added up
    { pid: 'F1165', col: '3', sz: '32', qty: 2 },     // app says 3, Loyverse 3#
    { name: 'BZ001 Blazer', qty: 1 },                 // total-only item, by its name
    { pid: 'B152', col: '30', sz: '60', qty: 0 },     // nothing
  ], 'burm', 'nana');
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.pcs, 6);
  assert.deepEqual(plan.updates, [
    { variant_id: 'p58', store_id: 'burm', stock_after: 2 },
    { variant_id: 'p58', store_id: 'nana', stock_after: 4 },
    { variant_id: 'f32', store_id: 'burm', stock_after: 0 },
    { variant_id: 'f32', store_id: 'nana', stock_after: 2 },   // Nana had no record yet: from 0
    { variant_id: 'bz', store_id: 'burm', stock_after: 2 },
    { variant_id: 'bz', store_id: 'nana', stock_after: 1 },
  ]);
});

test('planTransfer: all or nothing — too few pieces, unknown sizes and unclear items stop the whole move', () => {
  const plan = planTransfer(idx, B, N, [
    { pid: 'B152', col: '30', sz: '58', qty: 1 },     // fine on its own
    { pid: 'B152', col: '30', sz: '60', qty: 2 },     // Loyverse shows 1
    { pid: 'B152', col: '30', sz: '99', qty: 1 },     // no such size
    { name: 'T2051 Short Pant', qty: 1 },             // two variants: can't tell which
  ], 'burm', 'nana');
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.pcs, 0);
  assert.deepEqual(plan.problems, [
    'B152 · Colour 30 · Size 99: not found in Loyverse',
    'T2051 Short Pant: has sizes in Loyverse, move it by hand',
    'B152 · Colour 30 · Size 60: Loyverse shows only 1, you are sending 2',
  ]);
});

test('planTransfer: the other store\'s stock is not used as the sender\'s', () => {
  const plan = planTransfer(idx, B.concat(N), N.concat(B), [{ pid: 'B152', col: '30', sz: '58', qty: 1 }], 'nana', 'burm');
  assert.deepEqual(plan.updates, [
    { variant_id: 'p58', store_id: 'nana', stock_after: 0 },
    { variant_id: 'p58', store_id: 'burm', stock_after: 6 },
  ]);
});

// ── Apps Script with a fake spreadsheet ──────────────────────────
const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');

// Anything a test doesn't care about (formatting, clear, merge…) is a no-op that returns itself
const lenient = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? function () { return lenient(t); } : undefined)) });

function fakeSheet(name, rows) {
  const grid = rows.map((r) => r.slice());
  const touched = { reads: 0, writes: 0 };
  const cell = (r, c) => { while (grid.length < r) grid.push([]); const row = grid[r - 1]; while (row.length < c) row.push(''); return row; };
  const range = (r, c, nr = 1, nc = 1) => lenient({
    getValues: () => { touched.reads++; return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (grid[r - 1 + i] || [])[c - 1 + j] ?? '')); },
    getValue: () => { touched.reads++; return (grid[r - 1] || [])[c - 1] ?? ''; },
    setValues: (v) => { touched.writes++; v.forEach((row, i) => row.forEach((x, j) => { cell(r + i, c + j)[c - 1 + j] = x; })); return range(r, c, nr, nc); },
    setValue: (x) => { touched.writes++; cell(r, c)[c - 1] = x; return range(r, c, nr, nc); },
    setBackground() { return this; }, setBackgrounds() { return this; }, setNumberFormat() { return this; },
    setFontWeight() { return this; }, setFontColor() { return this; },
  });
  return lenient({
    grid, touched,
    getName: () => name,
    getLastRow: () => grid.length,
    getLastColumn: () => Math.max(1, ...grid.map((r) => r.length)),
    getRange: range,
    getDataRange() { return range(1, 1, Math.max(1, grid.length), this.getLastColumn()); },
    appendRow: (r) => { touched.writes++; grid.push(r.slice()); },
    setFrozenRows() {}, setColumnWidths() {}, setColumnWidth() {},
  });
}

function load(sheets) {
  const list = Object.values(sheets);
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    getSheets: () => list,
    insertSheet: (n) => { sheets[n] = fakeSheet(n, []); list.push(sheets[n]); return sheets[n]; },
  };
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ EMPLOYEE_PASS: 'pal-pass', PASS_BICASSO_1: 'b1-pass', PASS_BICASSO_2: 'b2-pass', PASS_BICASSO_NANA: 'nana-pass' }) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok', getActiveUser: () => ({ getEmail: () => '' }) },
    Utilities: { formatDate: () => '19/11 16:00' },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return ctx;
}


const B1 = { auth: 'b1-pass', authStore: 'Bicasso 1' };
const B2 = { auth: 'b2-pass', authStore: 'Bicasso 2' };
const NANA = { auth: 'nana-pass', authStore: 'Bicasso Nana' };
const LINES = [{ pid: 'B152', col: '30', sz: '58', qty: 2 }, { pid: 'B152', col: '30', sz: '58', qty: 1 }, { name: 'BZ001 Blazer', qty: 1 }];

test('claim -> result: a move is made once; a failed one retries with its first pieces', () => {
  const w = {};
  const ctx = load(w);
  assert.equal(ctx.transferClaim({ auth: 'pal-pass', authStore: 'Palladium' }, 'mv-000001', LINES).success, false, 'Palladium cannot');
  assert.equal(ctx.transferClaim({ auth: 'wrong', authStore: 'Bicasso 1' }, 'mv-000001', LINES).success, false, 'needs the real login');
  assert.match(ctx.transferClaim(B1, 'x', LINES).error, /no id/);
  assert.match(ctx.transferClaim(B1, 'mv-000009', []).error, /Nothing to send/);

  const c = ctx.transferClaim(B1, 'mv-000001', LINES);
  assert.equal(c.success, true);
  assert.equal(c.from, 'Burmelin');
  assert.equal(c.to, 'Nana');
  assert.deepEqual(JSON.parse(JSON.stringify(c.lines)), [
    { pid: 'B152', col: '30', sz: '58', qty: 3, label: 'B152 · Colour 30 · Size 58' },
    { name: 'BZ001 Blazer', qty: 1, label: 'BZ001 Blazer' },
  ]);
  const sh = w['Shop Transfers'];
  assert.deepEqual(sh.grid[0], ['Transfer ID', 'Sent', 'From', 'To', 'Items', 'Pieces', 'Sent from', 'Status']);
  assert.equal(sh.grid[1][5], 4);
  assert.equal(sh.grid[1][6], 'Bicasso 1');
  assert.match(sh.grid[1][7], /^Moving/);
  assert.equal(ctx.transferClaim(B1, 'mv-000001', LINES).busy, true, 'a double tap is refused while moving');
  assert.equal(ctx.transferClaim(NANA, 'mv-000001', LINES).success, false, 'the other shop cannot touch it');

  ctx.transferResult(B1, 'mv-000001', { ok: false, error: 'Loyverse down' });
  assert.equal(sh.grid[1][7], 'Failed: Loyverse down');
  const again = ctx.transferClaim(B2, 'mv-000001', [{ pid: 'B152', col: '30', sz: '60', qty: 9 }]);
  assert.equal(again.success, true, 'Bicasso 2 shares Burmelin: may retry');
  assert.equal(again.lines.length, 2, 'the retry uses the pieces saved the first time');
  assert.equal(again.lines[0].qty, 3);
  assert.equal(ctx.transferResult(B1, 'mv-000001', { ok: true, pcs: 4 }).status, 'Moved 19/11 16:00 · 4 pcs');
  assert.equal(ctx.transferClaim(B1, 'mv-000001', LINES).already, true, 'never moved twice');
  assert.equal(ctx.transferResult(B1, 'mv-000001', { ok: true, pcs: 4 }).success, false, 'a result needs a claim');
  assert.equal(sh.grid.length, 2, 'one row per move');
});

test('Nana sends to Burmelin; each shop lists what it sent and received', () => {
  const w = {};
  const ctx = load(w);
  assert.equal(ctx.transferClaim(NANA, 'mv-nana-01', [{ pid: 'B152', col: '30', sz: '60', qty: 1 }]).to, 'Burmelin');
  ctx.transferClaim(B1, 'mv-burm-01', LINES);
  const nanaList = ctx.transferList(NANA);
  assert.equal(nanaList.transfers.length, 2);
  assert.equal(nanaList.transfers[0].id, 'mv-burm-01', 'newest first');
  assert.equal(nanaList.transfers[0].to, 'Nana');
  assert.equal(ctx.transferList(B2).transfers.length, 2);
  assert.equal(ctx.transferList({ auth: 'pal-pass', authStore: 'Palladium' }).success, false);
});

test('more than 50 sizes in one move is refused', () => {
  const ctx = load({});
  const many = Array.from({ length: 51 }, (_, i) => ({ pid: 'B152', col: '30', sz: String(i), qty: 1 }));
  assert.match(ctx.transferClaim(B1, 'mv-big-001', many).error, /At most 50/);
});

// ── The whole move: phone -> /api/shop-stock -> Apps Script + Loyverse (both faked) ──
test('POST /api/shop-stock { transfer }: one Loyverse write for both shops, and never twice', async () => {
  process.env.LOYVERSE_STAFF_TOKEN = 'test-token';
  const w = {};
  const ctx = load(w);
  const stock = { burm: { p58: 5, bz: 3 }, nana: { p58: 1 } };
  const posts = [];
  const LOGIN = { 'tok-b2': B2, 'tok-pal': { auth: 'pal-pass', authStore: 'Palladium' } };
  const realFetch = global.fetch;
  const json = (x) => ({ ok: true, status: 200, json: async () => x, text: async () => JSON.stringify(x), headers: { get: () => null } });
  global.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.hostname.endsWith('loyverse.com')) {
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        posts.push(body);
        for (const l of body.inventory_levels) stock[l.store_id][l.variant_id] = l.stock_after;
        return json({});
      }
      if (u.pathname.endsWith('/stores')) return json({ stores: [{ id: 'burm', name: 'Burmelin' }, { id: 'nana', name: 'BICASSO 3 Nana' }] });
      if (u.pathname.endsWith('/items')) return json({ items: ITEMS });
      if (u.pathname.endsWith('/inventory')) {
        const id = u.searchParams.get('store_ids');
        return json({ inventory_levels: Object.entries(stock[id]).map(([variant_id, in_stock]) => ({ variant_id, store_id: id, in_stock })) });
      }
    }
    // Apps Script
    const b = JSON.parse(opts.body);
    const who = LOGIN[b.token];
    if (b.action === 'whoAmI') return json(who ? { success: true, login: who.authStore } : { success: false });
    const body = { ...b, ...who };
    if (b.action === 'transferClaim') return json(ctx.transferClaim(body, b.transferId, b.lines));
    if (b.action === 'transferResult') return json(ctx.transferResult(body, b.transferId, b.result));
    throw new Error('unexpected ' + url);
  };
  const handler = require('../api/shop-stock');
  const call = (token, transfer) => new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(d) { resolve({ code: this.code, d }); } };
    handler({ method: 'POST', headers: { 'x-staff-token': token }, body: { transfer } }, res);
  });
  try {
    const pal = await call('tok-pal', { id: 'mv-test-01', lines: LINES });
    assert.equal(pal.code, 403, 'Palladium does not move shop stock');

    const r = await call('tok-b2', { id: 'mv-test-01', lines: LINES });
    assert.equal(r.code, 200, JSON.stringify(r.d));
    assert.equal(r.d.pcs, 4);
    assert.equal(r.d.to, 'nana');
    assert.match(r.d.status, /^Moved .* · 4 pcs$/);
    assert.equal(posts.length, 1, 'one Loyverse request for both shops');
    assert.deepEqual(stock, { burm: { p58: 2, bz: 2 }, nana: { p58: 4, bz: 1 } });

    const again = await call('tok-b2', { id: 'mv-test-01', lines: LINES });
    assert.equal(again.code, 409);
    assert.equal(again.d.already, true);
    assert.equal(posts.length, 1, 'a second tap moves nothing');

    const tooMany = await call('tok-b2', { id: 'mv-test-02', lines: [{ pid: 'B152', col: '30', sz: '58', qty: 3 }] });
    assert.equal(tooMany.code, 502);
    assert.match(tooMany.d.error, /shows only 2, you are sending 3/);
    assert.equal(posts.length, 1, 'nothing written when the sender is short');
    assert.match(w['Shop Transfers'].grid[2][7], /^Failed: /);
  } finally { global.fetch = realFetch; }
});
