// Palladium "Add new item" (apps-script/Code.gs palladiumAddItem): a product, colour or size that is
// not in the Palladium Stock tab yet is added from the app, at the bottom of the tab, and logged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');

function setup(stockRows) {
  const pal = [['', '', '', '', '', ''], ['ID', 'Product ID', 'Category', 'Color', 'Size', 'Stock']].concat(stockRows);
  const history = [['Date/Time', 'Store', 'Product ID', 'Color', 'Size', 'Change', 'Before', 'After', 'Action', 'Reference', 'By']];
  const palSheet = {
    getName: () => 'Palladium Stock',
    getDataRange: () => ({ getValues: () => pal.map((r) => r.slice()) }),
    getRange: (r, c, nr, nc) => ({
      setValue: (v) => { pal[r - 1][c - 1] = v; },
      setNumberFormat() {},
      setValues: (v) => v.forEach((row, i) => {
        pal[r - 1 + i] = pal[r - 1 + i] || ['', '', '', '', '', ''];
        row.forEach((x, j) => { pal[r - 1 + i][c - 1 + j] = x; });
      }),
    }),
  };
  const histSheet = {
    getLastRow: () => history.length,
    getRange: (r, c, nr, nc) => ({
      setValues: (v) => v.forEach((row, i) => { history[r - 1 + i] = row; }),
      setNumberFormat() {},
      getValues: () => history.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + (nc || 1))),
    }),
  };
  const ss = { getSheets: () => [palSheet], getSheetByName: (n) => (n === 'Stock History' ? histSheet : n === 'Palladium Stock' ? palSheet : null) };
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ EMPLOYEE_PASS: 'pal-pass', OWNER_PASS: 'own-pass', PASS_BICASSO_NANA: 'nana-pass' }) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {},
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, pal, history };
}
const OWNER = { auth: 'own-pass', authStore: 'Owner' };
const PAL = { auth: 'pal-pass', authStore: 'Palladium' };
const ROWS = () => [['T90272448', 'T9027', 'Linen Shirt ', '24', '48', 6], ['T90272450', 'T9027', 'Linen Shirt ', '24', '50', 0]];
const plain = (x) => JSON.parse(JSON.stringify(x));

test('a new product is added at the bottom with its name, and every size is logged (0 pieces too)', () => {
  const { ctx, pal, history } = setup(ROWS());
  const r = ctx.palladiumAddItem(OWNER, ' t9027c ', 'Custom made T9027',
    [{ col: 'White', sz: '52', qty: 3 }, { col: 'White', sz: '54', qty: 0 }], 'came with T9027', 'Owner', 'AD-test01');
  assert.equal(r.success, true);
  assert.equal(r.isNew, true);
  assert.equal(r.added, 2);
  assert.equal(r.pcs, 3);
  assert.deepEqual(pal.slice(4), [['T9027CWhite52', 'T9027C', 'Custom made T9027', 'White', '52', 3], ['T9027CWhite54', 'T9027C', 'Custom made T9027', 'White', '54', 0]]);
  assert.equal(history.length, 3);
  const [, store, pid, col, sz, change, before, after, action, ref, by] = history[1];
  assert.deepEqual([store, pid, col, sz, change, before, after, action, ref, by],
    ['Palladium', 'T9027C', 'White', '52', 3, 0, 3, 'New item', 'AD-test01 · came with T9027', 'Owner (Office login)']);
  assert.equal(history[2][7], 0);
  // the app reads it back like any other product
  const inv = ctx.getInventory();
  assert.deepEqual(plain(inv.inventory.T9027C), { 'Color White': { 52: 3, 54: 0 } });
});

test('a new colour of a product already there keeps that product name (the typed name is ignored)', () => {
  const { ctx, pal, history } = setup(ROWS());
  const r = ctx.palladiumAddItem(PAL, 'T9027', 'whatever', [{ col: '200', sz: '48', qty: 5 }], '', 'Test Person', 'AD-test02');
  assert.equal(r.success, true);
  assert.equal(r.isNew, false);
  assert.deepEqual(pal[4], ['T902720048', 'T9027', 'Linen Shirt', '200', '48', 5]);
  assert.equal(history[1][8], 'New colour/size');
  assert.equal(history[1][10], 'Test Person (Palladium login)');
});

test('a size already in the tab is refused and nothing is written', () => {
  const { ctx, pal, history } = setup(ROWS());
  const r = ctx.palladiumAddItem(OWNER, 'T9027', '', [{ col: '24', sz: '50', qty: 4 }, { col: '24', sz: '52', qty: 1 }], '', 'Owner', 'AD-test03');
  assert.equal(r.success, false);
  assert.deepEqual(plain(r.already), [{ col: '24', sz: '50' }]);
  assert.equal(pal.length, 4);
  assert.equal(pal[3][5], 0);
  assert.equal(history.length, 1);
});

test('the same add sent twice (a retry) adds the rows only once', () => {
  const { ctx, pal } = setup(ROWS());
  const lines = [{ col: 'Bage', sz: '56', qty: 0 }];
  assert.equal(ctx.palladiumAddItem(OWNER, 'T9027C', 'Custom made T9027', lines, '', 'Owner', 'AD-retry1').success, true);
  const again = ctx.palladiumAddItem(OWNER, 'T9027C', 'Custom made T9027', lines, '', 'Owner', 'AD-retry1');
  assert.equal(again.alreadyDone, true);
  assert.equal(pal.length, 5);
});

test('checks: shops may not add, a new code needs a name, bad numbers and doubles are refused', () => {
  const { ctx, pal } = setup(ROWS());
  const one = [{ col: 'White', sz: '52', qty: 1 }];
  assert.equal(ctx.palladiumAddItem({ auth: 'nana-pass', authStore: 'Bicasso Nana' }, 'X1', 'X', one, '', 'X', 'AD-shop01').needLogin, true);
  assert.match(ctx.palladiumAddItem(OWNER, 'NEW1', '', one, '', 'Owner', 'AD-name01').error, /product name/);
  assert.match(ctx.palladiumAddItem(OWNER, 'NEW1', 'N', [{ col: 'White', sz: '52', qty: 1.5 }], '', 'Owner', 'AD-num001').error, /whole numbers/);
  assert.match(ctx.palladiumAddItem(OWNER, 'NEW1', 'N', [{ col: 'White', sz: '52', qty: 1 }, { col: 'white', sz: '52', qty: 2 }], '', 'Owner', 'AD-dup001').error, /twice/);
  assert.match(ctx.palladiumAddItem(OWNER, 'NEW1', 'N', one, '', '', 'AD-who001').error, /who counted/);
  assert.match(ctx.palladiumAddItem(OWNER, 'N', 'N', one, '', 'Owner', 'AD-code01').error, /code/);
  assert.equal(pal.length, 4);
});
