// Cash check, live from Loyverse (GET /api/timecards?cash=1&from=&to=, owner login only).
// One row per POS shift: who opened and closed it, starting cash, cash sales, refunds, paid
// in / out, the cash Loyverse expected in the drawer and the cash staff counted at close.
// Two checks:
//   1. Closing: counted cash − expected cash (Loyverse's own "Difference").
//   2. Opening: starting cash − the cash counted when that POS last closed. Cash should stay
//      in the drawer between shifts, so any gap means money left (or was typed wrong) without
//      a Paid out.
// A shift belongs to the Thai date it was opened (Nana opens 13:00 and closes after midnight).
const { lvGetAll, localDate, localTime, addDays, mapStores, mapDevices, TIMEZONE } = require('./_loyverse');

const SHOPS = ['Bicasso 1', 'Bicasso 2', 'Nana', 'Palladium'];
// names as the owner sees them: Loyverse's "Burmelin" store is Bicasso 1 (owner, 7 Dec 2026)
const SHOW = { 'Bicasso 1': 'Burmelin' };
const MAX_DAYS = 62;
// how far back to look for the shift before the first one shown (for the opening check)
const LOOK_BACK_DAYS = 14;

const num = (v) => Math.round((Number(v) || 0) * 100) / 100;

// stores, devices, employees, shifts: as Loyverse returns them. storeShop(name) -> shop.
function buildCash({ stores, devices, employees, shifts, from, to, storeShop, tz = TIMEZONE }) {
  const storeName = new Map((stores || []).map((s) => [s.id, s.name]));
  const { map: deviceShop } = mapDevices(devices, SHOPS);
  // A store goes to the shop the daily import gives it (mapStores: LOYVERSE_STORE_MAP, then the
  // exact name), so Cash check and Finance can't split (audit #21); storeShop(name) only for a
  // store the import doesn't know.
  const importShop = mapStores(stores || [], SHOPS).map;
  const deviceName = new Map((devices || []).map((d) => [d.id, d.name]));
  const who = new Map((employees || []).map((e) => [e.id, e.name]));
  const nameOf = (id) => (id && who.get(id)) || '';
  const sheetShopOf = (s) => (s.pos_device_id && deviceShop.get(s.pos_device_id)) || importShop.get(s.store_id)
    || storeShop(storeName.get(s.store_id) || '') || '';
  const shopOf = (s) => SHOW[sheetShopOf(s)] || sheetShopOf(s);

  // oldest first, so each shift can see the one before it on the same POS
  const all = (shifts || []).filter((s) => s.opened_at).sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at));
  const lastCount = new Map(); // POS -> cash counted when it last closed
  const rows = [];
  for (const s of all) {
    const pos = s.pos_device_id || s.store_id || '';
    const day = localDate(s.opened_at, tz);
    const open = !s.closed_at;
    const before = lastCount.has(pos) ? lastCount.get(pos) : null;
    if (!open) lastCount.set(pos, num(s.actual_cash));
    if (day < from || day > to) continue;
    const starting = num(s.starting_cash);
    rows.push({
      day, shop: shopOf(s), sheetShop: sheetShopOf(s), pos: deviceName.get(s.pos_device_id) || '',
      opened: localTime(s.opened_at, tz), openedBy: nameOf(s.opened_by_employee),
      closed: open ? '' : localTime(s.closed_at, tz),
      closedDay: open ? '' : localDate(s.closed_at, tz),
      closedBy: open ? '' : nameOf(s.closed_by_employee),
      open,
      starting, cashSales: num(s.cash_payments), refunds: num(s.cash_refunds),
      paidIn: num(s.paid_in), paidOut: num(s.paid_out),
      expected: num(s.expected_cash),
      counted: open ? null : num(s.actual_cash),
      diff: open ? null : num(num(s.actual_cash) - num(s.expected_cash)),
      lastClose: before,
      startDiff: before === null ? null : num(starting - before),
      moves: (s.cash_movements || []).map((m) => ({
        type: m.type === 'PAY_IN' ? 'Paid in' : 'Paid out', amount: num(m.money_amount),
        note: String(m.comment || ''), by: nameOf(m.employee_id), time: m.created_at ? localTime(m.created_at, tz) : '',
      })),
      at: Date.parse(s.opened_at),
    });
  }
  // newest day first; inside a day by shop, then opening time
  rows.sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.shop.localeCompare(b.shop) || a.at - b.at));

  const closedRows = rows.filter((r) => !r.open);
  const summary = {
    shifts: rows.length,
    open: rows.length - closedRows.length,
    closeOff: closedRows.filter((r) => r.diff !== 0).length,
    over: num(closedRows.reduce((t, r) => t + (r.diff > 0 ? r.diff : 0), 0)),
    short: num(closedRows.reduce((t, r) => t + (r.diff < 0 ? r.diff : 0), 0)),
    startOff: rows.filter((r) => r.startDiff !== null && r.startDiff !== 0).length,
  };
  return { from, to, summary, shifts: rows.map(({ at, ...r }) => r) };
}

// Finance drawer vs Loyverse: for each day before today and each shop whose shifts that day
// are all closed, the shop's cash in Finance at the end of the day (Master Entry, every row up
// to that day, as the dashboard adds it up) next to the last closing count. They should match
// once the 06:00 import has run. master: rows from readMasterEntry.
function drawerCheck(master, shifts, today) {
  const byShop = new Map();
  for (const r of master || []) {
    if (!byShop.has(r.shop)) byShop.set(r.shop, []);
    byShop.get(r.shop).push(r);
  }
  const groups = new Map();
  for (const s of shifts) {
    if (s.day >= today) continue;
    const k = s.day + '|' + s.sheetShop;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.some((s) => s.open)) continue;
    const { day, shop, sheetShop } = list[0];
    const counted = list.reduce((a, b) => (b.closedDay + b.closed > a.closedDay + a.closed ? b : a)).counted;
    const finance = num((byShop.get(sheetShop) || []).filter((r) => r.date <= day).reduce((t, r) => t + r.cashIn - r.cashOut, 0));
    out.push({ day, shop, finance, counted, gap: num(finance - counted) });
  }
  return out.sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.shop.localeCompare(b.shop)));
}

function checkRange(from, to) {
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  if (!DAY.test(from) || !DAY.test(to)) return 'Dates must be YYYY-MM-DD';
  if (from > to) return 'The first date is after the last date';
  if (addDays(from, MAX_DAYS - 1) < to) return `Pick ${MAX_DAYS} days or fewer`;
  return '';
}

async function cashShifts(storeShop, from, to, readMaster) {
  // Thai midnight = 17:00 UTC the day before; look back further for the opening check
  const min = new Date(Date.parse(`${addDays(from, -LOOK_BACK_DAYS)}T00:00:00+07:00`)).toISOString();
  const max = new Date(Date.parse(`${addDays(to, 1)}T00:00:00+07:00`)).toISOString();
  const [master, stores, devices, employees, shifts] = await Promise.all([
    readMaster ? readMaster().catch((err) => { console.error('Master Entry:', err.message); return null; }) : null,
    lvGetAll('/stores', 'stores'),
    lvGetAll('/pos_devices', 'pos_devices'),
    lvGetAll('/employees', 'employees'),
    lvGetAll('/shifts', 'shifts', { created_at_min: min, created_at_max: max }),
  ]);
  const r = buildCash({ stores, devices, employees, shifts, from, to, storeShop });
  return { ...r, drawers: master ? drawerCheck(master, r.shifts, localDate(Date.now())) : null, at: localTime(Date.now()) };
}

function mockCash(from, to) {
  const d = to;
  const shifts = [
    { day: d, shop: 'Bicasso 2', pos: 'B2 POS', opened: '10:58', openedBy: 'Sunil Gautam', closed: '21:16', closedDay: d, closedBy: 'Sunil Gautam', open: false,
      starting: 27960, cashSales: 2150, refunds: 0, paidIn: 0, paidOut: 80, expected: 30030, counted: 30030, diff: 0, lastClose: 27960, startDiff: 0,
      moves: [{ type: 'Paid out', amount: 80, note: 'Water', by: 'Sunil Gautam', time: '14:02' }] },
    { day: d, shop: 'Burmelin', pos: 'BICASSO 1', opened: '09:44', openedBy: 'Sunil Gautam', closed: '21:12', closedDay: d, closedBy: 'Sandeep', open: false,
      starting: 30594, cashSales: 4600, refunds: 0, paidIn: 0, paidOut: 350, expected: 34844, counted: 34494, diff: -350, lastClose: 30644, startDiff: -50, moves: [] },
    { day: d, shop: 'Nana', pos: 'BICASSO 3', opened: '13:34', openedBy: 'Sunil Khanal', closed: '', closedDay: '', closedBy: '', open: true,
      starting: 18268, cashSales: 1600, refunds: 0, paidIn: 0, paidOut: 0, expected: 19868, counted: null, diff: null, lastClose: 18268, startDiff: 0, moves: [] },
  ];
  const y = addDays(to, -1);
  const drawers = [
    { day: y, shop: 'Bicasso 2', finance: 30036, counted: 30030, gap: 6 },
    { day: y, shop: 'Burmelin', finance: 33211, counted: 34844, gap: -1633 },
    { day: y, shop: 'Nana', finance: 19868, counted: 19868, gap: 0 },
  ];
  return { from, to, mock: true, at: '12:00', summary: { shifts: 3, open: 1, closeOff: 1, over: 0, short: -350, startOff: 1 }, shifts, drawers };
}

module.exports = { drawerCheck, buildCash, cashShifts, mockCash, checkRange, MAX_DAYS };
