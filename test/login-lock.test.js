// After 5 wrong passwords for one login, that login refuses every password for 10 minutes
// (apps-script/Code.gs, holdLoginTry). Phones with a token are not affected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');

// Made-up passwords, new each run (never a real one in the code)
const PW = { b1: crypto.randomUUID(), b2: crypto.randomUUID(), nana: crypto.randomUUID(), pal: crypto.randomUUID(), owner: crypto.randomUUID() };

function load() {
  const store = new Map();
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({
      getProperties: () => ({ PASS_BICASSO_1: PW.b1, PASS_BICASSO_2: PW.b2, PASS_BICASSO_NANA: PW.nana,
                              EMPLOYEE_PASS: PW.pal, OWNER_PASS: PW.owner, TOKEN_SECRET: 'test-secret',
                              BACKUP_CHECKED: 'always' }),
      getProperty: () => null, setProperty() {} }) },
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
  ctx.store = store;
  return ctx;
}
const shop = (ctx, storeName, password) => ctx.handleApi('verifyRetailStore', {}, { action: 'verifyRetailStore', storeName, password });
const owner = (ctx, password) => ctx.handleApi('verifyOwner', {}, { action: 'verifyOwner', password });

test('5 wrong passwords lock the shop login, even the right password is refused', () => {
  const ctx = load();
  for (let i = 0; i < 5; i++) assert.equal(shop(ctx, 'Bicasso Nana', 'guess' + i).success, false);
  const r = shop(ctx, 'Bicasso Nana', PW.nana);
  assert.equal(r.success, false);
  assert.equal(r.showError, true, 'the login screen shows the message');
  assert.match(r.error, /Too many wrong passwords for Bicasso Nana\. Wait 10 minutes/);
  // other logins are not locked
  assert.equal(shop(ctx, 'Bicasso 1', PW.b1).success, true);
  // after the 10 minutes (the counter expires) the right password works again
  ctx.store.clear();
  assert.equal(shop(ctx, 'Bicasso Nana', PW.nana).success, true);
});

test('a right password clears the wrong tries before the lock', () => {
  const ctx = load();
  for (let i = 0; i < 4; i++) shop(ctx, 'Bicasso Nana', 'typo' + i);
  assert.equal(shop(ctx, 'Bicasso Nana', PW.nana).success, true);
  for (let i = 0; i < 4; i++) shop(ctx, 'Bicasso Nana', 'typo' + i);
  assert.equal(shop(ctx, 'Bicasso Nana', PW.nana).success, true, 'counting started again from 0');
});

test('Owner login locks after 5 wrong passwords', () => {
  const ctx = load();
  for (let i = 0; i < 5; i++) assert.equal(owner(ctx, 'x' + i).success, false);
  const r = owner(ctx, PW.owner);
  assert.equal(r.success, false);
  assert.match(r.error, /the Office login/);
});

test('Palladium login (getOrders) locks after 5 wrong passwords', () => {
  const ctx = load();
  const pal = (p) => ctx.handleApi('getOrders', { password: p }, { action: 'getOrders', password: p });
  for (let i = 0; i < 5; i++) assert.equal(pal('x' + i).success, false);
  assert.equal(pal(PW.pal).locked, true);
});

test('Burmelin screen: a Bicasso 2 login (tries Bicasso 1 first) never builds up a lock', () => {
  const ctx = load();
  for (let i = 0; i < 20; i++) {
    assert.equal(shop(ctx, 'Bicasso 1', PW.b2).success, false);
    assert.equal(shop(ctx, 'Bicasso 2', PW.b2).success, true);
  }
});

test('Burmelin screen: 5 wrong passwords (each tried as Bicasso 1 then 2) lock both', () => {
  const ctx = load();
  for (let i = 0; i < 5; i++) { shop(ctx, 'Bicasso 1', 'g' + i); shop(ctx, 'Bicasso 2', 'g' + i); }
  assert.equal(shop(ctx, 'Bicasso 1', PW.b1).locked, true);
  assert.equal(shop(ctx, 'Bicasso 2', PW.b2).locked, true);
});

test('guessing through other requests (password sent as auth) counts too and gets locked', () => {
  const ctx = load();
  const read = (auth, authStore) => ctx.handleApi('getAllRetailStock', {}, { action: 'getAllRetailStock', auth, authStore });
  for (let i = 0; i < 5; i++) assert.equal(read('g' + i, 'Palladium').needLogin, true);
  assert.equal(read(PW.pal, 'Palladium').locked, true, 'right password refused while locked');
  // an unknown login name is counted against Palladium (it would be checked as Palladium)
  const ctx2 = load();
  for (let i = 0; i < 5; i++) ctx2.handleApi('getAllRetailStock', {}, { action: 'getAllRetailStock', auth: 'g' + i, authStore: 'Nobody' });
  assert.equal(ctx2.handleApi('getOrders', { password: PW.pal }, { action: 'getOrders', password: PW.pal }).locked, true);
});

test('a phone with a token keeps working while its login is locked', () => {
  const ctx = load();
  const token = ctx.issueToken('Bicasso Nana');
  for (let i = 0; i < 5; i++) shop(ctx, 'Bicasso Nana', 'g' + i);
  assert.equal(shop(ctx, 'Bicasso Nana', PW.nana).locked, true);
  const r = ctx.handleApi('whoAmI', {}, { action: 'whoAmI', token });
  assert.equal(r.success, true);
  assert.equal(r.login, 'Bicasso Nana');
});
