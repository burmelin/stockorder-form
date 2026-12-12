// GET  /api/advances?month=YYYY-MM — each staff member's salary, advances, salary taken and
//                                     what they owe for the month (view only: staff pay themselves)
// POST /api/advances { kind: 'salary', name, amount }        — set a person's monthly salary
// POST /api/advances { kind: 'owner', key, name }            — whose pay-out a row is
// POST /api/advances { kind: 'opening', name, amount, date } — an advance from before tracking
// POST /api/advances { kind: 'close', month, people: [{ name, shouldGet, took }] } — close a pay month
// POST /api/advances { kind: 'reopen', month }               — open the last closed month again
// See api/_advances.js for how advances are found and counted. Staff come from the Stock
// sheet's Staff tab: everyone, shops and Palladium.
const { SHEET_ID, MOCK, getSheetsClient, checkPin, readMasterEntry } = require('./_google');
const { localDate } = require('./_loyverse');
const { CLOSED_TAB, closedFromRows, ADVANCES_FROM, CUTS_FROM, OWNERS_TAB, OPENING_TAB, TAKEN_TAB, takenFromRows, ownersFromRows, openingsFromRows, SALARY_TAB, DEDUCTIONS_TAB, money, staffNamesFromRows, salariesFromRows, deductionsFromRows, advancesFor } = require('./_advances');
const { commissionByPerson } = require('./_commission');
const { staffFromStockRows, leaveDaysFromRows, savedDaysFromRows } = require('./commission');

const nextMonth = (m) => { const [y, n] = m.split('-').map(Number); const d = new Date(Date.UTC(y, n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const STOCK_SHEET_ID = process.env.STOCK_SHEET_ID || '1RsicbmRnmQYRZJE37sydQ2sxMxIzQXfk5ke4aB6ATBM';
const HEADERS = { [SALARY_TAB]: ['Name', 'Monthly salary'], [OWNERS_TAB]: ['Key', 'Name'], [OPENING_TAB]: ['Date', 'Name', 'Amount', 'Note'], [CLOSED_TAB]: ['Month', 'Name', 'Should get', 'Took', 'Closed on'] };

// Reads a whole tab, making it (with its header row) the first time
async function readTab(sheets, tab) {
  const cols = 'A1:' + 'ABCDE'[HEADERS[tab].length - 1];
  try {
    return (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${tab}'!${cols}` })).data.values || [];
  } catch (err) {
    if (!/Unable to parse range/i.test(err.message || '')) throw err;
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] } });
    const values = [HEADERS[tab]];
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `'${tab}'!A1`, valueInputOption: 'RAW', requestBody: { values } });
    return values;
  }
}

// { kind: 'owner', key, name }: whose advance a row is, when its note doesn't say clearly
// { kind: 'opening', name, amount, date, note }: an advance from before tracking started
async function saveExtra(req, res) {
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) return res.status(400).json({ error: 'name is required' });
  let tab, row, sameRow = null;
  if (b.kind === 'owner') {
    const key = String(b.key || '').slice(0, 300);
    if (!/^\d{4}-\d{2}-\d{2}\|/.test(key)) return res.status(400).json({ error: 'key is required' });
    tab = OWNERS_TAB; row = [key, name]; sameRow = (r) => String(r[0] || '').trim() === key;
  } else {
    const amount = money(b.amount), date = String(b.date || '');
    if (!amount || amount > 10000000) return res.status(400).json({ error: 'Enter the amount' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Date must be YYYY-MM-DD' });
    tab = OPENING_TAB; row = [date, name, amount, String(b.note || '').trim().slice(0, 200)];
  }
  if (MOCK) return res.json({ ok: true, mock: true });
  try {
    const sheets = getSheetsClient();
    const values = await readTab(sheets, tab);
    const i = sameRow ? values.findIndex((r, n) => n > 0 && sameRow(r)) : -1;
    const last = 'ABCD'[row.length - 1];
    if (i > 0) await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `'${tab}'!A${i + 1}:${last}${i + 1}`, valueInputOption: 'RAW', requestBody: { values: [row] } });
    else await sheets.spreadsheets.values.append({ spreadsheetId: SHEET_ID, range: `'${tab}'!A:${last}`, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', requestBody: { values: [row] } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not save: ' + err.message });
  }
}

// Close a pay month (Payday → Close): saves each person's "should get" as it is now, so later
// commission changes don't move it, and the day it was closed. Months close oldest first, from
// CUTS_FROM on, never a month still to come. Reopen = take the last closed month out again.
async function closeMonth(req, res) {
  const b = req.body || {};
  const month = String(b.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
  const today = localDate(Date.now());
  if (b.kind === 'close') {
    if (month < CUTS_FROM) return res.status(400).json({ error: 'Months before December 2026 are not closed in the app' });
    if (month > today.slice(0, 7)) return res.status(400).json({ error: 'This month has not started yet' });
  }
  const people = (Array.isArray(b.people) ? b.people : []).slice(0, 200)
    .map((p) => ({ name: String((p && p.name) || '').trim().slice(0, 100), shouldGet: money(p && p.shouldGet), took: money(p && p.took) }))
    .filter((p) => p.name);
  if (MOCK) return res.json({ ok: true, mock: true });
  try {
    const sheets = getSheetsClient();
    const values = await readTab(sheets, CLOSED_TAB);
    const closed = closedFromRows(values.slice(1));
    const months = Object.keys(closed).sort();
    if (b.kind === 'close') {
      if (closed[month]) return res.status(400).json({ error: 'This month is already closed' });
      let prev = month.slice(0, 4) + '-' + String(+month.slice(5) - 1).padStart(2, '0');
      if (month.endsWith('-01')) prev = `${+month.slice(0, 4) - 1}-12`;
      if (prev >= CUTS_FROM && !closed[prev]) return res.status(400).json({ error: 'Close the month before first' });
      const rows = (people.length ? people : [{ name: '', shouldGet: 0, took: 0 }]).map((p) => [month, p.name, p.shouldGet, p.took, today]);
      await sheets.spreadsheets.values.append({ spreadsheetId: SHEET_ID, range: `'${CLOSED_TAB}'!A:E`, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', requestBody: { values: rows } });
      return res.json({ ok: true, closedOn: today });
    }
    if (!closed[month]) return res.status(400).json({ error: 'This month is not closed' });
    if (months[months.length - 1] !== month) return res.status(400).json({ error: 'Open the later months again first' });
    const keep = values.filter((r, i) => i === 0 || String(r[0] || '').trim() !== month);
    await sheets.spreadsheets.values.clear({ spreadsheetId: SHEET_ID, range: `'${CLOSED_TAB}'!A:E` });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `'${CLOSED_TAB}'!A1`, valueInputOption: 'RAW', requestBody: { values: keep } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not save: ' + err.message });
  }
}

async function save(req, res) {
  const b = req.body || {};
  if (b.kind === 'owner' || b.kind === 'opening') return saveExtra(req, res);
  if (b.kind === 'close' || b.kind === 'reopen') return closeMonth(req, res);
  const name = String(b.name || '').trim().slice(0, 100);
  const amount = money(b.amount);
  if (!name) return res.status(400).json({ error: 'name is required' });
  if (b.kind !== 'salary') return res.status(400).json({ error: 'kind must be salary, owner, opening, close or reopen' });
  if (amount > 10000000) return res.status(400).json({ error: 'That amount is too large' });
  if (MOCK) return res.json({ ok: true, mock: true });
  try {
    const sheets = getSheetsClient();
    const tab = SALARY_TAB;
    const values = await readTab(sheets, tab);
    const i = values.findIndex((r, n) => n > 0 && String(r[0] || '').trim() === name);
    if (i > 0) {
      await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `'${tab}'!B${i + 1}`, valueInputOption: 'RAW', requestBody: { values: [[amount]] } });
    } else {
      await sheets.spreadsheets.values.append({ spreadsheetId: SHEET_ID, range: `'${tab}'!A:B`, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', requestBody: { values: [[name, amount]] } });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not save: ' + err.message });
  }
}

module.exports = async function handler(req, res) {
  if (!(await checkPin(req, res))) return;
  if (req.method === 'POST') return save(req, res);
  const month = String((req.query || {}).month || localDate(Date.now()).slice(0, 7));
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });

  if (MOCK) {
    const rows = [
      { row: 40, date: `${month}-05`, shop: 'Bicasso 1', category: 'Salary', cashOut: 2000, bankOut: 0, notes: 'Kumar Giri Advance · 14:10' },
      { row: 41, date: `${month}-12`, shop: 'Nana', category: 'Salary', cashOut: 1000, bankOut: 0, notes: 'Kumar advance · 19:02' },
      { row: 42, date: `${month}-28`, shop: 'Bicasso 2', category: 'Salary', cashOut: 16000, bankOut: 0, notes: 'Kumar Giri salary · 20:41' },
      { row: 43, date: `${month}-28`, shop: 'Bicasso 1', category: 'Salary', cashOut: 18000, bankOut: 0, notes: 'Pyone Cho salary · 21:02' },
      { row: 44, date: `${month}-29`, shop: 'Palladium', category: 'Salary', cashOut: 22000, bankOut: 0, notes: 'Sonu Salary' },
    ];
    const names = ['Pyone Cho', 'Sunil GTM', 'Kumar Giri', 'Sub Kumar', 'Bharati'];
    return res.json({ ...advancesFor(rows, names, { 'Kumar Giri': 15000, 'Pyone Cho': 16000 }, [], month, '', { openings: [{ date: '2026-10-20', name: 'Kumar Giri', amount: 1000, note: 'earlier advance' }], today: localDate(Date.now()) }), staffNote: '', mock: true,
      closable: month >= CUTS_FROM && month <= localDate(Date.now()).slice(0, 7) ? month : '', lastClosed: '' });
  }

  try {
    const sheets = getSheetsClient();
    const soft = (p) => p.then((r) => r, (err) => ({ err }));
    const [master, stock, salaries, deductions, owners, openings, leave, daysOff, taken, closedRows] = await Promise.all([
      readMasterEntry(sheets),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: STOCK_SHEET_ID, range: "'Staff'!A1:J60" })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${SALARY_TAB}'!A2:B` })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${DEDUCTIONS_TAB}'!A2:C` })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${OWNERS_TAB}'!A2:B` })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${OPENING_TAB}'!A2:D` })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: STOCK_SHEET_ID, range: "'Leave'!A1:K" })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'Commission Days Off'!A2:C" })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${TAKEN_TAB}'!A2:D` })),
      soft(sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${CLOSED_TAB}'!A2:E` })),
    ]);
    const closed = closedRows.err ? {} : closedFromRows(closedRows.data.values || []);
    let names = [], staffNote = '';
    if (stock.err) {
      staffNote = 'Staff are read from the Staff tab of the Stock sheet, but the finance app can\'t open it ('
        + (stock.err.code || stock.err.message) + ').';
    } else {
      names = staffNamesFromRows(stock.data.values || []);
    }
    // Each month's commission since advance paybacks started, to compare with what people took
    const commissions = {};
    let shopStaff = null;
    try { shopStaff = stock.err ? null : staffFromStockRows(stock.data.values || []); } catch (e) { shopStaff = null; }
    if (shopStaff) {
      for (let m = CUTS_FROM; m <= month; m = nextMonth(m)) {
        commissions[m] = commissionByPerson(master.rows, m, shopStaff, {
          leave: leave.err ? {} : leaveDaysFromRows(leave.data.values || [], m),
          saved: daysOff.err ? {} : savedDaysFromRows(daysOff.data.values || [], m),
        });
      }
    }
    res.json({
      ...advancesFor(master.rows, names,
        salaries.err ? {} : salariesFromRows(salaries.data.values || []),
        deductions.err ? [] : deductionsFromRows(deductions.data.values || []), month, ADVANCES_FROM, {
          owners: owners.err ? {} : ownersFromRows(owners.data.values || []),
          openings: openings.err ? [] : openingsFromRows(openings.data.values || []),
          taken: taken.err ? [] : takenFromRows(taken.data.values || []),
          commissions, today: localDate(Date.now()), closed,
        }),
      advancesFrom: ADVANCES_FROM,
      // Oldest month that can be closed now, and the last closed one (can be opened again)
      closable: (() => { let m = CUTS_FROM; while (closed[m]) m = nextMonth(m); return m <= localDate(Date.now()).slice(0, 7) ? m : ''; })(),
      lastClosed: Object.keys(closed).sort().pop() || '',
      staffNote, mock: false,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to read spreadsheet: ' + err.message });
  }
};
