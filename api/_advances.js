// Staff pay: salary, advances, and what each person took.
//
// Staff pay themselves from the shop drawer and type a Loyverse pay-out note:
//   "<Name> Advance" = an advance (money they owe back)
//   "<Name> Salary"  = their month's pay (salary + commission together)
// The daily import books both as category Salary (api/_loyverse.js). The owner can also add an
// advance in Finance → Staff. Nobody taps "Pay" in the app: Payday only shows, per person, what
// they should get (salary + commission) next to what they took, and what they still owe.
//
// Paying an advance back: a person who owes an advance takes less salary than they should get.
// Once a month is over (after its payday days), the shortfall is counted as advance paid back,
// up to what they owe. That starts with December 2026 pay (CUTS_FROM): November's commission was
// still paid out separately, so its salary pay-outs are lower without being an advance cut.
//
// Salary pay-outs on the 1st to the 5th of a month are last month's pay (payday is at the end of
// the month and sometimes runs a day or two over), later ones count for their own month.
//
// Saved in the finance sheet:
//   "Staff Salary"        Name | Monthly salary
//   "Advance Names"       Key (date|shop|note) | Name: whose pay-out it is, picked by the owner
//                         when the note doesn't say clearly ("-" = not staff, leave it out)
//   "Advance Opening"     Date | Name | Amount | Note: advances from before tracking
//   "Advance Deductions"  Month | Name | Amount: old typed advance cuts (no longer typed; still
//                         counted if any exist)
//   "Salary Taken"        Date | Name | Amount | Note: pay a person took from a drawer but never
//                         typed in Loyverse (e.g. commission). Counts as taken on Payday; no
//                         cash moves in Finance.
//   "Pay Months Closed"   Month | Name | Should get | Took | Closed on: the owner closed that
//                         month's pay on Payday. "Should get" is kept as it was at closing.
//
// Closing a month (from CUTS_FROM on, oldest first): salary pay-outs dated after the closing
// day no longer count for it, they count for the next month. Whoever took more than they
// should get carries the extra into the next month as an amount they owe (like an advance),
// paid back the same way. Whoever took less while owing an advance pays it back at closing.
const SALARY_TAB = 'Staff Salary';
const DEDUCTIONS_TAB = 'Advance Deductions';
const OWNERS_TAB = 'Advance Names';
const OPENING_TAB = 'Advance Opening';
const TAKEN_TAB = 'Salary Taken';
const CLOSED_TAB = 'Pay Months Closed';
const NOT_STAFF = '-';
const advanceKey = (r) => [r.date, r.shop, r.notes || ''].join('|');
// Advances in Master Entry are counted from this day, when the owner started tracking them in
// the app. Older advances still owed are added by hand ("Advance Opening"). Empty = everything.
const ADVANCES_FROM = '2026-11-01';
const CUTS_FROM = '2026-12';
const PAYDAY_DAYS = 5;

// Closed months from the "Pay Months Closed" rows: { 'YYYY-MM': { closedOn, people: { name: { shouldGet, took } } } }
function closedFromRows(values) {
  const out = {};
  for (const r of values) {
    const month = String(r[0] || '').trim(), name = String(r[1] || '').trim(), on = String(r[4] || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}-\d{2}-\d{2}$/.test(on)) continue;
    const c = out[month] || (out[month] = { closedOn: on, people: {} });
    if (on > c.closedOn) c.closedOn = on;
    if (name) c.people[name] = { shouldGet: money(r[2]), took: money(r[3]) };
  }
  return out;
}
const isAdvance = (r) => r.category === 'Salary' && /advance/i.test(r.notes || '');
const isSalary = (r) => r.category === 'Salary' && !/advance/i.test(r.notes || '') && /salar/i.test(r.notes || '');
// Which month's pay a salary pay-out is: the 1st to the 5th still belong to last month
// A month closed by the owner takes no pay-outs dated after its closing day: they move on.
const nextMonth = (month) => { const [y, m] = month.split('-').map(Number); const n = new Date(Date.UTC(y, m, 1)); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}`; };
function salaryMonth(date, closed = {}) {
  const [y, m, d] = date.split('-').map(Number);
  let month = date.slice(0, 7);
  if (d <= PAYDAY_DAYS) {
    const p = new Date(Date.UTC(y, m - 2, 1));
    month = `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  while (closed[month] && date > closed[month].closedOn) month = nextMonth(month);
  return month;
}
// A month is over once its payday days have passed
const monthOver = (month, today) => !!today && today > `${nextMonth(month)}-${String(PAYDAY_DAYS).padStart(2, '0')}`;
// Advance paid back on payday: what they took less than they should get, up to what they owe
function payCut(shouldGet, took, owes) {
  if (!took) return 0;
  return Math.max(0, Math.min(shouldGet - took, owes));
}
const words = (s) => String(s || '').toLowerCase().replace(/ · \d\d:\d\d$/, '').split(/[^a-z0-9\u1000-\u109f]+/).filter(Boolean);
const money = (v) => Math.max(0, Math.round(parseFloat(String(v ?? '').replace(/,/g, '')) || 0));

// Whose advance a note is: the person whose whole name is in it, or else whose first name is
// (when only one person has that first name). Returns the name or ''.
function nameInNote(note, names) {
  const w = words(note);
  const has = (seq) => w.some((_, i) => seq.every((s, j) => w[i + j] === s));
  const full = names.filter((n) => has(words(n))).sort((a, b) => words(b).length - words(a).length);
  // A name that is part of someone else's longer name ("Sunil" and "Sunil GTM") is not enough
  const inside = (n) => names.some((m) => m !== n && !full.includes(m) && words(n).every((x) => words(m).includes(x)));
  if (full.length) return inside(full[0]) ? '' : full[0];
  // First name only, when no other staff name has that word ("Kumar" with Kumar Giri and Sub
  // Kumar could be either: the owner picks in Finance)
  const first = names.filter((n) => words(n).length && w.includes(words(n)[0]));
  if (first.length !== 1) return '';
  const fw = words(first[0])[0];
  return names.some((m) => m !== first[0] && words(m).includes(fw)) ? '' : first[0];
}

// Everyone in the Stock sheet's Staff tab (shops and Palladium), in sheet order
function staffNamesFromRows(values) {
  const nameCol = (values[0] || []).map((h) => String(h).trim().toLowerCase()).indexOf('name');
  if (nameCol < 0) return [];
  return [...new Set(values.slice(1).map((r) => String(r[nameCol] || '').trim().replace(/\s+/g, ' ')).filter(Boolean))];
}

function ownersFromRows(values) {
  const out = {};
  for (const r of values) if (String(r[0] || '').trim() && String(r[1] || '').trim()) out[String(r[0]).trim()] = String(r[1]).trim();
  return out;
}
function openingsFromRows(values) {
  return values.map((r) => ({ date: /^\d{4}-\d{2}-\d{2}$/.test(String(r[0] || '').trim()) ? String(r[0]).trim() : '', name: String(r[1] || '').trim(), amount: money(r[2]), note: String(r[3] || '').trim() }))
    .filter((o) => o.name && o.amount);
}

function takenFromRows(values) {
  return openingsFromRows(values).filter((t) => t.date);
}

function salariesFromRows(values) {
  const out = {};
  for (const r of values) {
    const name = String(r[0] || '').trim();
    if (name && name.toLowerCase() !== 'name') out[name] = money(r[1]);
  }
  return out;
}
function deductionsFromRows(values) {
  const out = [];
  for (const r of values) {
    const month = String(r[0] || '').trim(), name = String(r[1] || '').trim();
    if (/^\d{4}-\d{2}$/.test(month) && name) out.push({ month, name, amount: money(r[2]) });
  }
  return out;
}

// For one month, each person's: salary; advances (all that make up what they owe, earlier
// months too); what they owe before this month's payday (owes); salary pay-outs for the month
// (took, salaryItems); and, once the month is over, the advance paid back (cut) and what's left
// (owesAfter). Earlier months' paybacks are worked out the same way and add up in earlierCuts.
// extra.commissions = { 'YYYY-MM': { name: commission } } for the months since CUTS_FROM;
// extra.today = 'YYYY-MM-DD'. Pay-outs whose note names nobody are listed apart (unmatched
// advances, and unmatched salary pay-outs of this month).
function advancesFor(rows, names, salaries, deductions, month, from = ADVANCES_FROM, extra = {}) {
  const owners = extra.owners || {}, openings = extra.openings || [], commissions = extra.commissions || {};
  const takenNoCash = extra.taken || [], closed = extra.closed || {};
  const today = extra.today || '', cutsFrom = extra.cutsFrom === undefined ? CUTS_FROM : extra.cutsFrom;
  const end = month + '-31';
  const people = new Map(names.map((n) => [n, { name: n, salary: salaries[n] || 0, taken: 0, adv: [], earlierCuts: 0, cuts: [], took: {}, items: [], salaryItems: [] }]));
  const unmatched = [], unmatchedSalary = [];
  const whose = (r) => {
    const picked = owners[advanceKey(r)];
    if (picked === NOT_STAFF) return NOT_STAFF;
    return picked && names.includes(picked) ? picked : nameInNote(r.notes, names);
  };
  for (const r of rows) {
    const amount = (r.cashOut || 0) + (r.bankOut || 0);
    if (isAdvance(r)) {
      if (r.date > end || (from && r.date < from)) continue;
      const name = whose(r);
      if (name === NOT_STAFF) continue;
      const p = people.get(name);
      if (!p) { unmatched.push({ row: r.row, date: r.date, shop: r.shop, amount, notes: r.notes, key: advanceKey(r) }); continue; }
      const thisMonth = r.date.slice(0, 7) === month;
      if (thisMonth) p.taken += amount;
      p.adv.push({ date: r.date, amount });
      p.items.push({ row: r.row, date: r.date, shop: r.shop, amount, notes: r.notes, thisMonth });
    } else if (isSalary(r)) {
      const sm = salaryMonth(r.date, closed);
      if (sm > month || (from && sm < from.slice(0, 7))) continue;
      const name = whose(r);
      if (name === NOT_STAFF) continue;
      const p = people.get(name);
      const item = { row: r.row, date: r.date, shop: r.shop, amount, notes: r.notes, key: advanceKey(r) };
      if (!p) { if (sm === month) unmatchedSalary.push(item); continue; }
      p.took[sm] = (p.took[sm] || 0) + amount;
      if (sm === month) p.salaryItems.push(item);
    }
  }
  // Pay taken but never typed in Loyverse: counts as taken, no cash
  for (const t of takenNoCash) {
    const p = people.get(t.name), sm = salaryMonth(t.date, closed);
    if (!p || sm > month || (from && sm < from.slice(0, 7))) continue;
    p.took[sm] = (p.took[sm] || 0) + t.amount;
    if (sm === month) p.salaryItems.push({ row: 0, date: t.date, shop: 'not typed', amount: t.amount, notes: t.note || 'taken, not typed in POS' });
  }
  for (const o of openings) {
    const p = people.get(o.name);
    if (!p || !o.amount || (o.date && o.date > end)) continue;
    p.adv.push({ date: o.date || '', amount: o.amount });
    p.items.push({ row: 0, date: o.date, shop: 'Before tracking', amount: o.amount, notes: o.note || 'earlier advance', thisMonth: false, earlier: true });
  }
  for (const d of deductions) {
    const p = people.get(d.name);
    if (p && d.month < month && (!from || d.month >= from.slice(0, 7))) p.cuts.push({ month: d.month, amount: d.amount });
  }
  const owedAt = (p, m) => p.adv.filter((a) => a.date <= m + '-31').reduce((n, a) => n + a.amount, 0)
    - p.cuts.filter((c) => c.month < m).reduce((n, c) => n + c.amount, 0);
  const over = monthOver(month, today);
  // Should get for a month: as saved when it was closed, else salary + commission now
  const shouldGetIn = (p, m) => {
    const saved = closed[m] && closed[m].people[p.name];
    return saved ? saved.shouldGet : p.salary + Math.round((commissions[m] || {})[p.name] || 0);
  };
  const overpaidIn = (p, m) => (closed[m] && cutsFrom && m >= cutsFrom ? Math.max(0, (p.took[m] || 0) - shouldGetIn(p, m)) : 0);
  const thisClosed = !!(closed[month] && cutsFrom && month >= cutsFrom);
  const staff = [...people.values()].map((p) => {
    // Earlier months, oldest first: advance paid back (each limited by what was owed then), and
    // in a closed month, pay taken above what they should get, owed from the next month on
    let carriedIn = 0;
    if (cutsFrom) {
      for (let m = cutsFrom; m < month; m = nextMonth(m)) {
        const c = payCut(shouldGetIn(p, m), p.took[m] || 0, Math.max(0, owedAt(p, m)));
        if (c) p.cuts.push({ month: m, amount: c });
        const extra = overpaidIn(p, m);
        if (extra) {
          p.adv.push({ date: nextMonth(m) + '-01', amount: extra });
          p.items.push({ row: 0, date: nextMonth(m) + '-01', shop: 'Carried', amount: extra, notes: `took more salary than they should get in ${m}`, thisMonth: nextMonth(m) === month, carried: true, fromMonth: m });
          if (nextMonth(m) === month) carriedIn += extra;
        }
      }
    }
    p.earlierCuts = p.cuts.filter((c) => c.month < month).reduce((n, c) => n + c.amount, 0);
    const owes = Math.max(0, owedAt(p, month));
    const took = p.took[month] || 0;
    const shouldGet = shouldGetIn(p, month);
    const cut = (over || thisClosed) && cutsFrom && month >= cutsFrom ? payCut(shouldGet, took, owes) : 0;
    const overpaid = thisClosed ? overpaidIn(p, month) : 0;
    const saved = thisClosed ? closed[month].people[p.name] : null;
    return { name: p.name, salary: p.salary, taken: p.taken, owes, earlierCuts: p.earlierCuts, took, cut, overpaid, carriedIn,
      closedShouldGet: saved ? saved.shouldGet : null, owesAfter: owes - cut + overpaid,
      items: p.items.sort((a, b) => (a.date < b.date ? -1 : 1)), salaryItems: p.salaryItems.sort((a, b) => (a.date < b.date ? -1 : 1)) };
  });
  return { month, monthOver: over, cutsFrom, staff, unmatched, unmatchedSalary,
    closed: thisClosed ? { closedOn: closed[month].closedOn } : null };
}

module.exports = { CLOSED_TAB, closedFromRows, nextMonth, ADVANCES_FROM, CUTS_FROM, PAYDAY_DAYS, NOT_STAFF, OWNERS_TAB, OPENING_TAB, TAKEN_TAB, takenFromRows, advanceKey, ownersFromRows, openingsFromRows, SALARY_TAB, DEDUCTIONS_TAB, isAdvance, isSalary, salaryMonth, monthOver, payCut, nameInNote, staffNamesFromRows, money, salariesFromRows, deductionsFromRows, advancesFor };
