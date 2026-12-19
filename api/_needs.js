// The "Needs you" list on Finance Home (audit 12 Dec 2026, problems 8 and 10): things that
// went wrong half-way and that nobody would notice otherwise. GET /api/dashboard?needs=1.
//   - a delivery from Palladium whose pieces did not reach Burmelin or Nana in Loyverse
//     (failed, or stuck for 15 minutes), or that had sizes to add by hand
//   - a shop-to-shop move that failed or is stuck
//   - a Palladium sale that took pieces off stock but has no money in the drawer (the phone
//     lost signal between the two steps)
// The Stock sheet part comes from Apps Script (ownerNeedsYou); this file adds the money check
// against the Finance sheet and turns everything into plain lines for the screen.
const { DRAWER } = require('./_google');
const { refOf } = require('./drawer');

const SALE_GRACE_MS = 10 * 60 * 1000;   // a sale's money is saved seconds after its stock: give it time

const fmtWhen = (iso, tz = 'Asia/Bangkok') => {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
};
const pcs = (n) => `${n} pc${n === 1 ? '' : 's'}`;
const shopName = (s) => (/nana/i.test(s) ? 'Nana' : 'Burmelin');

// script = ownerNeedsYou's answer; rows = Master Entry rows (readMasterEntry). Returns
// [{ kind, title, detail, what }] newest first; `what` says what to do, in plain words.
function needsList(script, rows, now = Date.now()) {
  const out = [];
  for (const d of (script && script.deliveries) || []) {
    const to = shopName(d.shop);
    if (d.problem === 'byhand') {
      const sizes = String(d.status).split('add by hand:')[1] || '';
      const none = /^Nothing added/.test(String(d.status));
      out.push({ kind: 'delivery', at: d.done, orderId: d.orderId, action: 'byhand',
        title: none ? `Delivery to ${to} did not reach Loyverse: items not found there` : `Delivery to ${to}: some sizes need adding by hand`,
        detail: `Order ${d.orderId}${none ? ` (${pcs(d.pcs)})` : ''}, done ${fmtWhen(d.done)}.${sizes ? ' Sizes:' + sizes : ''}`,
        what: `Loyverse has no such colour/size for these items. Add them to ${to} in Loyverse (Back Office → Items), then tap "I added them".` });
      continue;
    }
    out.push({ kind: 'delivery', at: d.done,
      title: d.problem === 'failed' ? `Delivery to ${to} did not reach Loyverse` : `Delivery to ${to} is stuck`,
      detail: `Order ${d.orderId} (${pcs(d.pcs)}), done ${fmtWhen(d.done)}. Status: ${d.status}`,
      what: d.problem === 'failed'
        ? 'On the Palladium phone, open the order and tap "Try again".'
        : `Check ${to} in Loyverse to see if the pieces arrived before trying again, so they are not added twice.` });
  }
  for (const t of (script && script.transfers) || []) {
    out.push({ kind: 'transfer', at: t.sent,
      title: t.problem === 'failed' ? `Move ${t.from} → ${t.to} did not go through` : `Move ${t.from} → ${t.to} is stuck`,
      detail: `${pcs(t.pcs)}, sent ${fmtWhen(t.sent)}. Status: ${t.status}`,
      what: t.problem === 'failed'
        ? `On the ${t.from} phone, open My Store → Send and tap "Try again".`
        : `Check ${t.from} and ${t.to} in Loyverse to see if the pieces moved.` });
  }
  const paid = new Set(rows.filter((r) => r.shop === DRAWER && (r.category === 'Retail Sale' || r.category === 'Credit Sale'))
    .map((r) => refOf(r.notes)).filter(Boolean));
  for (const s of (script && script.sales) || []) {
    if (paid.has(s.ref) || now - Date.parse(s.when) < SALE_GRACE_MS) continue;
    out.push({ kind: 'sale', at: s.when, title: 'Palladium sale with no money recorded',
      detail: `${fmtWhen(s.when)}: ${pcs(s.pcs)} taken off stock (${s.items.join(', ')}). Ref ${s.ref}`,
      what: 'Ask the Palladium manager to open Cash on the Palladium phone and tap "Save the money again". Only if the phone no longer shows it, add the money by hand (not both).' });
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out;
}

// The Finance sheet itself (audit #15, #16, #17, 12 Dec 2026). props = the sheet's settings
// ({ locale, timeZone }), master = readMasterEntry's answer. Returns lines in the same shape.
//  - Region (locale) must stay United States: the app writes dates as month/day, so another
//    region would read 3/12 as 3 December and every new row would land on a wrong date.
//  - Time zone should be Bangkok, so the sheet's own "today" (Credit Aging) is Thai time.
//  - Master Entry has formulas down to a fixed row; warn about 4 weeks before it runs out.
const SHEET_LOCALE = 'en_US';
const SHEET_TZ = 'Asia/Bangkok';
const WARN_DAYS = 28;
function sheetHealth(props, master, now = Date.now()) {
  const out = [];
  const at = new Date(now).toISOString();
  if (props && props.locale && props.locale !== SHEET_LOCALE) {
    out.push({ kind: 'sheet', at, title: 'Finance sheet region was changed',
      detail: `The sheet's region is now "${props.locale}". The app needs United States, or dates swap day and month.`,
      what: 'Open the Finance sheet on a computer: File → Settings → Locale → United States → Save.' });
  }
  if (props && props.timeZone && props.timeZone !== SHEET_TZ) {
    out.push({ kind: 'sheet', at, title: 'Finance sheet time zone is not Bangkok',
      detail: `The sheet's time zone is "${props.timeZone}", so its own "today" is a day behind in the morning.`,
      what: 'Open the Finance sheet on a computer: File → Settings → Time zone → (GMT+07:00) Bangkok → Save. Leave Locale as United States.' });
  }
  if (master && Number.isFinite(master.lastRow) && master.rows && master.rows.length) {
    const left = master.lastRow - master.nextRow + 1;
    const since = new Date(now - WARN_DAYS * 864e5).toISOString().slice(0, 10);
    const perDay = master.rows.filter((r) => r.date >= since).length / WARN_DAYS;
    const daysLeft = perDay > 0 ? Math.floor(left / perDay) : Infinity;
    if (left <= 0 || daysLeft <= WARN_DAYS) {
      out.push({ kind: 'sheet', at, title: left <= 0 ? 'Master Entry is full' : `Master Entry fills up in about ${daysLeft} days`,
        detail: `${Math.max(0, left)} empty lines left (the app adds about ${Math.round(perDay)} a day).`,
        what: 'Ask Claude to add more lines with their formulas to the bottom of Master Entry.' });
    }
  }
  return out;
}

module.exports = { needsList, sheetHealth, SALE_GRACE_MS };
