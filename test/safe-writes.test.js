// Edits and deletes check the sheet row first; added rows are read back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rowMismatch, verifyWritten } = require('../api/_google');

const fakeSheets = (values) => ({ spreadsheets: { values: { get: async () => ({ data: { values } }) } } });
// 2026-11-05 as a Google Sheets serial number
const SERIAL = 46331;
const original = { date: '2026-11-05', shop: 'Bicasso 1', customer: '', category: 'Rent', cashIn: 0, bankIn: 0, cashOut: 0, bankOut: 8000, creditAmount: 0 };

test('an edit goes ahead when the row still holds the entry', async () => {
  const sheets = fakeSheets([[SERIAL, 'Bicasso 1', '', 'Rent', 'Expense', '', '', '', 8000, '']]);
  assert.equal(await rowMismatch(sheets, 10, original), null);
});

test('an edit is refused when rows moved and the row holds another entry', async () => {
  const sheets = fakeSheets([[SERIAL, 'Nana', '', 'Retail Sale', 'Income', 5000, '', '', '', '']]);
  assert.match(await rowMismatch(sheets, 10, original), /changed since Finance loaded it/);
});

test('an edit from a page without the original is refused', async () => {
  assert.match(await rowMismatch(fakeSheets([]), 10, undefined), /reload/);
});

test('added rows: a clash with another save is reported', async () => {
  const written = [['11/5/2026', 'Bicasso 1', '', 'Rent', null, '', '', '', 8000, '', 'App', 'note']];
  assert.equal(await verifyWritten(fakeSheets([['11/5/2026', 'Bicasso 1', '', 'Rent', 'Expense', '', '', '', '8,000', '', 'App']]), 20, written), null);
  assert.match(await verifyWritten(fakeSheets([['11/5/2026', 'Nana', '', 'Retail Sale', 'Income', '', '', '', '', '', 'Loyverse']]), 20, written), /same moment/);
});

// New rows: Google picks the row (append), searching column A only, filling the empty
// formula rows (OVERWRITE) instead of inserting new ones.
const appendSheets = (updatedRange, seen) => ({ spreadsheets: { values: { append: async (req) => { seen.push(req); return { data: { updates: { updatedRange } } }; } } } });
const { appendMasterRows } = require('../api/_google');

test('new rows are appended by Google, column A search, OVERWRITE', async () => {
  const seen = [];
  const rows = [['12/12/2026', 'Nana', '', 'Rent', null, '', '', '', '500', '', 'App', '']];
  assert.deepEqual(await appendMasterRows(appendSheets("'Master Entry'!A941:L941", seen), rows), { startRow: 941, endRow: 941 });
  assert.equal(seen[0].range, "'Master Entry'!A:A");
  assert.equal(seen[0].insertDataOption, 'OVERWRITE');
  assert.equal(seen[0].valueInputOption, 'USER_ENTERED');
  assert.equal(seen[0].requestBody.values, rows);
});

test('several rows: the row numbers Google chose come back', async () => {
  const rows = [['a'], ['b'], ['c']];
  assert.deepEqual(await appendMasterRows(appendSheets("'Master Entry'!A950:L952", []), rows), { startRow: 950, endRow: 952 });
  assert.deepEqual(await appendMasterRows(appendSheets("'Master Entry'!A960", []), [['a']]), { startRow: 960, endRow: 960 });
});

test('rows saved off column A or the wrong count are reported, not hidden', async () => {
  await assert.rejects(appendMasterRows(appendSheets("'Master Entry'!K941:V941", []), [['a']]), /unexpected place/);
  await assert.rejects(appendMasterRows(appendSheets("'Master Entry'!A941:L941", []), [['a'], ['b']]), /instead of 2/);
});

test('rows up to column O (Loyverse ID) go to Google unchanged, M and N left alone', async () => {
  const seen = [];
  const row = ['12/12/2026', 'Nana', '', 'Retail Sale', null, 500, '', '', '', '', 'Loyverse', 'note', null, null, 'r:abc'];
  assert.deepEqual(await appendMasterRows(appendSheets("'Master Entry'!A941:O941", seen), [row]), { startRow: 941, endRow: 941 });
  assert.deepEqual(seen[0].requestBody.values[0], row);
});
