// GET /api/dashboard — live totals computed from the Master Entry tab.
// Mirrors the spreadsheet's own Dashboard formulas exactly.
const { askScript, readMasterEntry, lastSync, SHEET_ID, MOCK, MOCK_CUSTOMER_SHOPS, getSheetsClient, checkPin, serialToDate, num, customerShopMap } = require('./_google');

const { needsList, sheetHealth } = require('./_needs');
const { WEBSITE, ORDERS_TAB, websiteNeeds } = require('./_stripe');

const COLLECTION = 'Collection (to Palladium)';

// GET /api/dashboard?needs=1 — the "Needs you" list on Home (see _needs.js). Its own request,
// because asking the Stock sheet takes a few seconds and Home shouldn't wait for it.
async function needsYou(req, res) {
  if (MOCK) {
    // sample mode (no Google key, on a computer): a made-up list so the card can be seen
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    return res.json({ mock: true, items: needsList({
      deliveries: [{ orderId: 'ORD-1712', shop: 'Burmelin', done: ago(95), pcs: 24, status: 'Failed: Loyverse did not answer', problem: 'failed' }],
      transfers: [{ id: 'T1', from: 'Nana', to: 'Burmelin', sent: ago(40), pcs: 3, status: 'Moving 12/12 13:20', problem: 'stuck' }],
      sales: [{ ref: 'PSsample01', when: ago(180), pcs: 2, items: ['T9027 3/50 ×2'] }],
    }, []) });
  }
  try {
    const sheets = getSheetsClient();
    const [script, master, props, webTab] = await Promise.all([
      askScript('ownerNeedsYou', { token: String(req.headers['x-owner-token'] || '').trim() }),
      readMasterEntry(sheets),
      sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: 'properties(locale,timeZone)' })
        .then((r) => r.data.properties).catch((err) => { console.error(err); return null; }),
      // website items whose stock did not come off Palladium (no tab yet = no website orders)
      sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${ORDERS_TAB}'!A2:I` }).then((r) => r.data.values || []).catch(() => []),
    ]);
    const health = sheetHealth(props, master).concat(websiteNeeds(webTab));
    if (!script || script.success !== true) {
      // an Apps Script from before this list (it is deployed by itself after a merge)
      return res.json({ items: health, note: (script && script.error) || 'The stock list could not be read' });
    }
    return res.json({ items: needsList(script, master.rows).concat(health) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Could not check: ' + err.message });
  }
}

// POST /api/dashboard?byhand=1 { orderId } — the owner added a delivery's missing sizes to
// Loyverse by hand; the order is marked so "Needs you" stops showing it. The Board can't
// (checkPin lets the Board through for GET only).
async function byHandDone(req, res) {
  const orderId = String((req.body && req.body.orderId) || '').trim();
  if (!orderId) return res.status(400).json({ error: 'orderId is missing' });
  if (MOCK) return res.json({ success: true, mock: true });
  try {
    const r = await askScript('ownerByHandDone', { token: String(req.headers['x-owner-token'] || '').trim(), orderId });
    if (!r || r.success !== true) return res.status(400).json({ error: (r && r.error) || 'Could not save' });
    return res.json(r);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Could not save: ' + err.message });
  }
}

// Days without a payment before a credit customer shows as overdue. Accounts kept at a
// shop other than Palladium (Nana's neighbour-card account) are settled weekly, not monthly.
const overdueDays = (shop) => (shop && shop !== 'Palladium' ? 7 : 30);

module.exports = async function handler(req, res) {
  if (!(await checkPin(req, res, { boardMayRead: true }))) return;

  if (req.query && req.query.byhand && req.method === 'POST') return byHandDone(req, res);
  if (req.query && req.query.needs) return needsYou(req, res);
  if (MOCK) return res.json(mockData());

  try {
    const sheets = getSheetsClient();
    const syncing = process.env.LOYVERSE_TOKEN ? lastSync(sheets) : Promise.resolve(null);
    const resp = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: SHEET_ID,
      ranges: ["'Master Entry'!A2:L", "'Lists'!A2:F30"],
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
    });

    const rows = resp.data.valueRanges[0].values || [];
    const listRows = resp.data.valueRanges[1].values || [];

    const shops = [];
    const customers = [];
    const categories = [];
    for (const r of listRows) {
      if (r[0]) categories.push({ name: String(r[0]), type: String(r[1] || '') });
      if (r[3]) shops.push(String(r[3]));
      if (r[4]) customers.push(String(r[4]));
    }
    const customerShops = customerShopMap(listRows.map((r) => [r[4], r[5]]));

    // Column indexes (0-based within A2:L): A date, B shop, C customer, D category,
    // E type, F cashIn, G bankIn, H cashOut, I bankOut, J creditAmt, K enteredBy, L notes
    // The website's money is in its own bank account (Stripe pays out there, not to KBank),
    // so rows of shop Website count in Website Bank, never in Bank.
    let totalCashIn = 0, totalCashOutNonCollection = 0, totalBankIn = 0, totalBankOut = 0, websiteBank = 0;
    const shopCash = Object.fromEntries(shops.map((s) => [s, 0]));
    const credit = Object.fromEntries(customers.map((c) => [c, { sales: 0, payments: 0, lastPayment: null }]));

    for (const r of rows) {
      const shop = String(r[1] || '');
      const customer = String(r[2] || '');
      const category = String(r[3] || '');
      const cashIn = num(r[5]), bankIn = num(r[6]), cashOut = num(r[7]), bankOut = num(r[8]), creditAmt = num(r[9]);

      totalCashIn += cashIn;
      if (shop === WEBSITE) websiteBank += bankIn - bankOut;
      else { totalBankIn += bankIn; totalBankOut += bankOut; }
      if (category !== COLLECTION) totalCashOutNonCollection += cashOut;

      if (shop in shopCash) {
        shopCash[shop] += cashIn - cashOut;
        if (category === COLLECTION && shop !== 'Palladium' && 'Palladium' in shopCash) {
          shopCash['Palladium'] += cashOut; // collected cash lands in the hub
        }
      }

      if (customer in credit) {
        if (category === 'Credit Sale') credit[customer].sales += creditAmt;
        if (category === 'Customer Payment') {
          credit[customer].payments += cashIn + bankIn;
          const d = typeof r[0] === 'number' ? serialToDate(r[0]) : null;
          if (d && (!credit[customer].lastPayment || d > credit[customer].lastPayment)) {
            credit[customer].lastPayment = d;
          }
        }
      }
    }

    const totalCash = totalCashIn - totalCashOutNonCollection;
    const totalBank = totalBankIn - totalBankOut;

    const creditList = customers.map((name) => {
      const c = credit[name];
      const balance = c.sales - c.payments;
      const daysSince = c.lastPayment ? Math.floor((Date.now() - c.lastPayment.getTime()) / 86400000) : null;
      return { name, balance, lastPayment: c.lastPayment ? c.lastPayment.toISOString().slice(0, 10) : null, daysSince, overdueDays: overdueDays(customerShops[name]) };
    });

    res.json({
      totals: { cash: totalCash, bank: totalBank, websiteBank, grand: totalCash + totalBank + websiteBank },
      website: shops.includes(WEBSITE) || websiteBank !== 0,
      shops: shops.filter((name) => name !== WEBSITE).map((name) => ({ name, cash: shopCash[name] })),
      credit: creditList,
      totalCredit: creditList.reduce((s, c) => s + c.balance, 0),
      lists: { shops, customers, customerShops, categories },
      loyverse: Boolean(process.env.LOYVERSE_TOKEN),
      lastSync: await syncing,
      updatedAt: new Date().toISOString(),
      mock: false,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to read spreadsheet: ' + err.message });
  }
};

function mockData() {
  return {
    totals: { cash: 62420, bank: 0, websiteBank: 2883, grand: 65303 },
    website: true,
    shops: [
      { name: 'Palladium', cash: 76000 },
      { name: 'Bicasso 1', cash: 2100 },
      { name: 'Bicasso 2', cash: 5530 },
      { name: 'Nana', cash: 420 },
      { name: 'Burmelin', cash: 1100 },
      { name: 'Warehouse', cash: 1230 },
    ],
    credit: [
      { name: 'Shyam Gtm', balance: 630383, lastPayment: '2026-06-20', daysSince: 16 },
      { name: 'Sunil Platinium', balance: 455860, lastPayment: '2026-05-30', daysSince: 37 },
      { name: 'Five Star', balance: 468880, lastPayment: '2026-04-06', daysSince: 91 },
      { name: 'Sunil Grand 5', balance: 193968, lastPayment: null, daysSince: null },
      { name: 'Raja Indra', balance: 161184, lastPayment: '2026-06-28', daysSince: 8 },
      { name: 'Mars', balance: 84005, lastPayment: '2026-07-01', daysSince: 5 },
      { name: 'Shyam Btr', balance: 35850, lastPayment: null, daysSince: null },
      { name: 'Nana Card (Neighbour)', balance: 3450, lastPayment: null, daysSince: null },
    ].map((c) => ({ ...c, overdueDays: overdueDays(MOCK_CUSTOMER_SHOPS[c.name] || 'Palladium') })),
    totalCredit: 2030130,
    lists: {
      shops: ['Palladium', 'Bicasso 1', 'Bicasso 2', 'Nana', 'Burmelin', 'Warehouse'],
      customers: ['Shyam Gtm', 'Sunil Platinium', 'Five Star', 'Sunil Grand 5', 'Raja Indra', 'Mars', 'Shyam Btr', 'Nana Card (Neighbour)'],
      customerShops: { ...Object.fromEntries(['Shyam Gtm', 'Sunil Platinium', 'Five Star', 'Sunil Grand 5', 'Raja Indra', 'Mars', 'Shyam Btr'].map((c) => [c, 'Palladium'])), ...MOCK_CUSTOMER_SHOPS },
      categories: [
        { name: 'Retail Sale', type: 'Income' },
        { name: 'Bank Received', type: 'Income' },
        { name: 'Scan / QR Payment', type: 'Income' },
        { name: 'Credit Sale', type: 'Income' },
        { name: 'Customer Payment', type: 'Income' },
        { name: 'Supplier Pay', type: 'Expense' },
        { name: 'Salary', type: 'Expense' },
        { name: 'Wages', type: 'Expense' },
        { name: 'Commission', type: 'Expense' },
        { name: 'Rent', type: 'Expense' },
        { name: 'Gov Tax', type: 'Expense' },
        { name: 'Home Expenses', type: 'Expense' },
        { name: 'Other Expense', type: 'Expense' },
        { name: 'Electricity', type: 'Expense' },
        { name: 'Card Fee', type: 'Expense' },
        { name: 'Collection (to Palladium)', type: 'Transfer' },
        { name: 'Cash to Bank Deposit', type: 'Transfer' },
        { name: 'Bank to Cash (ATM)', type: 'Transfer' },
        { name: 'Collection to Bank', type: 'Transfer' },
        { name: 'Opening Balance', type: 'Transfer' },
        { name: 'Drawer Float', type: 'Transfer' },
      ],
    },
    loyverse: Boolean(process.env.LOYVERSE_TOKEN),
    updatedAt: new Date().toISOString(),
    mock: true,
  };
}
