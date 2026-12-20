// Shop recount asked by the owner (20 Dec 2026)
//  - recountMatch / planRecount (api/_shopstock.js): what Loyverse shows, and the change on approval
//  - Apps Script (apps-script/Code.gs): ownerRecountStart, recountList, recountSubmit, ownerRecountClaim,
//    ownerRecountResult, ownerRecountClose ("Shop Recounts" tab)
//  - the whole thing through POST /api/shop-stock { recount } with Loyverse and Apps Script faked
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { variantIndex, recountMatch, planRecount } = require('../api/_shopstock');

const ITEMS = [
  { item_name: 'B152 Polo', option1_name: 'Colour', option2_name: 'Size',
    variants: [{ variant_id: 'p58', option1_value: '30', option2_value: '58' }, { variant_id: 'p60', option1_value: '30', option2_value: '60' }] },
  // old code FD9039 reads as T9039: the shop sees both as one size
  { item_name: 'T9039 Shirt', option1_name: 'Colour', option2_name: 'Size', variants: [{ variant_id: 'tnew', option1_value: '1', option2_value: 'M' }] },
  { item_name: 'FD9039 Shirt', option1_name: 'Colour', option2_name: 'Size', variants: [{ variant_id: 'told', option1_value: '1', option2_value: 'M' }] },
  { item_name: 'BZ001 Blazer', variants: [{ variant_id: 'bz' }] },
];
const idx = variantIndex(ITEMS);
const lv = (o, store = 'burm') => Object.entries(o).map(([variant_id, in_stock]) => ({ variant_id, store_id: store, in_stock }));

test('recountMatch: what the shop screen shows for each line, old + new code added up', () => {
  const m = recountMatch(idx, lv({ p58: -2, tnew: 1, told: 3, bz: 4 }).concat(lv({ p58: 9 }, 'nana')), [
    { pid: 'B152', col: '30', sz: '58' }, { pid: 'T9039', col: '1', sz: 'M' }, { name: 'BZ001 Blazer' }, { pid: 'X1', col: '1', sz: 'S' },
  ], 'burm');
  assert.deepEqual(m[0], { vid: 'p58', was: -2, have: -2 });
  assert.equal(m[1].was, 4, 'T9039 + FD9039');
  assert.equal(m[1].vid, 'tnew', 'both hold pieces: the change goes on the current code');
  assert.deepEqual(m[2], { vid: 'bz', was: 4, have: 4 });
  assert.match(m[3].problem, /not found/);
});

test('planRecount: Loyverse moves by the difference, on top of today\'s number', () => {
  // counted when Loyverse said -2 and 4; since then one B152 58 sold (now -3)
  const plan = planRecount(idx, lv({ p58: -3, p60: 1, bz: 4 }), [
    { pid: 'B152', col: '30', sz: '58', was: -2, now: 1 },   // +3
    { pid: 'B152', col: '30', sz: '60', was: 1, now: 1 },    // same: not touched
    { name: 'BZ001 Blazer', was: 4, now: 2 },                // −2
  ], 'burm');
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.updates, [
    { variant_id: 'p58', store_id: 'burm', stock_after: 0 },   // -3 + 3: the later sale is kept
    { variant_id: 'bz', store_id: 'burm', stock_after: 2 },
  ]);
  assert.deepEqual([plan.up, plan.down, plan.sizes], [3, 2, 2]);
});

test('planRecount: a line not in Loyverse stops the whole approval', () => {
  const plan = planRecount(idx, lv({ p58: 0 }), [{ pid: 'B152', col: '30', sz: '58', was: 0, now: 2 }, { pid: 'X1', col: '1', sz: 'S', was: 0, now: 1 }], 'burm');
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.problems.length, 1);
});

// ── Apps Script with a fake spreadsheet ──────────────────────────
const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');
const lenient = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? function () { return lenient(t); } : undefined)) });
function fakeSheet(name, rows) {
  const grid = rows.map((r) => r.slice());
  const cell = (r, c) => { while (grid.length < r) grid.push([]); const row = grid[r - 1]; while (row.length < c) row.push(''); return row; };
  const range = (r, c, nr = 1, nc = 1) => lenient({
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (grid[r - 1 + i] || [])[c - 1 + j] ?? '')),
    setValues: (v) => { v.forEach((row, i) => row.forEach((x, j) => { cell(r + i, c + j)[c - 1 + j] = x; })); return range(r, c, nr, nc); },
    setValue: (x) => { cell(r, c)[c - 1] = x; return range(r, c, nr, nc); },
    setNumberFormat() { return this; }, setFontWeight() { return this; },
  });
  return lenient({ grid, getName: () => name, getLastRow: () => grid.length, getRange: range, setFrozenRows() {} });
}
function load(sheets) {
  const ss = { getSheetByName: (n) => sheets[n] || null, getSheets: () => Object.values(sheets), insertSheet: (n) => { sheets[n] = fakeSheet(n, []); return sheets[n]; } };
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ EMPLOYEE_PASS: 'pal-pass', OWNER_PASS: 'own-pass', PASS_BICASSO_1: 'b1-pass', PASS_BICASSO_2: 'b2-pass', PASS_BICASSO_NANA: 'nana-pass' }) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok', getActiveUser: () => ({ getEmail: () => '' }) },
    Utilities: { formatDate: () => '20/12 10:00' },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return ctx;
}
const OWNER = { auth: 'own-pass', authStore: 'Owner' };
const B1 = { auth: 'b1-pass', authStore: 'Bicasso 1' };
const B2 = { auth: 'b2-pass', authStore: 'Bicasso 2' };
const NANA = { auth: 'nana-pass', authStore: 'Bicasso Nana' };
const PAL = { auth: 'pal-pass', authStore: 'Palladium' };
const PICK = [{ pid: 'B152', col: '30', sz: '58' }, { pid: 'B152', col: '30', sz: '58' }, { name: 'BZ001 Blazer' }];
const plain = (x) => JSON.parse(JSON.stringify(x));

test('only the owner can start a recount; a shop sees only its own, without Loyverse numbers', () => {
  const w = {};
  const ctx = load(w);
  for (const who of [B1, NANA, PAL, { auth: 'x', authStore: 'Owner' }]) {
    assert.equal(ctx.ownerRecountStart(who, 'SR-test-01', 'Burmelin', PICK, '').success, false, who.authStore + ' cannot start');
  }
  assert.equal(w['Shop Recounts'], undefined, 'nothing written');
  assert.match(ctx.ownerRecountStart(OWNER, 'SR-test-01', 'Palladium', PICK, '').error, /Burmelin or Nana/);
  assert.match(ctx.ownerRecountStart(OWNER, 'SR-test-01', 'Burmelin', [], '').error, /at least one/);
  const r = ctx.ownerRecountStart(OWNER, 'SR-test-01', 'Burmelin', PICK, 'below zero');
  assert.equal(r.success, true);
  assert.equal(r.lines, 2, 'the same size once');
  assert.equal(ctx.ownerRecountStart(OWNER, 'SR-test-01', 'Burmelin', PICK, '').already, true, 'a retry adds no row');
  assert.equal(w['Shop Recounts'].grid.length, 2);
  assert.equal(w['Shop Recounts'].grid[1][7], 'To count');

  assert.equal(ctx.recountList(B2).recounts.length, 1, 'Bicasso 2 shares Burmelin');
  assert.equal(ctx.recountList(NANA).recounts.length, 0, 'Nana does not see it');
  assert.equal(ctx.recountList(PAL).success, false);
  assert.equal(ctx.recountList(OWNER).recounts.length, 1);
});

test('count -> approve: saved once, claimed once, the result written', () => {
  const w = {};
  const ctx = load(w);
  ctx.ownerRecountStart(OWNER, 'SR-test-02', 'Burmelin', PICK, '');
  const sent = [{ pid: 'B152', col: '30', sz: '58', was: -2, now: 1 }, { name: 'BZ001 Blazer', was: 4, now: 4 }];
  assert.equal(ctx.recountSubmit(NANA, 'SR-test-02', sent, 'Kumar').success, false, 'not Nana\'s');
  assert.match(ctx.recountSubmit(B1, 'SR-test-02', sent, '').error, /who counted/);
  assert.match(ctx.recountSubmit(B1, 'SR-test-02', [sent[0]], 'Kumar').error, /list changed/);
  assert.match(ctx.recountSubmit(B1, 'SR-test-02', [{ ...sent[0], now: -1 }, sent[1]], 'Kumar').error, /whole number/);
  assert.match(ctx.ownerRecountClaim(OWNER, 'SR-test-02').error, /can't be approved/, 'nothing to approve before the count');

  assert.equal(ctx.recountSubmit(B1, 'SR-test-02', sent, 'Kumar Giri').success, true);
  const row = w['Shop Recounts'].grid[1];
  assert.equal(row[6], 'Kumar Giri (Bicasso 1 login)');
  assert.equal(row[7], 'Counted');
  assert.equal(ctx.recountSubmit(B2, 'SR-test-02', sent, 'Sunil').already, true, 'a second send changes nothing');
  assert.equal(row[6], 'Kumar Giri (Bicasso 1 login)');

  const shopView = plain(ctx.recountList(B1).recounts[0]);
  assert.deepEqual(shopView.items, [{ pid: 'B152', col: '30', sz: '58', now: 1 }, { name: 'BZ001 Blazer', now: 4 }], 'the shop never sees "was"');
  assert.equal(plain(ctx.recountList(OWNER).recounts[0]).items[0].was, -2, 'the owner does');

  assert.equal(ctx.ownerRecountClaim(B1, 'SR-test-02').success, false, 'a shop cannot approve');
  const c = ctx.ownerRecountClaim(OWNER, 'SR-test-02');
  assert.equal(c.success, true);
  assert.equal(c.shop, 'Burmelin');
  assert.equal(ctx.ownerRecountClaim(OWNER, 'SR-test-02').busy, true, 'a double tap is refused');
  ctx.ownerRecountResult(OWNER, 'SR-test-02', { ok: false, error: 'Loyverse down' });
  assert.equal(row[7], 'Failed');
  assert.equal(ctx.ownerRecountClaim(OWNER, 'SR-test-02').success, true, 'a failed approval can be tried again');
  const done = ctx.ownerRecountResult(OWNER, 'SR-test-02', { ok: true, up: 3, down: 0, sizes: 1 });
  assert.equal(done.result, 'Approved 20/12 10:00 · 1 sizes changed · +3 / −0 pcs');
  assert.equal(ctx.ownerRecountClaim(OWNER, 'SR-test-02').already, true, 'never applied twice');
  assert.equal(ctx.ownerRecountClose(OWNER, 'SR-test-02', true).success, false, 'an approved recount stays');
  assert.equal(ctx.recountList(B1).recounts.length, 0, 'gone from the shop');
});

test('count again empties the counts; close changes nothing', () => {
  const w = {};
  const ctx = load(w);
  ctx.ownerRecountStart(OWNER, 'SR-test-03', 'Nana', [{ name: 'BZ001 Blazer' }], '');
  ctx.recountSubmit(NANA, 'SR-test-03', [{ name: 'BZ001 Blazer', was: 4, now: 40 }], 'Phyoe');
  assert.equal(ctx.ownerRecountClose(NANA, 'SR-test-03', true).success, false, 'a shop cannot reopen');
  assert.equal(ctx.ownerRecountClose(OWNER, 'SR-test-03', true).status, 'To count');
  const view = plain(ctx.recountList(NANA).recounts[0]);
  assert.deepEqual(view.items, [{ name: 'BZ001 Blazer' }]);
  assert.equal(view.status, 'To count');
  assert.equal(ctx.ownerRecountClose(OWNER, 'SR-test-03', false).status, 'Closed');
  assert.equal(ctx.recountSubmit(NANA, 'SR-test-03', [{ name: 'BZ001 Blazer', was: 4, now: 3 }], 'Phyoe').success, false, 'closed: no count');
});

// ── The whole recount through /api/shop-stock, Loyverse and Apps Script faked ──
test('POST /api/shop-stock { recount }: shop counts blind, owner approves once, Loyverse moves by the difference', async () => {
  process.env.LOYVERSE_STAFF_TOKEN = 'test-token';
  const w = {};
  const ctx = load(w);
  const stock = { burm: { p58: -2, p60: 1, bz: 4 }, nana: {} };
  const posts = [];
  const LOGIN = { 'tok-b1': B1, 'tok-own': OWNER, 'tok-nana': NANA };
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
    const b = JSON.parse(opts.body);
    const who = LOGIN[b.token];
    if (b.action === 'whoAmI') return json(who ? { success: true, login: who.authStore } : { success: false });
    if (b.action === 'verifyOwner') return json({ success: who === OWNER });
    const body = { ...b, ...who };
    const fn = { recountList: () => ctx.recountList(body), recountSubmit: () => ctx.recountSubmit(body, b.recountId, b.lines, b.countedBy),
      ownerRecountStart: () => ctx.ownerRecountStart(body, b.recountId, b.shop, b.lines, b.note), ownerRecountClaim: () => ctx.ownerRecountClaim(body, b.recountId),
      ownerRecountResult: () => ctx.ownerRecountResult(body, b.recountId, b.result), ownerRecountClose: () => ctx.ownerRecountClose(body, b.recountId, b.again) }[b.action];
    if (!fn) throw new Error('unexpected ' + b.action);
    return json(plain(fn()));
  };
  const handler = require('../api/shop-stock');
  const call = (headers, recount) => new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(d) { resolve({ code: this.code, d }); } };
    handler({ method: 'POST', headers, body: { recount } }, res);
  });
  const owner = { 'x-owner-token': 'tok-own' }, shop = { 'x-staff-token': 'tok-b1' };
  try {
    const lines = [{ pid: 'B152', col: '30', sz: '58' }, { pid: 'B152', col: '30', sz: '60' }, { name: 'BZ001 Blazer' }];
    assert.equal((await call({ 'x-owner-token': 'tok-b1' }, { action: 'start', id: 'SR-e2e-01', shop: 'Burmelin', lines })).code, 401, 'a shop token is not the owner');
    assert.equal((await call(owner, { action: 'start', id: 'SR-e2e-01', shop: 'Burmelin', lines })).code, 200);

    assert.equal((await call(shop, { action: 'submit', id: 'SR-e2e-01', counts: [1, 1], by: 'Kumar' })).code, 409, 'a number for every size');
    assert.equal((await call(shop, { action: 'submit', id: 'SR-e2e-01', counts: [1, '', 2], by: 'Kumar' })).code, 400);
    assert.equal((await call({ 'x-staff-token': 'tok-nana' }, { action: 'submit', id: 'SR-e2e-01', counts: [1, 1, 2], by: 'Phyoe' })).code, 409, 'not Nana\'s');
    const s = await call(shop, { action: 'submit', id: 'SR-e2e-01', counts: [1, 1, 2], by: 'Kumar' });
    assert.equal(s.code, 200, JSON.stringify(s.d));
    assert.equal(posts.length, 0, 'counting changes nothing in Loyverse');

    stock.burm.p58 = -3;   // one more sold after the count
    const list = await call(owner, { action: 'list' });
    assert.deepEqual(list.d.recounts[0].items.map((l) => [l.was, l.now]), [[-2, 1], [1, 1], [4, 2]]);

    const a = await call(owner, { action: 'approve', id: 'SR-e2e-01' });
    assert.equal(a.code, 200, JSON.stringify(a.d));
    assert.deepEqual([a.d.up, a.d.down, a.d.sizes], [3, 2, 2]);
    assert.equal(posts.length, 1);
    assert.deepEqual(stock.burm, { p58: 0, p60: 1, bz: 2 });
    assert.match(w['Shop Recounts'].grid[1][8], /^Approved .* \+3 \/ −2 pcs$/);

    const again = await call(owner, { action: 'approve', id: 'SR-e2e-01' });
    assert.equal(again.code, 409);
    assert.equal(again.d.already, true);
    assert.equal(posts.length, 1, 'approved once only');
    assert.equal((await call(shop, { action: 'approve', id: 'SR-e2e-01' })).code, 401, 'a shop cannot approve');
  } finally { global.fetch = realFetch; }
});

test('a size can be in only one open recount per shop (else Loyverse would change twice)', () => {
  const ctx = load({});
  assert.equal(ctx.ownerRecountStart(OWNER, 'SR-over-01', 'Burmelin', PICK, '').success, true);
  const r = ctx.ownerRecountStart(OWNER, 'SR-over-02', 'Burmelin', [{ pid: 'B152', col: '30', sz: '58' }, { pid: 'B152', col: '30', sz: '60' }], '');
  assert.equal(r.success, false);
  assert.match(r.error, /1 size is already in an open recount for Burmelin/);
  assert.equal(ctx.ownerRecountStart(OWNER, 'SR-over-03', 'Nana', PICK, '').success, true, 'another shop is fine');
  ctx.ownerRecountClose(OWNER, 'SR-over-01', false);
  assert.equal(ctx.ownerRecountStart(OWNER, 'SR-over-04', 'Burmelin', PICK, '').success, true, 'after closing it, yes');
});

test('a recount of up to 250 sizes is taken', () => {
  const ctx = load({});
  const many = Array.from({ length: 160 }, (_, i) => ({ pid: 'F1165', col: String(i % 13), sz: String(29 + Math.floor(i / 13)) }));
  assert.equal(ctx.ownerRecountStart(OWNER, 'SR-big-001', 'Burmelin', many, '').lines, 160);
  assert.match(ctx.ownerRecountStart(OWNER, 'SR-big-002', 'Nana', many.concat(Array.from({ length: 91 }, (_, i) => ({ pid: 'X', col: '1', sz: String(i) }))), '').error, /At most 250/);
});
