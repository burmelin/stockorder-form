// The 7 AM daily statement email (apps-script/Code.gs + finance/statement.js, which the deploy
// copies into the script): who it goes to, which day, the same numbers as the Finance page,
// sent once a day, and the trigger installs itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');
const STATEMENT = fs.readFileSync(path.join(__dirname, '../finance/statement.js'), 'utf8');
const Statement = require('../finance/statement.js');

function fakeSheet(rows) {
  const grid = rows.map((r) => r.slice());
  const sh = {
    grid,
    getLastRow: () => grid.length,
    setFrozenRows() {},
    getRange(row, col, nr = 1, nc = 1) {
      if (typeof row === 'string') { // 'A2:F30'
        const m = row.match(/^([A-Z])(\d+):([A-Z])(\d+)$/);
        col = m[1].charCodeAt(0) - 64; nc = m[3].charCodeAt(0) - 64 - col + 1;
        const r0 = +m[2]; nr = Math.max(0, Math.min(+m[4], grid.length) - r0 + 1); row = r0;
      }
      const range = {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => ((grid[row - 1 + i] || [])[col - 1 + j] ?? ''))),
        setValues(v) { v.forEach((r, i) => r.forEach((x, j) => { (grid[row - 1 + i] = grid[row - 1 + i] || [])[col - 1 + j] = x; })); return range; },
        setValue(x) { return range.setValues([[x]]); },
        setFontWeight: () => range,
      };
      return range;
    },
  };
  return sh;
}

// Bangkok midnight of a date, as Sheets gives a date cell
const bkk = (iso) => new Date(iso + 'T00:00:00+07:00');

function setup({ emails = ['a@x.com', 'b@y.com', 'not an email', ''], syncOk = true, now = '2026-12-14T00:30:00Z' } = {}) {
  const master = [['Date', 'Shop', 'Customer', 'Category', 'Type', 'Cash In', 'Bank In', 'Cash Out', 'Bank Out', 'Credit', 'By', 'Notes'],
    [bkk('2026-12-12'), 'Bicasso 1', '', 'Opening Balance', 'Transfer', 1000, 0, 0, 0, 0, '', ''],
    [bkk('2026-12-13'), 'Bicasso 1', '', 'Retail Sale', 'Income', 3000, 5000, 0, 0, 0, 'Loyverse', 'POS [3000|5000|0]'],
    [bkk('2026-12-13'), 'Bicasso 1', '', 'Other Expense', 'Expense', 0, 0, 200, 0, 0, '', 'water'],
    [bkk('2026-12-14'), 'Bicasso 1', '', 'Retail Sale', 'Income', 999, 0, 0, 0, 0, '', 'today, not in yesterday'],
  ];
  const lists = [['Category', 'Type', '', 'Shop', 'Customer', 'Customer shop'],
    ['Retail Sale', 'Income', '', 'Bicasso 1', '', ''], ['Other Expense', 'Expense', '', 'Palladium', '', ''],
    ['Opening Balance', 'Transfer', '', '', '', '']];
  const syncWhen = syncOk ? '2026-12-13T23:05:00.000Z' : '2026-12-12T23:05:00.000Z';
  const fin = { 'Master Entry': fakeSheet(master), Lists: fakeSheet(lists), 'Sync Log': fakeSheet([['When', 'Result'], [syncWhen, 'OK']]) };
  const stock = {};
  if (emails) stock['Daily Email'] = fakeSheet([['Send to', 'Last sent']].concat(emails.map((e) => [e, ''])));
  const ss = { getSheetByName: (n) => stock[n] || null, insertSheet: (n) => (stock[n] = fakeSheet([])) };
  const finSS = { getSheetByName: (n) => fin[n] || null };
  const props = { FINANCE_SHEET_ID: 'fin1' };
  const sent = [], triggers = [];
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return new RealDate(now).getTime(); } }
  const ctx = {
    Date: FakeDate,
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }), getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: (id) => { assert.equal(id, 'fin1'); return finSS; } },
    DriveApp: { getFileById: (id) => ({ getId: () => id }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok', getEffectiveUser: () => ({ getEmail: () => 'owner@x.com' }) },
    Utilities: {
      formatDate: (d, tz, f) => (f === 'yyyy-MM-dd' ? new RealDate(d.getTime() + 7 * 3600000).toISOString().slice(0, 10) : 'stamp'),
      newBlob: (content, type, name) => ({ getAs: (t) => ({ setName: (n) => ({ name: n, type: t, from: content }) }) }),
      getUuid: () => 'u',
    },
    GmailApp: { sendEmail: (to, subject, body, opts) => sent.push({ to, subject, body, opts }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((h) => ({ getHandlerFunction: () => h })),
      newTrigger: (h) => ({ timeBased: () => ({ everyDays: () => ({ atHour: (hr) => ({ create: () => triggers.push(h + '@' + hr) }) }) }) }),
    },
    console,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(STATEMENT, ctx);   // as the deploy does: Statement.gs next to Code.gs
  vm.runInContext(CODE, ctx);
  return { ctx, sent, props, triggers, stock };
}

test('sends yesterday (Bangkok) to every address in the tab, with the PDF, once a day', () => {
  // 00:30 UTC on 14 Dec = 7:30 AM in Bangkok
  const { ctx, sent, stock } = setup();
  const r = ctx.sendStatementEmail(false);
  assert.equal(r.success, true);
  assert.equal(r.day, '2026-12-13');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'a@x.com,b@y.com');
  assert.equal(sent[0].subject, 'Burmelin Daily Statement — Sun 13 Dec 2026');
  assert.equal(sent[0].opts.attachments[0].name, 'Burmelin-statement-2026-12-13.pdf');
  assert.equal(sent[0].opts.attachments[0].type, 'application/pdf');
  const html = sent[0].opts.htmlBody;
  assert.match(html, /Daily statement/);
  assert.match(html, /Sun 13 Dec 2026/);
  assert.match(html, /water/);
  assert.doesNotMatch(html, /today, not in yesterday/);
  assert.doesNotMatch(html, /\[3000\|5000\|0\]/, 'the import stamp is hidden as on the Finance page');
  assert.doesNotMatch(html, /has not finished today/);
  assert.match(sent[0].body, /Sales ฿8,000/);
  assert.match(stock['Daily Email'].grid[1][1], /13 Dec 2026 sent .* to 2/);

  assert.equal(ctx.sendStatementEmail(false).skipped, 'already sent');
  assert.equal(sent.length, 1);
  ctx.sendStatementEmailNow();   // by hand: sends again
  assert.equal(sent.length, 2);
});

test('the email shows the same statement as the Finance page', () => {
  const { ctx, sent } = setup();
  ctx.sendStatementEmail(false);
  const tx = [
    { row: 2, date: '2026-12-12', shop: 'Bicasso 1', customer: '', category: 'Opening Balance', type: 'Transfer', cashIn: 1000, bankIn: 0, cashOut: 0, bankOut: 0, creditAmount: 0, notes: '' },
    { row: 3, date: '2026-12-13', shop: 'Bicasso 1', customer: '', category: 'Retail Sale', type: 'Income', cashIn: 3000, bankIn: 5000, cashOut: 0, bankOut: 0, creditAmount: 0, notes: 'POS' },
    { row: 4, date: '2026-12-13', shop: 'Bicasso 1', customer: '', category: 'Other Expense', type: 'Expense', cashIn: 0, bankIn: 0, cashOut: 200, bankOut: 0, creditAmount: 0, notes: 'water' },
    { row: 5, date: '2026-12-14', shop: 'Bicasso 1', customer: '', category: 'Retail Sale', type: 'Income', cashIn: 999, bankIn: 0, cashOut: 0, bankOut: 0, creditAmount: 0, notes: 'today, not in yesterday' },
  ];
  const lists = { shops: ['Bicasso 1', 'Palladium'], customers: [], categories: [{ name: 'Retail Sale', type: 'Income' }, { name: 'Other Expense', type: 'Expense' }, { name: 'Opening Balance', type: 'Transfer' }] };
  const s = Statement.build(tx, lists, '2026-12-13', '2026-12-13');
  s.madeAt = new Date('2026-12-14T00:30:00Z');
  assert.ok(sent[0].opts.htmlBody.includes(Statement.html(s)));
});

test('warns in the email when the 6 AM import has not run today', () => {
  const { ctx, sent } = setup({ syncOk: false });
  ctx.sendStatementEmail(false);
  assert.match(sent[0].opts.htmlBody, /6 AM Loyverse import has not finished today/);
});

test('no addresses: nothing is sent; a failure emails the owner', () => {
  const { ctx, sent } = setup({ emails: [] });
  assert.equal(ctx.sendStatementEmail(false).success, false);
  assert.equal(sent.length, 0);
  const b = setup();
  b.ctx.financeForStatement = () => { throw new Error('sheet gone'); };
  b.ctx.dailyStatementEmail();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].to, 'owner@x.com');
  assert.match(b.sent[0].subject, /NOT sent/);
  assert.match(b.stock['Daily Email'].grid[1][1], /FAILED/);
});

test('the 7 AM trigger and the tab install themselves once', () => {
  const { ctx, triggers, stock } = setup({ emails: null });
  ctx.ensureStatementEmailTrigger();
  ctx.ensureStatementEmailTrigger();
  assert.deepEqual(triggers, ['dailyStatementEmail@7']);
  assert.ok(stock['Daily Email']);
  assert.equal(stock['Daily Email'].grid[0][0], 'Send to (one email per row)');
});
