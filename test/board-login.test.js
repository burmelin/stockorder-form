// The Board login (/board/ page, 14 Dec 2026): the owner's partners type one password and then
// LOOK at the Office pages. Nothing they send may change anything, and their login must never
// open the Office, a shop or Palladium. Apps Script (Code.gs) checks the password and tokens;
// the Vercel routes (api/_google.js checkPin) let the Board through only on routes marked
// boardMayRead, and only for GET.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

// Not sample mode: the gate must really ask the (fake) Apps Script server
process.env.GOOGLE_PRIVATE_KEY = 'fake key with client_email';

const ROOT = path.join(__dirname, '..');
const CODE = fs.readFileSync(path.join(ROOT, 'apps-script/Code.gs'), 'utf8');

// Made-up passwords, new each run (never a real one in the code)
const rnd = () => crypto.randomUUID();
function load(extra = {}) {
  const PW = { b1: rnd(), b2: rnd(), nana: rnd(), pal: rnd(), owner: rnd(), board: rnd(), ...extra };
  const store = new Map();
  const props = { PASS_BICASSO_1: PW.b1, PASS_BICASSO_2: PW.b2, PASS_BICASSO_NANA: PW.nana,
                  EMPLOYEE_PASS: PW.pal, OWNER_PASS: PW.owner, TOKEN_SECRET: 'test-secret', BACKUP_CHECKED: 'always' };
  if (PW.board) props.BOARD_PASS = PW.board;
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => props, getProperty: () => null, setProperty() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => null }), flush() {} },
    CacheService: { getScriptCache: () => ({
      get: (k) => (store.has(k) ? store.get(k) : null), put: (k, v) => store.set(k, v), remove: (k) => store.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => JSON.parse(t) }) },
    Utilities: {
      computeHmacSha256Signature: (t, k) => crypto.createHmac('sha256', k).update(t).digest(),
      base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64url'),
      base64DecodeWebSafe: (s) => Buffer.from(s, 'base64url'),
      newBlob: (b) => ({ getDataAsString: () => Buffer.from(b).toString() }),
      formatDate: () => 'always',
    },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok' },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  ctx.PW = PW;
  return ctx;
}
const call = (ctx, action, body) => ctx.handleApi(action, {}, { action, ...body });
const boardLogin = (ctx, password) => call(ctx, 'verifyBoard', { password });

test('the Board password logs in and gets a token for the Board login', () => {
  const ctx = load();
  const r = boardLogin(ctx, ctx.PW.board);
  assert.equal(r.success, true);
  assert.ok(r._token, 'a 30-day token, so the phone stays logged in');
  assert.equal(call(ctx, 'whoAmI', { token: r._token }).login, 'Board');
  assert.equal(boardLogin(ctx, 'wrong').success, false);
  assert.equal(boardLogin(ctx, ctx.PW.owner).success, false, 'the Office password is not the Board password');
});

test('a Board token never opens the Office, a shop or Palladium', () => {
  const ctx = load();
  const token = boardLogin(ctx, ctx.PW.board)._token;
  assert.equal(call(ctx, 'verifyOwner', { token }).success, false, 'Finance asks verifyOwner: the Board is not the Office');
  for (const action of ['getInventory', 'getAllRetailStock', 'getStockHistory', 'getSalesReport']) {
    assert.equal(call(ctx, action, { token }).success, false, action);
  }
  for (const action of ['ownerDecideLeave', 'ownerAddLeave', 'ownerEditLeave', 'ownerRemoveLeave', 'ownerSaveStaff', 'ownerDeleteStaff']) {
    assert.equal(call(ctx, action, { token }).error, 'Owner only.', action);
  }
  for (const action of ['markDone', 'deleteOrder', 'palladiumSell', 'palladiumRecount']) {
    assert.notEqual(call(ctx, action, { token }).success, true, action);
  }
  // may READ the leave list and the Needs-you list (the Office pages show them)
  const body = { auth: ctx.PW.board, authStore: 'Board' };
  assert.equal(ctx.isOfficeViewer(body), true);
  assert.equal(ctx.isOfficeViewer({ auth: ctx.PW.board, authStore: 'Bicasso 1' }), false);
  assert.equal(ctx.isOfficeViewer({ auth: ctx.PW.nana, authStore: 'Board' }), false);
});

test('Board login locks after 5 wrong passwords, like the others', () => {
  const ctx = load();
  for (let i = 0; i < 5; i++) assert.equal(boardLogin(ctx, 'guess' + i).success, false);
  const r = boardLogin(ctx, ctx.PW.board);
  assert.equal(r.success, false);
  assert.equal(r.locked, true);
  assert.match(r.error, /Too many wrong passwords for the Board login\. Wait 10 minutes/);
  assert.equal(call(ctx, 'verifyOwner', { password: ctx.PW.owner }).success, true, 'the Office login is not locked');
});

test('a Board password equal to another login\'s does not work at all', () => {
  for (const same of ['owner', 'pal', 'b1', 'nana']) {
    const pw = rnd();
    const c = load({ [same]: pw, board: pw });
    const r = boardLogin(c, pw);
    assert.equal(r.success, false, same);
    assert.match(r.error, /same as another login/, same);
    assert.equal(c.passwordOf('Board'), null, 'no Board token can be made or read');
  }
});

test('no Board password yet: says where to type one', () => {
  const ctx = load({ board: '' });
  const r = boardLogin(ctx, 'anything');
  assert.equal(r.success, false);
  assert.match(r.error, /Logins tab, row "Board"/);
});

// ── Vercel side: the gate, with a fake Apps Script server answering from Code.gs ──
function fakeServer(ctx) {
  const json = (x) => ({ ok: true, status: 200, json: async () => x });
  global.fetch = async (url, opts = {}) => {
    const b = JSON.parse(opts.body);
    return json(call(ctx, b.action, b));
  };
}
function res() {
  return { code: 200, body: null, status(c) { this.code = c; return this; }, json(d) { this.body = d; return this; } };
}

test('checkPin: the Board may only GET routes marked boardMayRead', async () => {
  const ctx = load();
  const realFetch = global.fetch;
  fakeServer(ctx);
  try {
    const { checkPin } = require('../api/_google');
    const board = boardLogin(ctx, ctx.PW.board)._token;
    const office = call(ctx, 'verifyOwner', { password: ctx.PW.owner })._token;
    const shop = call(ctx, 'verifyRetailStore', { storeName: 'Bicasso Nana', password: ctx.PW.nana })._token;
    const req = (token, method) => ({ method, headers: { 'x-owner-token': token } });

    let r = res(); const read = req(board, 'GET');
    assert.equal(await checkPin(read, r, { boardMayRead: true }), true);
    assert.equal(read.boardView, true);
    for (const method of ['POST', 'PUT', 'DELETE']) {
      r = res();
      assert.equal(await checkPin(req(board, method), r, { boardMayRead: true }), false, method);
      assert.equal(r.code, 403);
      assert.match(r.body.error, /View only/);
    }
    r = res();
    assert.equal(await checkPin(req(board, 'GET'), r), false, 'a route not marked for the Board');
    assert.equal(r.code, 403);

    r = res();
    assert.equal(await checkPin(req(office, 'POST'), r), true, 'the Office still can do everything');
    r = res();
    assert.equal(await checkPin(req(shop, 'GET'), r, { boardMayRead: true }), false, 'a shop login is not the Board');
    assert.equal(r.code, 401);
  } finally { global.fetch = realFetch; }
});

test('only reading routes let the Board in; routes that write never do', () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, 'api', f), 'utf8');
  for (const f of ['dashboard.js', 'transactions.js', 'commission.js', 'advances.js', 'timecards.js', 'bank-deposits.js', '_cardreceipts.js']) {
    assert.match(src(f), /checkPin\(req, res, \{ boardMayRead: true \}\)/, f);
  }
  for (const f of ['transaction.js', 'batch.js', 'loyverse-sync.js', 'drawer.js']) {
    assert.doesNotMatch(src(f), /boardMayRead|isBoardRequest/, f);
  }
  // shop-stock: the Board only in the GET part, after every POST has been handled
  const ss = src('shop-stock.js');
  assert.ok(ss.indexOf('isBoardRequest(req)') > ss.indexOf("if (req.method !== 'GET')"));
});

test('/board/ is its own page: Board password only, no shop logins, opens the Office pages in look-only mode', () => {
  const html = fs.readFileSync(path.join(ROOT, 'board/index.html'), 'utf8');
  assert.match(html, /action: 'verifyBoard'/);
  assert.doesNotMatch(html, /verifyRetailStore|verifyOwner|getOrders|Bicasso|Palladium/);
  assert.match(html, /\/finance\/\?view=board/);
  assert.doesNotMatch(html, /rel="manifest"/, 'its home-screen icon must open /board/, not the staff login');
  const app = fs.readFileSync(path.join(ROOT, 'finance/app.js'), 'utf8');
  assert.match(app, /if \(VIEW_ONLY && String\(opts\.method \|\| 'GET'\)\.toUpperCase\(\) !== 'GET'\) throw/);
  const fin = fs.readFileSync(path.join(ROOT, 'finance/index.html'), 'utf8');
  for (const id of ['addEntryBtn', 'floatBox', 'lvCard', 'payClose', 'advAddBox']) {
    assert.match(fin, new RegExp(`id="${id}"[^>]*data-edit`), id);
  }
  assert.match(fin, /class="leave-btns" data-edit/);
  assert.match(fin, /class="ghost-btn clock-upload" data-edit/);
});
