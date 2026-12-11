// Today's shifts, live from Loyverse (GET /api/timecards?live=1, owner login only).
// Loyverse's API has no Time clock data, so this is NOT clock-in time. It shows what the API
// does have: when each till (POS) was opened and closed and by whom, and each person's first
// and last sale today. Pay and late days still come from the uploaded Timecards file.
// A day runs 05:00 to 05:00 Thai time, like the clock report (Nana closes after midnight).
const { lvGetAll, localDate, localTime, mapDevices, TIMEZONE } = require('./_loyverse');

const DAY_START_HOUR = 5;
const SHOPS = ['Bicasso 1', 'Bicasso 2', 'Nana', 'Palladium'];
// names as the owner sees them: Loyverse's "Burmelin" store is Bicasso 1 (owner, 7 Dec 2026)
const SHOW = { 'Bicasso 1': 'Burmelin' };
// Burmelin late rule (owner, 7 Dec 2026): in by 10:30 = on time. Here it flags a Burmelin till
// first opened after 10:30. Not Nana.
const LATE_AFTER = { 'Bicasso 1': '10:30', 'Bicasso 2': '10:30' };

const businessDay = (instant, tz = TIMEZONE) => localDate(new Date(instant).getTime() - DAY_START_HOUR * 3600000, tz);

// stores, devices, employees, receipts, shifts: as Loyverse returns them.
// storeShop(name) -> shop for a Loyverse store name (api/timecards.js shopFor).
function buildLive({ stores, devices, employees, receipts, shifts, day, storeShop, tz = TIMEZONE }) {
  const storeName = new Map((stores || []).map((s) => [s.id, s.name]));
  const { map: deviceShop } = mapDevices(devices, SHOPS);
  const deviceName = new Map((devices || []).map((d) => [d.id, d.name]));
  const shopOf = (x) => {
    const sh = (x.pos_device_id && deviceShop.get(x.pos_device_id)) || storeShop(storeName.get(x.store_id) || '');
    return SHOW[sh] || sh || '';
  };
  const rawShop = (x) => (x.pos_device_id && deviceShop.get(x.pos_device_id)) || storeShop(storeName.get(x.store_id) || '');
  const who = new Map((employees || []).map((e) => [e.id, e.name]));
  const nameOf = (id) => (id && who.get(id)) || '';

  // tills opened today, or still open from before
  const tills = (shifts || []).filter((s) => s.opened_at && (businessDay(s.opened_at, tz) === day || (!s.closed_at && businessDay(s.opened_at, tz) < day)))
    .map((s) => {
      const opened = localTime(s.opened_at, tz);
      const lateAt = LATE_AFTER[rawShop(s)];
      return {
        shop: shopOf(s), till: deviceName.get(s.pos_device_id) || '',
        opened, openedBy: nameOf(s.opened_by_employee), openedAt: Date.parse(s.opened_at),
        closed: s.closed_at ? localTime(s.closed_at, tz) : '', closedBy: s.closed_at ? nameOf(s.closed_by_employee) : '',
        fromBefore: businessDay(s.opened_at, tz) < day,
        late: !!lateAt && businessDay(s.opened_at, tz) === day && opened > lateAt,
      };
    })
    .sort((a, b) => a.shop.localeCompare(b.shop) || a.openedAt - b.openedAt);
  // only the first opening of the day at a till can be late (a re-open after closing isn't)
  const seen = new Set();
  for (const t of tills) { const k = t.shop + '|' + t.till; if (seen.has(k)) t.late = false; seen.add(k); }

  // each person's first and last sale today
  const people = new Map();
  for (const r of receipts || []) {
    if (r.cancelled_at || r.receipt_type === 'REFUND') continue;
    const at = r.receipt_date || r.created_at;
    if (!at || businessDay(at, tz) !== day) continue;
    const name = nameOf(r.employee_id) || 'No name on sale';
    const shop = shopOf(r);
    const key = name + '|' + shop;
    const t = Date.parse(at);
    const p = people.get(key) || { name, shop, first: t, last: t, sales: 0 };
    p.first = Math.min(p.first, t); p.last = Math.max(p.last, t); p.sales++;
    people.set(key, p);
  }
  const list = [...people.values()].sort((a, b) => a.shop.localeCompare(b.shop) || a.first - b.first)
    .map((p) => ({ name: p.name, shop: p.shop, first: localTime(p.first, tz), last: localTime(p.last, tz), sales: p.sales }));

  return { day, tills: tills.map(({ openedAt, ...t }) => t), people: list };
}

async function liveToday(storeShop, now = Date.now()) {
  const day = businessDay(now);
  // a day before the business day starts, so a till opened yesterday and still open is seen
  const min = new Date(Date.parse(`${day}T00:00:00Z`) - 24 * 3600000).toISOString();
  const [stores, devices, employees, receipts, shifts] = await Promise.all([
    lvGetAll('/stores', 'stores'),
    lvGetAll('/pos_devices', 'pos_devices'),
    lvGetAll('/employees', 'employees'),
    lvGetAll('/receipts', 'receipts', { created_at_min: min }),
    lvGetAll('/shifts', 'shifts', { created_at_min: min }),
  ]);
  return { ...buildLive({ stores, devices, employees, receipts, shifts, day, storeShop }), at: localTime(now) };
}

function mockLive(now = Date.now()) {
  const day = businessDay(now);
  return {
    day, at: localTime(now), mock: true,
    tills: [
      { shop: 'Burmelin', till: 'POS 1', opened: '10:42', openedBy: 'Aye', closed: '', closedBy: '', fromBefore: false, late: true },
      { shop: 'Bicasso 2', till: 'B2 POS', opened: '10:04', openedBy: 'Sunil Gautam', closed: '', closedBy: '', fromBefore: false, late: false },
      { shop: 'Nana', till: 'Nana POS', opened: '13:02', openedBy: 'Sunil Khanal', closed: '', closedBy: '', fromBefore: false, late: false },
    ],
    people: [
      { name: 'Aye', shop: 'Burmelin', first: '10:55', last: '15:20', sales: 6 },
      { name: 'Sunil Gautam', shop: 'Bicasso 2', first: '11:30', last: '14:48', sales: 3 },
      { name: 'Sunil Khanal', shop: 'Nana', first: '13:40', last: '13:40', sales: 1 },
    ],
  };
}

module.exports = { buildLive, liveToday, mockLive, businessDay };
