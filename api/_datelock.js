// Money entries may not be dated more than LOCK_DAYS days back (owner's rule, 5 Dec 2026).
// On 5 Dec the oldest date allowed is 30 Nov. Days are counted in Thai time.
// Applies to every hand-made entry (add, edit, delete, Daily, advances paid by the owner).
// The Loyverse import is not hand-made and is not locked.
const LOCK_DAYS = 5;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const thaiToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now);

function oldestAllowed(today = thaiToday()) {
  const t = new Date(today + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() - LOCK_DAYS);
  return t.toISOString().slice(0, 10);
}

const nice = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

// null when the date is allowed, else a plain-words reason. `what` says what is being done.
function dateLockError(date, what = 'Entries', today = thaiToday()) {
  const oldest = oldestAllowed(today);
  if (String(date) >= oldest) return null;
  return `${what} dated before ${nice(oldest)} are locked (only the last ${LOCK_DAYS} days can be changed). ` +
    `${nice(String(date))} is too old.`;
}

module.exports = { LOCK_DAYS, thaiToday, oldestAllowed, dateLockError };
