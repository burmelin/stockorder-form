// Website (burmelin.com) sales from Stripe → Finance (Dec 2026).
//
// The website takes payment with Stripe Checkout. Stripe keeps its fee and pays the rest into
// the website's OWN bank account, not KBank. So in Finance the website is its own shop,
// "Website", and its money is its own balance, "Website Bank" (Stripe balance + that account
// together: a Stripe payout only moves money between the two, so payouts are not recorded).
//
// For every paid website order the import writes, in Master Entry, shop Website:
//   - one Retail Sale, Bank In = what the customer paid       (mark W|<payment id>)
//   - one Card Fee, Bank Out = Stripe's real fee (incl. VAT)  (mark WF|<payment id>)
// and for every refund one Retail Sale with a minus Bank In    (mark WR|<refund id>).
// Each paid order's items also go into the Finance sheet tab "Website Orders", one line per
// item, so Palladium's stock can come off (Apps Script websiteStockOff does that part).
//
// Safe to run any number of times: rows are found again by their mark in column O. A row
// changed by hand in Finance (Entered By is no longer "Stripe") is kept as it is; a row
// deleted in Finance is remembered in "Loyverse Deleted" and not added again.
//
// Needs the Vercel setting STRIPE_SECRET_KEY (a restricted key with read access is enough:
// Balance transactions, Charges, Checkout Sessions, Products). Without it nothing happens.
const { addDays, localDate, ID_COL } = require('./_loyverse');

const WEBSITE = 'Website';
const STRIPE_TAG = 'Stripe';
const ORDERS_TAB = 'Website Orders';
const ORDERS_HEADERS = ['Paid', 'Order', 'Stripe ID', 'Item', 'Colour', 'Size', 'Qty', 'Price', 'Stock'];
const TO_TAKE_OFF = 'To take off';
// Website money is recorded from this day on. The four July/August orders were before
// Finance tracked the website, and their money is already in that bank account.
const WEBSITE_FROM = process.env.WEBSITE_FROM || '2026-12-01';
const LOOK_BACK_DAYS = 35;   // each run looks this far back (few orders, and refunds come late)

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const baht = (minor) => round2((Number(minor) || 0) / 100);   // THB amounts come in satang
const sheetDate = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}/${iso.slice(0, 4)}`;

// ---- Stripe API ----
async function stripeGet(path, params = {}, key = process.env.STRIPE_SECRET_KEY) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, x)); else if (v !== undefined && v !== null) qs.append(k, String(v));
  }
  const resp = await fetch(`https://api.stripe.com/v1${path}${qs.toString() ? '?' + qs : ''}`, {
    headers: { Authorization: `Bearer ${String(key || '').trim()}` },
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = (body && body.error && body.error.message) || `Stripe answered ${resp.status}`;
    throw new Error(resp.status === 401 ? 'the Stripe key in Vercel (STRIPE_SECRET_KEY) was not accepted' : msg);
  }
  return body;
}
async function stripeAll(path, params, get = stripeGet) {
  const out = [];
  let after;
  for (let page = 0; page < 20; page++) {
    const body = await get(path, { ...params, limit: 100, starting_after: after });
    out.push(...(body.data || []));
    if (!body.has_more || !body.data.length) break;
    after = body.data[body.data.length - 1].id;
  }
  return out;
}

// "Color: Navy Stripe | Size: 52" (the website writes each item's product this way)
function parseItem(description) {
  const s = String(description || '');
  const colour = (s.match(/colou?r\s*:\s*([^|]+)/i) || [])[1];
  const size = (s.match(/size\s*:\s*([^|]+)/i) || [])[1];
  return { colour: colour ? colour.trim() : '', size: size ? size.trim() : '' };
}

// Reads paid orders and refunds since `fromIso` (a Bangkok date). Returns
// { orders: [{ id, date, gross, fee, orderId, customer, lines: [{ item, colour, size, qty, price }] }],
//   refunds: [{ id, paymentId, date, amount, fee }] }
async function fetchWebsite(fromIso, get = stripeGet) {
  const since = Math.floor(Date.parse(`${fromIso}T00:00:00+07:00`) / 1000);
  const txns = await stripeAll('/balance_transactions', { 'created[gte]': since, 'expand[]': ['data.source'] }, get);
  const orders = [], refunds = [];
  for (const t of txns) {
    const src = t.source && typeof t.source === 'object' ? t.source : {};
    const date = localDate(t.created * 1000);
    if (t.type === 'charge' || t.type === 'payment') {
      const pi = typeof src.payment_intent === 'string' ? src.payment_intent : (src.payment_intent && src.payment_intent.id) || src.id || t.id;
      orders.push({ id: pi, date, gross: baht(t.amount), fee: baht(t.fee), orderId: '', customer: '', lines: [] });
    } else if (t.type === 'refund' || t.type === 'payment_refund') {
      const pi = typeof src.payment_intent === 'string' ? src.payment_intent : '';
      refunds.push({ id: src.id || t.id, paymentId: pi, date, amount: baht(-t.amount), fee: baht(-t.fee) });
    }
  }
  // The order's items, number and buyer come from its Checkout Session
  for (const o of orders) {
    if (!/^pi_/.test(o.id)) continue;
    const sessions = await get('/checkout/sessions', { payment_intent: o.id, limit: 1 });
    const s = (sessions.data || [])[0];
    if (!s) continue;
    o.orderId = String((s.metadata && s.metadata.order_id) || s.client_reference_id || '');
    o.customer = String((s.customer_details && s.customer_details.name) || '');
    const items = await stripeAll(`/checkout/sessions/${s.id}/line_items`, { 'expand[]': ['data.price.product'] }, get);
    o.lines = items.map((li) => {
      const product = li.price && typeof li.price.product === 'object' ? li.price.product : {};
      const { colour, size } = parseItem(product.description);
      return { item: String(li.description || product.name || ''), colour, size, qty: li.quantity || 1, price: baht(li.price ? li.price.unit_amount : 0) };
    });
  }
  return { orders, refunds };
}

// ---- what to write ----
const itemsText = (o) => o.lines.map((l) => `${l.item}${l.colour ? ' ' + l.colour : ''}${l.size ? ' ' + l.size : ''}${l.qty > 1 ? ' ×' + l.qty : ''}`).join(', ');

// The Master Entry rows the import wants, before comparing with the sheet.
function wantedRows({ orders, refunds }, from = WEBSITE_FROM) {
  const out = [];
  for (const o of orders) {
    if (o.date < from) continue;
    const ref = o.orderId || o.id;
    out.push({ lvId: `W|${o.id}`, date: o.date, category: 'Retail Sale', bankIn: o.gross, bankOut: 0,
      note: `Website order ${ref}${o.customer ? ' · ' + o.customer : ''}${o.lines.length ? ' · ' + itemsText(o) : ''}` });
    if (o.fee) out.push({ lvId: `WF|${o.id}`, date: o.date, category: 'Card Fee', bankIn: 0, bankOut: o.fee, note: `Stripe fee (real) · order ${ref}` });
  }
  for (const r of refunds) {
    if (r.date < from) continue;
    const o = orders.find((x) => x.id === r.paymentId);
    out.push({ lvId: `WR|${r.id}`, date: r.date, category: 'Retail Sale', bankIn: -r.amount, bankOut: r.fee > 0 ? r.fee : 0,
      note: `Website refund${o && o.orderId ? ' · order ' + o.orderId : ''}` });
  }
  return out;
}

// Compares with Master Entry: add what is missing, update an import row whose amounts
// changed (e.g. a fee that was pending), keep rows edited in Finance, skip deleted ones.
function planWebsite(wanted, existing, deleted = new Set()) {
  const byId = new Map(existing.filter((r) => r.lvId).map((r) => [r.lvId, r]));
  return wanted.map((w) => {
    const r = byId.get(w.lvId);
    if (!r) return deleted.has(w.lvId) ? { ...w, action: 'skip', kept: true, reason: 'deleted in Finance — not added again' } : { ...w, action: 'add' };
    if (r.enteredBy !== STRIPE_TAG) return { ...w, row: r.row, action: 'skip', kept: true, reason: 'changed in Finance — kept' };
    const same = round2(r.bankIn) === round2(w.bankIn) && round2(r.bankOut) === round2(w.bankOut) && r.date === w.date && r.shop === WEBSITE && r.category === w.category;
    return { ...w, row: r.row, action: same ? 'unchanged' : 'update' };
  });
}

const rowFor = (p) => [
  sheetDate(p.date), WEBSITE, '', p.category, null,   // A Date, B Shop, C Customer, D Category, E (formula)
  '', p.bankIn || '', '', p.bankOut || '', '',        // F Cash In, G Bank In, H Cash Out, I Bank Out, J Credit
  STRIPE_TAG, p.note, null, null, p.lvId,             // K Entered By, L Notes, M, N untouched, O mark
];

// One "Website Orders" line per item of each paid order not in the tab yet.
function newOrderLines({ orders }, tabRows, from = WEBSITE_FROM) {
  const have = new Set((tabRows || []).map((r) => String(r[2] || '')).filter(Boolean));
  const out = [];
  for (const o of orders) {
    if (o.date < from || !/^pi_/.test(o.id) || have.has(o.id)) continue;
    for (const l of o.lines) out.push([sheetDate(o.date), o.orderId || o.id, o.id, l.item, l.colour, l.size, l.qty, l.price, TO_TAKE_OFF]);
  }
  return out;
}

// Runs the whole website import. deps = { sheets, sheetId, existing, deleted, appendMasterRows, verifyWritten, dryRun, today }.
// Returns { ok, added, updated, lines, results } or { ok: false, error }.
async function syncWebsite(deps, get = stripeGet) {
  if (!process.env.STRIPE_SECRET_KEY && get === stripeGet) return { ok: true, off: true };
  const { sheets, sheetId, existing, deleted, dryRun } = deps;
  const today = deps.today || localDate(Date.now());
  const from = [addDays(today, -LOOK_BACK_DAYS), WEBSITE_FROM].sort().pop();
  const data = await fetchWebsite(from, get);
  const plan = planWebsite(wantedRows(data), existing, deleted);
  let tabRows = [];
  if (sheets) {
    const tab = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: `'${ORDERS_TAB}'!A2:I` }).catch(() => null);
    tabRows = tab ? tab.data.values || [] : null;
  }
  const lines = newOrderLines(data, tabRows || []);
  const toAdd = plan.filter((p) => p.action === 'add'), toUpdate = plan.filter((p) => p.action === 'update');
  const result = { ok: true, orders: data.orders.filter((o) => o.date >= WEBSITE_FROM).length, results: plan,
    added: dryRun ? 0 : toAdd.length, updated: dryRun ? 0 : toUpdate.length, lines: dryRun ? 0 : lines.length };
  if (dryRun || !sheets) return result;

  if (toUpdate.length) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sheetId, requestBody: { valueInputOption: 'USER_ENTERED',
      data: toUpdate.map((p) => ({ range: `'Master Entry'!A${p.row}:${ID_COL}${p.row}`, values: [rowFor(p)] })) } });
  }
  if (toAdd.length) {
    const { startRow } = await deps.appendMasterRows(sheets, toAdd.map(rowFor));
    const lost = await deps.verifyWritten(sheets, startRow, toAdd.map(rowFor));
    if (lost) throw new Error(lost + ' (the next import adds them again)');
  }
  if (lines.length) {
    if (tabRows === null) {   // first website order: make the tab
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: sheetId, requestBody: { requests: [{ addSheet: { properties: { title: ORDERS_TAB } } }] } });
      await sheets.spreadsheets.values.update({ spreadsheetId: sheetId, range: `'${ORDERS_TAB}'!A1:I1`, valueInputOption: 'RAW', requestBody: { values: [ORDERS_HEADERS] } });
    }
    await sheets.spreadsheets.values.append({ spreadsheetId: sheetId, range: `'${ORDERS_TAB}'!A:I`, valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS', requestBody: { values: lines } });
  }
  return result;
}

// "Needs you" lines for website items whose stock did not come off Palladium.
// tabRows = "Website Orders" A2:I. A line still "To take off" after 2 hours, or with a problem.
const STOCK_GRACE_MS = 2 * 3600 * 1000;
function websiteNeeds(tabRows, now = Date.now()) {
  const out = [];
  for (const r of tabRows || []) {
    const st = String(r[8] || '').trim();
    if (!st || /^Taken off/i.test(st)) continue;
    const paid = String(r[0] || '');
    const m = paid.match(/^(\d+)\/(\d+)\/(\d{4})$/);
    const at = m ? Date.parse(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T23:59:00+07:00`) : 0;
    if (st === TO_TAKE_OFF && at && now - at < STOCK_GRACE_MS) continue;
    const what = `${r[3] || ''} ${r[4] || ''} size ${r[5] || ''} ×${r[6] || 1}`.replace(/\s+/g, ' ').trim();
    out.push({ kind: 'website', at: at ? new Date(at).toISOString() : '', title: 'Website order: stock not taken off Palladium',
      detail: `Order ${r[1] || ''}: ${what}. ${st === TO_TAKE_OFF ? 'Waiting to be taken off.' : st}`,
      what: /colour/i.test(st)
        ? 'Open the Stock sheet tab "Website Items" and type which Palladium code and colour number this website colour is. It is taken off by itself within the hour.'
        : 'Check Palladium stock for this size, fix it with Stock recount if needed, then type "To take off" again in the Finance sheet tab "Website Orders".' });
  }
  return out;
}

module.exports = { WEBSITE, STRIPE_TAG, ORDERS_TAB, ORDERS_HEADERS, TO_TAKE_OFF, WEBSITE_FROM, parseItem, fetchWebsite, wantedRows, planWebsite, rowFor, newOrderLines, syncWebsite, websiteNeeds, stripeGet };
