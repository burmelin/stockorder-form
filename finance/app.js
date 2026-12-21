/* Burmelin Finance mobile app */

// ---- the hint shown for each category; which money boxes it uses comes from finance/rules.js ----
const HINTS = {
  'Retail Sale': 'Cash sales in Cash In, card/QR sales in Bank In. One row per shop per day.',
  'Bank Received': 'Money that arrived directly in the bank account.',
  'Scan / QR Payment': 'QR payment received at the shop (goes to the shared bank).',
  'Credit Sale': 'Office → customer: goods given on credit, their debt goes UP. No cash moves now.',
  'Customer Payment': 'Customer → Office: they pay their debt DOWN. Cash In if cash, Bank In if transfer.',
  'Credit Opening Balance': 'The debt a customer ALREADY owes when you start tracking. Sets their starting balance (recorded as a credit sale, noted “Opening balance”).',
  'Supplier Pay': 'Paying for stock/production. Use whichever account it left from.',
  'Salary': 'Monthly staff salary. If paid from your cash at home, use Shop = Office.',
  'Wages': 'Daily helpers or casual staff.',
  'Commission': 'Staff performance bonuses.',
  'Rent': 'Shop, warehouse or office rent.',
  'Gov Tax': 'Government taxes and fees.',
  'Home Expenses': 'House costs: groceries, gas, cleaning… Easiest from Money → Home expense (type + amount). One line a day on the statement.',
  'Other Expense': 'Small daily costs — tea, water, ice…',
  'Electricity': 'Office / house electricity. One entry a month. Shop = Office.',
  'Drawer Float': 'Cash given from Office to the Palladium drawer. Easiest from Money → Give cash to Palladium.',
  'Card Fee': 'The bank’s fee on card sales. The Loyverse import adds it for Bicasso every day (an estimate); change it here only if you know the real fee.',
  'Collection (to Palladium)': 'You physically take cash FROM this shop’s drawer to Office (home). Shop = the shop you collected from. The dashboard adds it to Office Cash automatically.',
  'Cash to Bank Deposit': 'Depositing drawer cash into the bank: fill BOTH Cash Out and Bank In with the same amount.',
  'Bank to Cash (ATM)': 'ATM withdrawal into a shop’s till: fill BOTH Cash In and Bank Out.',
  'Collection to Bank': 'Office cash deposited to the bank: fill BOTH Cash Out and Bank In.',
  'Opening Balance': 'Only when setting up a shop for the first time.',
  'Adjustment': 'Fix a mismatch. If the real amount is HIGHER than the app, add it in Cash In / Bank In. If it is LOWER, put the difference in Cash Out / Bank Out. Always explain why in Notes.',
};
// 'Credit Opening Balance' is a screen-only choice, saved as a Credit Sale noted “Opening balance”
const RULES = Object.fromEntries(Object.keys(HINTS).map((c) => [c, { fields: c === 'Credit Opening Balance' ? ['creditAmount'] : MoneyRules.FIELDS[c], hint: HINTS[c] }]));
const NEEDS_CUSTOMER = MoneyRules.NEEDS_CUSTOMER.concat(['Credit Opening Balance']);
const FIELD_LABELS = {
  cashIn: 'Cash In', bankIn: 'Bank In', cashOut: 'Cash Out', bankOut: 'Bank Out', creditAmount: 'Credit Sale Amount',
};

const $ = (id) => document.getElementById(id);
let LISTS = null;
let CREDIT = [];

// Credit rows belong to the customer's shop (Lists column F): Palladium, except Nana's
// neighbour-card account, whose card sales and repayments both happen at Nana.
function customerShop(name) { return (LISTS && LISTS.customerShops && LISTS.customerShops[name]) || 'Palladium'; }
function neighbourAccount(shop) {
  if (!LISTS || shop === 'Palladium') return null;
  return (LISTS.customers || []).find((c) => customerShop(c) === shop) || null;
}

// ---- Who may open Finance ----
// Signed in to the staff app through its Owner login? Its token, kept by the
// staff app on this same site, is the way into Finance. Shop logins don't count.
function officeToken() {
  try {
    const s = JSON.parse(localStorage.getItem('burmelin_session') || 'null');
    return s && s.isOwner && s.token ? String(s.token) : '';
  } catch (e) { return ''; }
}
// The Board login (/board/ page, the owner's partners): the same pages, LOOK ONLY. Its token is
// kept under its own name, so it never mixes with the staff app's logins on the same phone.
// The server refuses every change from it anyway (api/_google.js checkPin); this only hides the
// buttons. /finance/?view=board always opens the Board view, even on the owner's own phone.
const BOARD_KEY = 'burmelin_board';
function boardSession() {
  try { const s = JSON.parse(localStorage.getItem(BOARD_KEY) || 'null'); return s && s.token ? s : null; } catch (e) { return null; }
}
const VIEW_ONLY = new URLSearchParams(location.search).get('view') === 'board' || (!officeToken() && !!boardSession());
if (VIEW_ONLY) document.body.classList.add('view-only');
// The app's home-screen file opens the staff login page; the Board's home-screen icon must open /board/
if (VIEW_ONLY) document.querySelectorAll('link[rel="manifest"]').forEach((l) => l.remove());
function sessionKey() { return VIEW_ONLY ? BOARD_KEY : 'burmelin_session'; }
function readSession() { try { return JSON.parse(localStorage.getItem(sessionKey()) || 'null'); } catch (e) { return null; } }
function ownerToken() {
  if (!VIEW_ONLY) return officeToken();
  const b = boardSession();
  return b ? String(b.token) : '';
}
// No login on this phone (or it ran out): show how to sign in, instead of the app.
// The Board goes back to its own password page.
function showOwnerGate() {
  if (VIEW_ONLY) {
    localStorage.removeItem(BOARD_KEY);
    location.replace('/board/');
    return;
  }
  $('ownerGate').hidden = false;
  $('shell').hidden = true;
}
const VIEW_ONLY_MSG = 'View only: the Board login can look but not change anything.';
async function api(path, opts = {}) {
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers);
  if (VIEW_ONLY && String(opts.method || 'GET').toUpperCase() !== 'GET') throw new Error(VIEW_ONLY_MSG);
  const owner = ownerToken();
  if (owner) opts.headers['x-owner-token'] = owner;
  const resp = await fetch(path, opts);
  if (resp.status === 401) {
    showOwnerGate();
    throw new Error('Office login required');
  }
  return resp;
}
// Board view: stop every tap, typing or upload that would change something, before the
// screen's own code sees it (the buttons are hidden too; this catches anything left over).
if (VIEW_ONLY) {
  const CHANGE = '[data-edit], [data-step], .comm-off, .adv-salary, .adv-owner, #detailList [data-row], #payClose, #advForm, #clockFile';
  ['click', 'input', 'change', 'submit'].forEach((type) => document.addEventListener(type, (e) => {
    if (e.target && e.target.closest && e.target.closest(CHANGE)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true));
}

// The owner login lasts 30 days from when it was last renewed, and the staff app renews it
// when it's used. Someone who only opens Finance would be signed out after 30 days, so Finance
// renews it too, at most once a day, by asking the staff app's server.
const OFFICE_API = 'https://script.google.com/macros/s/AKfycby-5YfvPpePbg1ni36sL5AI-DelH_I5qHgm1mkmAKqBSsopJPn-YWi24kXDMPMFkD-v/exec';
async function renewOwnerToken() {
  try {
    const s = readSession();
    if (!s || !s.token || (!VIEW_ONLY && !s.isOwner)) return;
    const issued = JSON.parse(atob(String(s.token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).t;
    if (!(Date.now() - issued > 86400000)) return;
    const resp = await fetch(OFFICE_API, { method: 'POST', body: JSON.stringify({ action: VIEW_ONLY ? 'verifyBoard' : 'verifyOwner', token: s.token }) });
    const data = await resp.json();
    if (data && data._token) {
      s.token = data._token;
      localStorage.setItem(sessionKey(), JSON.stringify(s));
    }
  } catch (e) { /* offline or an old token: the next request says if a login is needed */ }
}

// Saves through the API; when the server asks for confirmation (e.g. Loyverse already
// imported that day's pay-outs) the owner decides, and a yes resends with confirmDuplicates.
async function saveJSON(path, method, body) {
  let resp = await api(path, { method, body: JSON.stringify(body) });
  let data = await resp.json();
  if (resp.status === 409 && data.needsConfirm) {
    // Typing YES (not just tapping OK) so a duplicate is never saved by accident
    const answer = prompt(`${data.error}\n\nThis may count the same money twice. Type YES to save anyway.`);
    if (String(answer || '').trim().toUpperCase() !== 'YES') throw new Error('Not saved — nothing was changed');
    resp = await api(path, { method, body: JSON.stringify({ ...body, confirmDuplicates: true }) });
    data = await resp.json();
  }
  if (!resp.ok) throw new Error(data.error || 'Server error');
  return data;
}

// ---- formatting ----
const fmt = (n) => '฿' + Math.round(n).toLocaleString('en-US');

// Big expenses: one of ฿5,000 or more asks "is the amount right?" before saving, to catch an
// extra or missing 0 (audit 12 Dec 2026). Expense = a category the sheet's Lists tab marks
// "Expense" (Rent, Salary, Other Expense, Home Expenses…). Returns false if the owner says no.
const BIG_EXPENSE = 5000;
function confirmBigExpenses(rows) {
  const isExpense = (c) => ((LISTS && LISTS.categories) || []).some((x) => x.name === c && x.type === 'Expense');
  const big = rows.filter((r) => isExpense(r.category) && (Number(r.cashOut) || 0) + (Number(r.bankOut) || 0) >= BIG_EXPENSE);
  if (!big.length) return true;
  const lines = big.map((r) => `${r.category}: ${fmt((Number(r.cashOut) || 0) + (Number(r.bankOut) || 0))}${r.notes ? ` (${r.notes})` : ''}`);
  return confirm(`${lines.join('\n')}\n\nThis is a big amount. Is it right? Check for an extra or missing 0.\n\nOK = save, Cancel = go back and fix it.`);
}

// ---- tabs: Today · Money · Stock · People · Reports, and the gear (rare settings) ----
// Money holds the drawers, bank, credit customers and "+ Add an entry" (the one-off form).
const PAGES = ['dashboard', 'money', 'stock', 'settings', 'daily', 'record', 'detail', 'commission', 'statement'];
const TAB_TITLE = { dashboard: 'Today', money: 'Money', stock: 'Stock', staff: 'People', statement: 'Reports' };
let currentTab = 'dashboard';
function showPage(id) {
  PAGES.forEach((p) => { $('page-' + p).hidden = p !== id; });
  $('page-' + id).scrollTop = 0;
  if (id === 'settings') $('pageTitle').textContent = 'Settings';
}
function setTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
  $('pageTitle').textContent = TAB_TITLE[name] || 'Office';
}
// Opens a tab's own page (also used by "Back" from a detail page or the gear page)
function openTab(page) {
  dropEdit();
  setTab(page);
  if (page === 'dashboard') showPage('dashboard');
  if (page === 'money') showPage('money');
  if (page === 'stock') { showPage('stock'); loadShops(); loadRecounts(); }
  if (page === 'staff') { openCommission(COMM ? COMM.month : thisMonth()); loadLeave(); }
  if (page === 'statement') { showPage('statement'); openStatement(); }
}
// Leaving the one-off form while editing drops the edit
function dropEdit() {
  if (editingRow === null) return;
  editingRow = null;
  editingTx = null;
  $('deleteBtn').hidden = true;
  $('saveBtn').textContent = 'Save Transaction';
  $('saveBtn').disabled = false; $('deleteBtn').disabled = false; $('editLocked').hidden = true;
  $('editBanner').hidden = true;
  $('fCategory').value = '';
  $('amountFields').innerHTML = '';
  $('ruleHint').textContent = '';
  $('fNotes').value = '';
  $('fDate').value = todayLocalISO();
  $('rowCustomer').hidden = true;
  $('rowShop').hidden = false;
}
let addSub = 'record';  // Add opens the one-off entry (the Day sheet is hidden from the owner, 12 Dec)
function openAdd(sub) {
  addSub = sub;
  showPage(sub);
  if (sub === 'daily') refreshSavedDots();
}
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => openTab(btn.dataset.page));
});
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => openTab(b.dataset.go)));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => openTab(currentTab)));
$('addEntryBtn').addEventListener('click', () => { dropEdit(); openAdd('record'); });
$('gearBtn').addEventListener('click', () => { dropEdit(); showPage('settings'); });
$('logoutBtn').addEventListener('click', () => {
  const who = VIEW_ONLY ? 'Board' : 'Office';
  if (!confirm(`Log out of ${who} on this phone? You will need the ${who} password again.`)) return;
  localStorage.removeItem(sessionKey());
  location.href = VIEW_ONLY ? '/board/' : '/';
});
if (VIEW_ONLY) {
  $('topTag').textContent = 'Board';
  $('logoutBtn').textContent = 'Log out of Board';
  $('logoutHint').textContent = 'Only if someone else will use this phone. You will need the Board password again.';
  $('viewBanner').hidden = false;
  document.title = 'Board · Burmelin';
}
document.querySelectorAll('.seg [data-sub]').forEach((b) => {
  b.addEventListener('click', () => { dropEdit(); openAdd(b.dataset.sub); });
});

// ---- dashboard ----
async function loadDashboard() {
  const load = $('loadState');
  load.hidden = false; load.classList.remove('error'); load.textContent = 'Loading…';
  $('dashContent').hidden = true;
  try {
    const resp = await api('/api/dashboard');
    if (!resp.ok) throw new Error((await resp.json()).error || 'Server error');
    const d = await resp.json();
    LISTS = d.lists;
    CREDIT = d.credit || [];
    // The Loyverse import only shows once LOYVERSE_TOKEN is set on the server.
    $('lvCard').hidden = !d.loyverse;
    LOYVERSE_ON = !!d.loyverse;
    $('dSalesHint').textContent = d.loyverse ? 'only for shops not on Loyverse' : 'retail sale for the day';
    // With Loyverse on, drawer pay-outs/pay-ins import by themselves too.
    $('dCollectionHint').textContent = d.loyverse ? 'imported from Loyverse pay-outs' : 'cash taken to Palladium';
    $('dExpensesHint').textContent = d.loyverse ? 'only bank-paid, or missing in Loyverse' : 'add as many as you need';
    $('dNeighbourHint').textContent = d.loyverse ? "imported from Loyverse 'Card' pay-ins" : 'cash for earlier card sales';
    renderDashboard(d);
    renderSyncStatus(d);
    loadNeeds();
    if (!LEAVE || refreshing) loadLeave(true);
    loadShops(refreshing);
    refreshing = false;
    populateForm();
    initBankCard();
    refreshSavedDots();
    load.hidden = true;
    $('dashContent').hidden = false;
  } catch (err) {
    load.classList.add('error');
    load.textContent = 'Could not load: ' + err.message;
  }
}

let DASH = null;
const DRAWER = 'Warehouse';   // sheet name of the Palladium manager's drawer (see api/_google.js)

// Home → Give cash to Palladium: Office Cash hands the manager a float. Two "Drawer Float"
// rows, so total cash doesn't change: Office Cash Out, Palladium drawer Cash In.
// Home → Home expense: tap what it was, type the amount. Saved as a Home Expenses row from
// Office Cash with the type as its note; the statement adds a day's home rows into one line.
let HOME_KIND = 'Groceries';
$('homeKinds').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kind]');
  if (!b) return;
  HOME_KIND = b.dataset.kind;
  $('homeKinds').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
  $('homeAmount').focus();
});
$('homeSave').addEventListener('click', async () => {
  const amount = Math.round(parseFloat($('homeAmount').value) || 0);
  if (!(amount > 0)) return showToast('Type the amount', 'error', 'homeToast');
  if (!confirmBigExpenses([{ category: 'Home Expenses', cashOut: amount, notes: HOME_KIND }])) return;
  const btn = $('homeSave');
  btn.disabled = true;
  try {
    await saveJSON('/api/transaction', 'POST', { category: 'Home Expenses', shop: Statement.OFFICE, date: isoOf(new Date()), cashOut: amount, notes: HOME_KIND });
    $('homeAmount').value = '';
    showToast(`${HOME_KIND} ${fmt(amount)} saved`, 'success', 'homeToast');
    loadDashboardSoon();
  } catch (err) {
    showToast('Not saved: ' + err.message, 'error', 'homeToast');
  } finally { btn.disabled = false; }
});

$('floatSave').addEventListener('click', async () => {
  const amount = Math.round(parseFloat($('floatAmount').value) || 0);
  if (!(amount > 0)) return showToast('Type the amount', 'error', 'floatToast');
  const btn = $('floatSave');
  btn.disabled = true;
  try {
    const date = isoOf(new Date());
    await saveJSON('/api/batch', 'POST', { rows: [
      { category: 'Drawer Float', shop: Statement.OFFICE, date, cashOut: amount, notes: 'Cash for Palladium drawer' },
      { category: 'Drawer Float', shop: DRAWER, date, cashIn: amount, notes: 'From Office Cash' },
    ] });
    $('floatAmount').value = '';
    showToast(`Gave ${fmt(amount)} to Palladium`, 'success', 'floatToast');
    loadDashboardSoon();
  } catch (err) {
    showToast('Not saved: ' + err.message, 'error', 'floatToast');
  } finally { btn.disabled = false; }
});
let showAllCustomers = false;
function renderDashboard(d) {
  DASH = d;
  $('mockBanner').hidden = !d.mock;
  $('totalCash').textContent = fmt(d.totals.cash);
  $('totalBank').textContent = fmt(d.totals.bank);
  $('bankRowAmount').innerHTML = `${fmt(d.totals.bank)}<span class="chevron">›</span>`;
  $('bankRowAmount').className = 'amount ' + (d.totals.bank < 0 ? 'neg' : 'pos');
  // Website Bank: the website's own account (Stripe pays out there), not part of Bank
  const web = d.totals.websiteBank || 0;
  $('webBankItem').hidden = !d.website;
  $('heroWeb').hidden = !d.website;
  $('totalWeb').textContent = fmt(web);
  $('webBankAmount').innerHTML = `${fmt(web)}<span class="chevron">›</span>`;
  $('webBankAmount').className = 'amount ' + (web < 0 ? 'neg' : 'pos');
  $('totalGrand').textContent = fmt(d.totals.grand);
  $('heroCredit').textContent = fmt(d.totalCredit);
  $('drawerTotal').textContent = fmt(d.shops.reduce((n, s) => n + s.cash, 0));

  $('shopList').innerHTML = d.shops.map((s) => `
    <li><div class="row tappable" data-shop="${esc(s.name)}">
      <span class="name">${esc(Statement.label(s.name))}${s.name === Statement.OFFICE ? ' Cash' : s.name === DRAWER ? ' drawer' : ''}</span>
      <span class="amount ${s.cash < 0 ? 'neg' : 'pos'}">${fmt(s.cash)}<span class="chevron">›</span></span>
    </div></li>`).join('');
  $('floatBox').hidden = !d.shops.some((s) => s.name === DRAWER);

  renderCredit();
  $('totalCredit').textContent = fmt(d.totalCredit);
  $('updatedAt').textContent = 'Updated ' + new Date(d.updatedAt).toLocaleTimeString();
}

// "Last Loyverse import" line on Home. Red when the last run failed, or when nothing has run
// for over a day and a half (the job runs every morning at 6:00), so a missed day is noticed.
function renderSyncStatus(d) {
  const el = $('syncStatus');
  el.hidden = !d.loyverse;
  if (!d.loyverse) return;
  const s = d.lastSync;
  if (!s) { el.className = 'sync-status'; el.textContent = 'Loyverse import: no run recorded yet'; return; }
  const when = new Date(s.when);
  const hours = (Date.now() - when.getTime()) / 3600000;
  const stale = !(hours < 36);
  const at = when.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  let text = `Last Loyverse import: ${at} · `;
  if (!s.ok) text += `FAILED: ${s.message} · tap ⚙ Settings → Check Loyverse to retry`;
  else text += `OK${s.added || s.updated ? ` (${s.added} added, ${s.updated} updated)` : ''}${s.message && s.message !== 'nothing new' ? ` · ${s.message}` : ''}`;
  if (s.ok && stale) text += ' · no import for over a day: check it ran';
  el.className = 'sync-status' + (!s.ok || stale ? ' bad' : '');
  el.textContent = text;
}

// "Needs you" on Home: deliveries or shop moves that didn't reach Loyverse, and Palladium
// sales whose money was never saved (see api/_needs.js). Loaded after Home, because asking
// the Stock sheet takes a few seconds; hidden when there is nothing.
async function loadNeeds() {
  try {
    const resp = await api('/api/dashboard?needs=1');
    if (!resp.ok) return;
    const d = await resp.json();
    const items = d.items || [];
    $('needsCard').hidden = !items.length;
    $('needsCount').textContent = items.length ? `${items.length} thing${items.length === 1 ? '' : 's'}` : '';
    $('needsList').innerHTML = items.map((x) => `
      <li><b>${esc(x.title)}</b><span class="detail">${esc(x.detail)}</span><span class="what">${esc(x.what)}</span>${
        x.action === 'byhand' && !VIEW_ONLY ? `<button type="button" class="ghost-btn needs-btn" data-byhand="${esc(x.orderId)}">I added them</button>` : ''}</li>`).join('');
  } catch (e) { /* offline: Home still works without the list */ }
}
// "I added them" on a delivery whose sizes were added to Loyverse by hand
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-byhand]');
  if (!b) return;
  b.disabled = true; b.textContent = 'Saving…';
  try {
    const resp = await api('/api/dashboard?byhand=1', { method: 'POST', body: JSON.stringify({ orderId: b.dataset.byhand }) });
    const d = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(d.error || 'Could not save');
    loadNeeds();
  } catch (err) {
    b.disabled = false; b.textContent = 'I added them';
    alert(err.message);
  }
});

// Credit customers: the overdue ones with the most money owed first, three on Home until
// "All customers" is tapped.
function renderCredit() {
  const items = DASH.credit.map((c) => {
    let sub = 'no payment recorded';
    let overdue = true;
    let wait = Infinity;
    if (c.daysSince !== null && c.daysSince !== undefined) {
      sub = c.daysSince === 0 ? 'paid today' : `last paid ${c.daysSince} day${c.daysSince === 1 ? '' : 's'} ago`;
      overdue = c.daysSince > (c.overdueDays || 30);
      wait = c.daysSince;
    }
    if (c.balance === 0) { sub = 'settled'; overdue = false; }
    return { c, sub, overdue, wait };
  });
  const overdue = items.filter((x) => x.overdue).sort((a, b) => b.c.balance - a.c.balance || b.wait - a.wait);
  const short = !showAllCustomers && overdue.length > 0 && items.length > 3;
  const shown = short ? overdue.slice(0, 3) : items;
  $('overduePill').hidden = !overdue.length;
  $('overduePill').textContent = `${overdue.length} overdue`;
  $('creditTitle').textContent = short ? 'Chase these first' : 'Credit customers';
  $('creditToggle').hidden = !(overdue.length > 0 && items.length > 3);
  $('creditToggle').textContent = short ? `All ${items.length} customers ›` : 'Overdue only';
  $('creditTotalRow').hidden = short;
  $('creditList').innerHTML = shown.map(({ c, sub, overdue: od }) => `
    <li><div class="row tappable" data-customer="${esc(c.name)}">
      <span class="name">${esc(c.name)}<span class="sub ${od ? 'overdue' : ''}">${sub}</span></span>
      <span class="amount ${c.balance < 0 ? 'neg' : 'pos'}">${fmt(c.balance)}<span class="chevron">›</span></span>
    </div></li>`).join('');
}
$('creditToggle').addEventListener('click', () => { showAllCustomers = !showAllCustomers; renderCredit(); });

function esc(s) { const el = document.createElement('span'); el.textContent = s; return el.innerHTML; }

// Refresh = pull today (and yesterday, for late receipts) from Loyverse into the sheet,
// then reload. Same import as the 6 AM job: rows are updated in place, never doubled,
// so the morning run just tops up today's rows with the final numbers.
let LOYVERSE_ON = null;   // unknown until the first dashboard load
let pulling = false;
let refreshing = false;   // Refresh also reloads leave and asks Loyverse again for shop stock
async function refreshAll() {
  if (pulling) return;   // a second tap while saving could add the same rows twice
  pulling = true;
  const btn = $('refreshBtn');
  btn.disabled = true; btn.classList.add('spinning');
  try {
    if (LOYVERSE_ON !== false && !VIEW_ONLY) {   // the Board only reloads; the import is a change
      try {
        const resp = await api('/api/loyverse-sync', { method: 'POST', body: JSON.stringify({ days: 2 }) });
        const data = await resp.json();
        if (resp.ok) {
          const check = data.results.filter((p) => p.action === 'skip' && !p.kept).length + data.warnings.length;
          if (check) showToast(`Loyverse: ${check} thing${check === 1 ? '' : 's'} to check, see ⚙ Settings → Check Loyverse`, 'error');
          else showToast('Up to date with Loyverse ✓', 'success');
        } else if (resp.status === 409 && data.busy) {
          showToast(data.error, 'error');
        } else if (resp.status !== 400) {
          showToast(`Could not get today from Loyverse: ${data.error || 'server error'}. Showing the sheet as it is.`, 'error');
        }
      } catch (err) {
        showToast('Could not reach Loyverse. Showing the sheet as it is.', 'error');
      }
    }
    TX = null;
    refreshing = true;
    await loadDashboard();
  } finally {
    pulling = false;
    btn.disabled = false; btn.classList.remove('spinning');
  }
}
$('refreshBtn').addEventListener('click', refreshAll);

// ---- Bicasso bank sales: card / QR money from the Retail Sale rows (Bank In) of
// Bicasso 1 and 2, for the dates picked. Defaults to this month so far. The bank's card
// deposit goes to someone else's account and is only checked now and then, so each day's
// bank-in is estimated: card sales less the fee rate learned from the days checked (typed by
// the owner, "Bank Deposits" tab; see api/_cardfees.js). ----
// Nana's QR / PromptPay goes into the same account from 13 Nov 2026 (its cards still go on
// the neighbour's machine, so Nana's Bank In is QR only).
const BANK_SHOPS = ['Bicasso 1', 'Bicasso 2', 'Nana'];
const shopTag = (s) => s.replace('Bicasso ', 'B');
// Does the bank's card deposit also pay the QR / PromptPay money? If not, QR arrives on its
// own and the fee is worked out on card sales only.
const DEPOSIT_WITH_QR = false;
// KBank's dearest card (foreign platinum+, 3.15%) plus 7% VAT: a fee above this is wrong
const MAX_FEE_PCT = 3.15 * 1.07, MIN_FLAG_BAHT = 20;
const fmt2 = (n) => (n < 0 ? '−฿' : '฿') + Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => (n == null ? '—' : `${n.toFixed(2)}%`);
let BANK_DEPOSITS = {};
let BANK_RATE = { rate: 2.60, days: 0 };   // replaced by the server's learned rate
let BANK_QR = new Map();      // date -> that day's QR / Scan receipts (each lands in the bank on its own)
let BANK_SPLIT = new Map();   // date -> { card, qr } from the Loyverse receipts
let BANK_SEQ = 0;
function initBankCard() {
  if (!$('bankFrom').value) {
    const now = new Date();
    $('bankFrom').value = isoOf(new Date(now.getFullYear(), now.getMonth(), 1));
    $('bankTo').value = isoOf(now);
  }
  loadBankCard();
}
const daySales = (sp) => Math.round((DEPOSIT_WITH_QR ? sp.card + sp.qr : sp.card) * 100) / 100;
// Same rules as feeSummary in api/_cardfees.js (tested there): change both together
function bankFees(dates) {
  const rate = BANK_RATE.rate;
  const rows = dates.map((date) => {
    const sp = BANK_SPLIT.get(date);
    const dep = BANK_DEPOSITS[date];
    const received = dep ? dep.amount : null;
    if (!sp) return { date, sales: null, received, fee: null, pct: null, expected: null, flag: '' };
    const sales = daySales(sp);
    const fee = received == null ? null : Math.round((sales - received) * 100) / 100;
    const r = { date, card: sp.card, qr: sp.qr, sales, received, fee, pct: received == null || !(sales > 0) ? null : (fee / sales) * 100 };
    r.expected = sales * (1 - rate / 100);
    r.flag = '';
    if (received != null) {
      if (fee < -0.5) r.flag = 'more';
      else if (received < sales * (1 - MAX_FEE_PCT / 100) - MIN_FLAG_BAHT) { r.flag = 'short'; r.short = sales * (1 - MAX_FEE_PCT / 100) - received; }
    }
    return r;
  });
  return new Map(rows.map((r) => [r.date, r]));
}
async function loadBankCard() {
  const r = { from: $('bankFrom').value || null, to: $('bankTo').value || null };
  if (r.from && r.to && r.from > r.to) {
    $('bankList').innerHTML = '<li><div class="row"><span class="name sub overdue">The first date must be before the second</span></div></li>';
    $('bankTotal').textContent = '—'; $('bankDays').textContent = ''; $('bankDaily').hidden = true; $('bankFees').hidden = true;
    return;
  }
  $('bankList').innerHTML = '<li><div class="row"><span class="name sub">Loading…</span></div></li>';
  let tx;
  // Deposits and the card / QR split load alongside; the sales show even if they fail.
  const extras = loadBankExtras(r);
  try { tx = await loadTx(); } catch (err) {
    $('bankList').innerHTML = `<li><div class="row"><span class="name sub overdue">Could not load: ${esc(err.message)}</span></div></li>`;
    return;
  }
  const rows = tx.filter((t) => shown(t) && t.category === 'Retail Sale' && BANK_SHOPS.includes(t.shop) && t.bankIn && inRange(t.date, r));
  const byShop = Object.fromEntries(BANK_SHOPS.map((s) => [s, 0]));
  const byDay = new Map();
  for (const t of rows) {
    byShop[t.shop] += t.bankIn;
    const d = byDay.get(t.date) || Object.fromEntries(BANK_SHOPS.map((s) => [s, 0]));
    d[t.shop] += t.bankIn;
    byDay.set(t.date, d);
  }
  const total = BANK_SHOPS.reduce((n, s) => n + byShop[s], 0);
  $('bankList').innerHTML = BANK_SHOPS.map((s) => `
    <li><div class="row"><span class="name">${esc(s)}</span><span class="amount">${fmt(byShop[s])}</span></div></li>`).join('');
  $('bankTotal').textContent = fmt(total);
  $('bankDays').textContent = byDay.size ? `${byDay.size} day${byDay.size === 1 ? '' : 's'} with card sales` : 'no card sales in these dates';
  const seq = ++BANK_SEQ;   // the dates can change again before this finishes
  BANK_DAYS = new Map([...byDay].sort((a, b) => (a[0] < b[0] ? 1 : -1)));
  BANK_SPLIT = new Map(); BANK_DEPOSITS = {}; BANK_QR = new Map();
  renderBankDays();
  const x = await extras;
  if (seq !== BANK_SEQ) return;
  BANK_DEPOSITS = x.deposits; BANK_SPLIT = x.split; BANK_RATE = x.rate; BANK_QR = x.qr;
  renderBankDays(x.note);
}
// The bank deposits for the dates, and every card / QR receipt (to split card from QR).
// Returns a note to show if something couldn't be loaded.
async function loadBankExtras(r) {
  const from = r.from || isoOf(new Date()), to = r.to || isoOf(new Date());
  const notes = [];
  let deposits = {}, rate = BANK_RATE;
  const deps = api(`/api/bank-deposits?from=${from}&to=${to}`).then(async (resp) => {
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    deposits = data.deposits || {};
    if (data.rate > 0) rate = { rate: data.rate, days: data.rateDays || 0 };
  }).catch((err) => notes.push(`Could not load the checked bank deposits: ${err.message}`));
  const splitMap = new Map(), qrMap = new Map();
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  const split = days > 30
    ? Promise.resolve(notes.push('Pick 31 days or fewer to see card vs QR and the bank fee'))
    : api(`/api/bank-deposits?receipts=1&from=${from}&to=${to}`).then(async (resp) => {
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Server error');
      const byDate = new Map();
      for (const l of data.receipts) {
        const sp = splitMap.get(l.date) || { card: 0, qr: 0 };
        sp.qr += l.qr || 0; sp.card += l.amount - (l.qr || 0);
        splitMap.set(l.date, sp);
        byDate.set(l.date, [...(byDate.get(l.date) || []), l]);
        if (l.qr) qrMap.set(l.date, [...(qrMap.get(l.date) || []), l]);
      }
      // the day lists below then open without asking Loyverse again
      for (let d = from; d <= to; d = isoOf(new Date(Date.parse(d + 'T12:00:00') + 86400000))) {
        if (!CARD_RECEIPTS.has(d)) CARD_RECEIPTS.set(d, Promise.resolve(byDate.get(d) || []));
      }
    }).catch((err) => notes.push(`Could not split card from QR (Loyverse): ${err.message}`));
  await Promise.all([deps, split]);
  return { note: notes.join(' · '), deposits, rate, split: splitMap, qr: qrMap };
}
function renderBankDays(note) {
  const dates = [...new Set([...BANK_DAYS.keys(), ...BANK_SPLIT.keys(), ...Object.keys(BANK_DEPOSITS)])].sort().reverse();
  const fees = bankFees(dates);
  const all = [...fees.values()].filter((f) => f.sales != null);
  const sum = (xs, k) => xs.reduce((n, f) => n + f[k], 0);
  const sales = sum(all, 'sales'), fee = sales - sum(all, 'expected');
  const dayTotal = (date) => { const d = BANK_DAYS.get(date); return d ? BANK_SHOPS.reduce((n, s) => n + d[s], 0) : 0; };
  // the card + QR total shown above, for the days whose card / QR split is known
  const total = all.reduce((n, f) => n + dayTotal(f.date), 0);
  const qrTotal = sum(all, 'qr'), cardIn = sales - fee;
  const rateNote = BANK_RATE.days
    ? `${pct(BANK_RATE.rate)}, learned from ${BANK_RATE.days} checked day${BANK_RATE.days === 1 ? '' : 's'}`
    : `${pct(BANK_RATE.rate)} fee`;
  $('bankFees').hidden = note === undefined;
  $('bankFees').innerHTML = all.length ? `
    <li><div class="row"><span class="name">Card deposits (estimated)<span class="sub">card ${fmt(sales)} − ${rateNote}</span></span><span class="amount">${fmt2(cardIn)}</span></div></li>
    <li><div class="row"><span class="name">QR / Scan<span class="sub">no fee, each one arrives on its own</span></span><span class="amount">${fmt2(qrTotal)}</span></div></li>
    <li><div class="row total-row"><span class="name">Bank in (estimated)</span><strong>${fmt2(cardIn + qrTotal)}</strong></div></li>`
    : '<li><div class="row"><span class="name sub">No card sales in these dates</span></div></li>';
  if (note) $('bankFees').innerHTML += `<li><div class="row"><span class="name sub overdue">${esc(note)}</span></div></li>`;
  $('bankDaily').hidden = !dates.length;
  if (note !== undefined) $('bankDaily').open = true;
  // Each day lists what the bank app should show for it, newest first like the bank: the
  // card deposit (dated 23:59), then each QR / Scan payment with its time.
  $('bankDayList').innerHTML = dates.map((date) => {
    const d = BANK_DAYS.get(date) || Object.fromEntries(BANK_SHOPS.map((s) => [s, 0]));
    const f = fees.get(date);
    const dep = BANK_DEPOSITS[date];
    const qrs = [...(BANK_QR.get(date) || [])].reverse();
    const lines = note === undefined || !f || f.sales == null ? '' : `
      <li class="bank-line"><div class="row"><span class="name">Card deposit · 23:59<span class="sub">card ${fmt2(f.card)} − ${pct(BANK_RATE.rate)} fee (est.)${dep ? ` · bank paid ${fmt2(dep.amount)}` : ''}</span></span><span class="amount">≈ ${fmt2(f.expected)}</span></div></li>
      ${qrs.map((l) => `<li class="bank-line"><div class="row"><span class="name">QR / Scan · ${esc(l.time)}<span class="sub">${esc(l.shop.replace('Bicasso ', 'B'))} #${esc(l.number)}${l.refund ? ' · refund' : ''}</span></span><span class="amount">${fmt2(l.qr)}</span></div></li>`).join('')}`;
    return `
    <li class="bank-day-block"><div class="row bank-day-head"><span class="name">${fmtDate(date)}<span class="sub">${BANK_SHOPS.filter((s) => s !== 'Nana' || d[s]).map((s) => `${shopTag(s)} ${fmt(d[s])}`).join(' · ')}</span></span>
      <span class="amount">${f && f.sales != null ? fmt2(f.expected + f.qr) : fmt(BANK_SHOPS.reduce((n, s) => n + d[s], 0))}</span></div>
      <ul class="rows bank-lines">${lines}</ul>
      <details class="bank-day" data-date="${date}"><summary class="link-btn">All receipts</summary>
      <ul class="rows bank-receipts"></ul></details></li>`;
  }).join('');
}
let BANK_DAYS = new Map();
// Tap a day: its single card / QR receipts, read live from Loyverse (the sheet keeps only
// the day's total). Fetched once per day and kept until the page reloads.
const CARD_RECEIPTS = new Map();
async function loadCardReceipts(date) {
  if (CARD_RECEIPTS.has(date)) return CARD_RECEIPTS.get(date);
  const p = (async () => {
    const resp = await api(`/api/bank-deposits?receipts=1&from=${date}&to=${date}`);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    return data.receipts;
  })();
  CARD_RECEIPTS.set(date, p);
  p.catch(() => CARD_RECEIPTS.delete(date));
  return p;
}
async function showCardReceipts(det) {
  const date = det.dataset.date;
  const list = det.querySelector('.bank-receipts');
  if (list.dataset.done) return;
  list.innerHTML = '<li><div class="row"><span class="name sub">Loading receipts from Loyverse…</span></div></li>';
  let lines;
  try { lines = await loadCardReceipts(date); } catch (err) {
    list.innerHTML = `<li><div class="row"><span class="name sub overdue">Could not load receipts: ${esc(err.message)}</span></div></li>`;
    return;
  }
  list.dataset.done = '1';
  if (!lines.length) {
    list.innerHTML = '<li><div class="row"><span class="name sub">No card / QR receipts in Loyverse for this day</span></div></li>';
    return;
  }
  // If someone corrected the day's Bank In by hand, the receipts won't add up to it: say so.
  const sheet = BANK_DAYS.get(date) || {};
  const notes = BANK_SHOPS.map((s) => {
    const sum = lines.filter((l) => l.shop === s).reduce((n, l) => n + l.amount, 0);
    return Math.abs(sum - (sheet[s] || 0)) > 0.5 ? `${s}: receipts add up to ${fmt(sum)}, the sheet has ${fmt(sheet[s] || 0)}` : '';
  }).filter(Boolean);
  list.innerHTML = lines.map((l) => `
    <li><div class="row"><span class="name">${esc(l.time)} · ${esc(l.shop.replace('Bicasso ', 'B'))}<span class="sub">${l.number ? `#${esc(l.number)} · ` : ''}${esc(l.methods.join(', '))}${l.refund ? ' · refund' : ''}</span></span>
      <span class="amount${l.refund ? ' overdue' : ''}">${l.refund ? '−' : ''}${fmt(Math.abs(l.amount))}</span></div></li>`).join('')
    + `<li><div class="row"><span class="name sub">${lines.length} receipt${lines.length === 1 ? '' : 's'}</span></div></li>`
    + notes.map((n) => `<li><div class="row"><span class="name sub overdue">${esc(n)}</span></div></li>`).join('');
}
$('bankDayList').addEventListener('toggle', (e) => {
  if (e.target.matches('.bank-day') && e.target.open) showCardReceipts(e.target);
}, true);
$('bankFrom').addEventListener('change', loadBankCard);
$('bankTo').addEventListener('change', loadBankCard);

// ================= per-shop / per-customer detail =================
// Owner's choice (5 Dec 2026): entries dated before 27 Nov 2026 are hidden in every list.
// They stay in the sheet and still count in every balance (drawer, bank, money owed,
// the statement's opening balance); only the lines themselves are not shown.
const SHOW_FROM = '2026-11-27';
const shown = (t) => t.date >= SHOW_FROM;
let TX = null;
let TX_LOADING = null;   // shared, so Home, the day sheet and Reports don't each fetch it
async function loadTx(force) {
  if (TX && !force) return TX;
  if (TX_LOADING && !force) return TX_LOADING;
  const p = (async () => {
    const resp = await api('/api/transactions');
    if (!resp.ok) throw new Error((await resp.json()).error || 'Server error');
    TX = (await resp.json()).transactions;
    return TX;
  })();
  TX_LOADING = p;
  p.catch(() => {}).finally(() => { if (TX_LOADING === p) TX_LOADING = null; });
  return p;
}

function fmtDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split('-');
  return `${+d}/${+m}/${y}`;
}
const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.row - b.row);
const byDateAsc = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row);

function pad(n) { return String(n).padStart(2, '0'); }
function isoOf(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function periodRange(preset) {
  const now = new Date();
  if (preset === 'month') return { from: isoOf(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoOf(new Date(now.getFullYear(), now.getMonth() + 1, 0)), label: 'This month' };
  if (preset === 'lastmonth') return { from: isoOf(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: isoOf(new Date(now.getFullYear(), now.getMonth(), 0)), label: 'Last month' };
  if (preset === 'year') return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31`, label: 'This year' };
  if (preset === 'custom') return { from: $('fromDate').value || null, to: $('toDate').value || null, label: 'Custom', custom: true };
  return { from: null, to: null, label: 'All time' };
}
function inRange(dateStr, r) {
  if (r.from && dateStr < r.from) return false;
  if (r.to && dateStr > r.to) return false;
  return true;
}

let currentDetail = null;

async function openDetail(kind, name) {
  showPage('detail');
  $('detailTitle').textContent = kind === 'bank' ? (name === Statement.WEBSITE ? 'Website Bank (Stripe)' : 'Bank (KBank)') : kind === 'shop' ? Statement.label(name) : name;
  $('detailSub').textContent = 'Loading…';
  $('detailSummary').innerHTML = '';
  $('detailList').innerHTML = '';
  $('detailEmpty').hidden = true;
  $('detailFilter').hidden = true;
  $('detailPeriod').value = 'all';
  $('customRange').hidden = true;
  $('shareBtn').hidden = kind !== 'customer';
  currentDetail = { kind, name, allRows: [], headline: 0 };
  try {
    const tx = await loadTx();
    if (kind === 'bank') {
      const rows = Statement.bankRows(tx, name === Statement.WEBSITE);
      currentDetail.allRows = rows;
      currentDetail.headline = rows.length ? rows[rows.length - 1]._run : 0;
      $('detailFilter').hidden = false;
      renderDetail();
      return;
    }
    let rows = tx.filter((t) => (kind === 'shop' ? t.shop === name : t.customer === name));
    // Office Cash: a shop's collection is saved on the shop's own row (its cash out), so
    // show each one here too as cash coming in, the same way Home counts the Office card.
    if (kind === 'shop' && name === Statement.OFFICE) {
      rows = rows.concat(tx.filter((t) => t.category === 'Collection (to Palladium)' && t.shop !== name && t.cashOut)
        .map((t) => ({ ...t, cashIn: t.cashOut, cashOut: 0, bankIn: 0, bankOut: 0, category: `Collection from ${Statement.label(t.shop)}` })));
    }
    rows.sort(byDateAsc);
    // running total computed cumulatively over ALL of this shop's/customer's rows
    let run = 0;
    rows.forEach((t) => {
      if (kind === 'shop') run += t.cashIn - t.cashOut;
      else if (t.category === 'Credit Sale') run += t.creditAmount;
      else if (t.category === 'Customer Payment') run -= (t.cashIn + t.bankIn);
      t._run = run;
    });
    currentDetail.allRows = rows;
    currentDetail.headline = rows.length ? rows[rows.length - 1]._run : 0;
    $('detailFilter').hidden = false;
    renderDetail();
  } catch (e) {
    $('detailSub').textContent = 'Could not load: ' + e.message;
  }
}

function renderDetail() {
  const { kind, headline, allRows } = currentDetail;
  const r = periodRange($('detailPeriod').value);
  const filtered = allRows.filter((t) => shown(t) && inRange(t.date, r));
  $('detailSub').textContent = `${r.label} · ${filtered.length} transaction${filtered.length === 1 ? '' : 's'}`;

  if (kind === 'bank') {
    let bankIn = 0, bankOut = 0;
    filtered.forEach((t) => { bankIn += t.bankIn; bankOut += t.bankOut; });
    $('detailListLabel').textContent = 'In & Out';
    $('detailSummary').innerHTML = `
      <div class="total-card in"><span class="label">Money In</span><span class="value">${fmt(bankIn)}</span></div>
      <div class="total-card out"><span class="label">Money Out</span><span class="value">${fmt(bankOut)}</span></div>
      <div class="total-card grand wide"><span class="label">Bank balance (all-time)</span><span class="value">${fmt(headline)}</span></div>`;
  } else if (kind === 'shop') {
    let cashIn = 0, cashOut = 0, bankIn = 0, bankOut = 0;
    filtered.forEach((t) => { cashIn += t.cashIn; cashOut += t.cashOut; bankIn += t.bankIn; bankOut += t.bankOut; });
    $('detailListLabel').textContent = 'In & Out';
    $('detailSummary').innerHTML = `
      <div class="total-card in"><span class="label">Cash In</span><span class="value">${fmt(cashIn)}</span></div>
      <div class="total-card out"><span class="label">Cash Out</span><span class="value">${fmt(cashOut)}</span></div>
      <div class="total-card in"><span class="label">Bank In</span><span class="value">${fmt(bankIn)}</span></div>
      <div class="total-card out"><span class="label">Bank Out</span><span class="value">${fmt(bankOut)}</span></div>
      <div class="total-card grand wide"><span class="label">Net Cash in Drawer (all-time)</span><span class="value">${fmt(headline)}</span></div>`;
  } else {
    let charged = 0, paid = 0;
    filtered.forEach((t) => { if (t.category === 'Credit Sale') charged += t.creditAmount; if (t.category === 'Customer Payment') paid += t.cashIn + t.bankIn; });
    $('detailListLabel').textContent = 'Statement';
    $('detailSummary').innerHTML = `
      <div class="total-card"><span class="label">Charged</span><span class="value" style="color:var(--amber)">${fmt(charged)}</span></div>
      <div class="total-card in"><span class="label">Paid</span><span class="value">${fmt(paid)}</span></div>
      <div class="total-card grand wide"><span class="label">Balance Owed (all-time)</span><span class="value">${fmt(headline)}</span></div>`;
  }

  if (!filtered.length) { $('detailList').innerHTML = ''; $('detailEmpty').hidden = false; return; }
  $('detailEmpty').hidden = true;
  const runLabel = kind === 'shop' ? 'drawer' : kind === 'bank' ? 'bank' : 'balance';
  $('detailList').innerHTML = filtered.slice().sort(byDateDesc).map((t) => {
    const amts = [];
    if (kind === 'bank') {
      if (t.bankIn) amts.push(`<span class="amt in">+${fmt(t.bankIn)}</span>`);
      if (t.bankOut) amts.push(`<span class="amt out">−${fmt(t.bankOut)}</span>`);
    } else if (kind === 'shop') {
      if (t.cashIn) amts.push(`<span class="amt in">+${fmt(t.cashIn)} cash</span>`);
      if (t.bankIn) amts.push(`<span class="amt in">+${fmt(t.bankIn)} bank</span>`);
      if (t.cashOut) amts.push(`<span class="amt out">−${fmt(t.cashOut)} cash</span>`);
      if (t.bankOut) amts.push(`<span class="amt out">−${fmt(t.bankOut)} bank</span>`);
    } else if (t.category === 'Credit Sale') amts.push(`<span class="amt credit">+${fmt(t.creditAmount)}</span>`);
    else if (t.category === 'Customer Payment') amts.push(`<span class="amt pay">−${fmt(t.cashIn + t.bankIn)}</span>`);
    const opening = /opening/i.test(t.notes);
    const label = (kind === 'customer' && opening) ? 'Opening balance' : kind === 'bank' ? bankLabel(t) : t.category;
    const meta = fmtDate(t.date) + (kind === 'bank' && t.shop ? ' · ' + esc(Statement.label(t.shop)) : '') + (t.notes && !(kind === 'customer' && opening) ? ' · ' + esc(t.notes) : '');
    return `<li><div class="tx tappable" data-row="${t.row}">
      <div class="tx-left"><div class="tx-cat">${esc(label)}</div><div class="tx-meta">${meta}</div></div>
      <div class="tx-amounts">${amts.join('') || '<span class="amt">—</span>'}<span class="amt-run">${runLabel} ${fmt(t._run)}</span><span class="chevron">›</span></div>
    </div></li>`;
  }).join('');
}

// Plain names on the Bank page: what the money is, not the sheet's category name
function bankLabel(t) {
  if (t.shop === Statement.WEBSITE) {
    if (t.category === 'Retail Sale') return t.bankIn < 0 ? 'Website refund' : 'Website order';
    if (t.category === 'Card Fee') return 'Stripe fee';
  }
  if (t.category === 'Retail Sale') return 'Card / QR sales';
  if (t.category === 'Card Fee') return 'Card fee (estimated)';
  return Statement.catLabel(t.category);
}

function buildStatement() {
  const { name, allRows, headline } = currentDetail;
  const r = periodRange($('detailPeriod').value);
  const filtered = allRows.filter((t) => shown(t) && inRange(t.date, r)).sort(byDateAsc);
  // Balance carried in from the hidden lines before 27 Nov (or before the period picked)
  const firstAt = filtered.length ? allRows.indexOf(filtered[0]) : -1;
  const carried = firstAt > 0 ? allRows[firstAt - 1]._run : 0;
  const broughtForward = carried && filtered.length ? `<tr><td>${fmtDate(filtered[0].date)}</td><td>Balance brought forward</td><td class="num"></td><td class="num"></td><td class="num">${fmt(carried)}</td></tr>` : '';
  const body = broughtForward + filtered.map((t) => {
    const opening = /opening/i.test(t.notes);
    let charge = '', payment = '', desc = '';
    if (t.category === 'Credit Sale') { charge = fmt(t.creditAmount); desc = opening ? 'Opening balance' : 'Credit sale' + (t.notes ? ' — ' + esc(t.notes) : ''); }
    else if (t.category === 'Customer Payment') { payment = fmt(t.cashIn + t.bankIn); desc = 'Payment received' + (t.notes ? ' — ' + esc(t.notes) : ''); }
    else return '';
    return `<tr><td>${fmtDate(t.date)}</td><td>${desc}</td><td class="num">${charge}</td><td class="num">${payment}</td><td class="num">${fmt(t._run)}</td></tr>`;
  }).join('');
  const periodLine = r.from || r.to ? `<br>Period: ${r.label}${r.from ? ' (' + fmtDate(r.from) + ' – ' + fmtDate(r.to || isoOf(new Date())) + ')' : ''}` : '';
  $('printArea').innerHTML = `
    <h1>Burmelin Finance</h1>
    <div class="ph-sub">Customer Statement — <strong>${esc(name)}</strong><br>Generated ${new Date().toLocaleDateString()}${periodLine}</div>
    <table>
      <thead><tr><th>Date</th><th>Description</th><th class="num">Charge</th><th class="num">Payment</th><th class="num">Balance</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr class="total-line"><td colspan="4">Balance Owed (total)</td><td class="num">${fmt(headline)}</td></tr></tfoot>
    </table>
    <div class="ph-foot">Generated from Burmelin Finance records.</div>`;
}

$('detailPeriod').addEventListener('change', () => {
  const custom = $('detailPeriod').value === 'custom';
  $('customRange').hidden = !custom;
  if (!custom || $('fromDate').value || $('toDate').value) renderDetail();
});
$('fromDate').addEventListener('change', renderDetail);
$('toDate').addEventListener('change', renderDetail);

$('backBtn').addEventListener('click', () => openTab(currentTab));
$('shareBtn').addEventListener('click', () => {
  if (!currentDetail || currentDetail.kind !== 'customer') return;
  buildStatement();
  window.print();
});
$('shopList').addEventListener('click', (e) => { const el = e.target.closest('[data-shop]'); if (el) openDetail('shop', el.dataset.shop); });
$('bankRow').addEventListener('click', () => openDetail('bank', 'Bank'));
$('heroBank').addEventListener('click', () => openDetail('bank', 'Bank'));
$('webBankRow').addEventListener('click', () => openDetail('bank', Statement.WEBSITE));
$('heroWeb').addEventListener('click', () => openDetail('bank', Statement.WEBSITE));
$('creditList').addEventListener('click', (e) => { const el = e.target.closest('[data-customer]'); if (el) openDetail('customer', el.dataset.customer); });

// ---- record form ----
function populateForm() {
  if (!LISTS) return;
  const cat = $('fCategory');
  if (cat.options.length <= 1) {
    const groups = { Income: [], Expense: [], Transfer: [] };
    LISTS.categories.forEach((c) => (groups[c.type] || (groups[c.type] = [])).push(c.name));
    for (const [type, names] of Object.entries(groups)) {
      if (!names.length) continue;
      const og = document.createElement('optgroup');
      og.label = type;
      names.forEach((n) => { const o = document.createElement('option'); o.value = n; o.textContent = Statement.catLabel(n); og.appendChild(o); });
      cat.appendChild(og);
    }
    // The import's card fee rows: editable even if the sheet's Lists tab doesn't name the category.
    if (![...cat.options].some((o) => o.value === 'Card Fee')) {
      const og = cat.querySelector('optgroup[label="Expense"]') || cat.appendChild(Object.assign(document.createElement('optgroup'), { label: 'Expense' }));
      const o = document.createElement('option'); o.value = o.textContent = 'Card Fee'; og.appendChild(o);
    }
    // App-only shortcut for setting a credit customer's starting debt.
    const ogSetup = document.createElement('optgroup');
    ogSetup.label = 'Setup';
    const oOpen = document.createElement('option');
    oOpen.value = 'Credit Opening Balance';
    oOpen.textContent = 'Credit Opening Balance';
    ogSetup.appendChild(oOpen);
    cat.appendChild(ogSetup);
    // App-only correction entry (only add if the sheet's Lists doesn't already have it).
    if (![...cat.options].some((o) => o.value === 'Adjustment')) {
      const ogFix = document.createElement('optgroup');
      ogFix.label = 'Correction';
      const oAdj = document.createElement('option');
      oAdj.value = 'Adjustment';
      oAdj.textContent = 'Adjustment';
      ogFix.appendChild(oAdj);
      cat.appendChild(ogFix);
    }
  }
  const shop = $('fShop');
  if (!shop.options.length) {
    LISTS.shops.forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = Statement.label(s); shop.appendChild(o); });
  }
  const cust = $('fCustomer');
  if (!cust.options.length) {
    LISTS.customers.forEach((c) => { const o = document.createElement('option'); o.value = c; o.textContent = c; cust.appendChild(o); });
  }
  const dShop = $('dShop');
  if (!dShop.options.length) {
    LISTS.shops.forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = Statement.label(s); dShop.appendChild(o); });
  }
  renderShopChips();
  updateCollectionVisibility();
}

// ---- expense categories for the Daily screen (everything the sheet marks "Expense") ----
function expenseCategories() {
  const fromList = (LISTS && LISTS.categories || [])
    .filter((c) => c.type === 'Expense' && c.name !== 'Card Fee')   // the import writes card fees
    .map((c) => c.name);
  return fromList.length ? fromList : ['Supplier Pay', 'Salary', 'Wages', 'Commission', 'Rent', 'Gov Tax', 'Home Expenses', 'Other Expense'];
}

function todayLocalISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
$('fDate').value = todayLocalISO();

// ---- 5-day lock (the server checks the same rule in api/_datelock.js) ----
// Entries may be dated at most LOCK_DAYS days back, counted in Thai time: on 5 Dec, 30 Nov is the oldest.
const LOCK_DAYS = 5;
function oldestAllowedISO() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
  const t = new Date(today + 'T00:00:00Z');   // not shiftISO: that is defined further down the file
  t.setUTCDate(t.getUTCDate() - LOCK_DAYS);
  return t.toISOString().slice(0, 10);
}
const isLocked = (iso) => !!iso && iso < oldestAllowedISO();
const lockMsg = () => `Locked: only the last ${LOCK_DAYS} days can be entered or changed (oldest ${fmtDate(oldestAllowedISO())}).`;
function applyDateLock() {
  const min = oldestAllowedISO();
  $('fDate').min = min; $('dDate').min = min;
  $('advDate').min = $('advFrom').value === 'earlier' ? '' : min;
  document.querySelectorAll('.lock-hint').forEach((el) => { el.textContent = `Only the last ${LOCK_DAYS} days (from ${fmtDate(min)}).`; });
}
applyDateLock();
document.addEventListener('visibilitychange', () => { if (!document.hidden) applyDateLock(); });
$('advFrom').addEventListener('change', applyDateLock);

$('fCategory').addEventListener('change', () => {
  const rule = RULES[$('fCategory').value];
  if (!rule) return;

  // amount inputs
  $('amountFields').innerHTML = rule.fields.map((f) => `
    <label class="amount-field">
      <span>${FIELD_LABELS[f]}</span>
      <span class="currency-wrap"><input type="number" inputmode="decimal" min="0" step="any" id="amt_${f}" placeholder="0"></span>
    </label>`).join('');

  // Credit rows always use the customer's own shop: show the customer, hide the redundant Shop.
  const needsCust = NEEDS_CUSTOMER.includes($('fCategory').value);
  $('rowCustomer').hidden = !needsCust;
  $('rowShop').hidden = needsCust;
  if (needsCust) $('fShop').value = customerShop($('fCustomer').value);
  $('fShop').disabled = false;

  $('ruleHint').textContent = rule.hint;
});

$('fCustomer').addEventListener('change', () => {
  if (NEEDS_CUSTOMER.includes($('fCategory').value)) $('fShop').value = customerShop($('fCustomer').value);
});

$('txForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const category = $('fCategory').value;
  const rule = RULES[category];
  if (!rule) return showToast('Pick a category first', 'error');
  if (isLocked($('fDate').value) || (editingTx && isLocked(editingTx.date))) return showToast(lockMsg(), 'error');

  // "Credit Opening Balance" is an app-only shortcut. It's written to the sheet as a
  // Credit Sale (what the Credit Aging tab counts), tagged in Notes so it stays distinguishable.
  let apiCategory = category;
  let notes = $('fNotes').value.trim();
  if (category === 'Credit Opening Balance') {
    apiCategory = 'Credit Sale';
    if (!notes) notes = 'Opening balance';
  }
  // An adjustment must always say why, so the correction is traceable later.
  if (category === 'Adjustment' && !notes) {
    return showToast('Add a note explaining the adjustment', 'error');
  }

  const body = {
    category: apiCategory,
    shop: $('fShop').value,
    customer: NEEDS_CUSTOMER.includes(category) ? $('fCustomer').value : '',
    date: $('fDate').value,
    notes,
  };
  let any = false;
  for (const f of rule.fields) {
    const v = parseFloat(($(`amt_${f}`) || {}).value || '0') || 0;
    body[f] = v;
    if (v > 0) any = true;
  }
  if (!any) return showToast('Enter an amount', 'error');

  const isEdit = editingRow !== null;
  if (isEdit) { body.row = editingRow; body.original = originalOf(editingTx); }
  // ask about a big expense when it is new or its amount was changed
  const sameAmount = isEdit && editingTx && (Number(editingTx.cashOut) || 0) === (Number(body.cashOut) || 0)
    && (Number(editingTx.bankOut) || 0) === (Number(body.bankOut) || 0);
  if (!sameAmount && !confirmBigExpenses([body])) return;

  const btn = $('saveBtn');
  btn.disabled = true; btn.textContent = isEdit ? 'Updating…' : 'Saving…';
  try {
    const data = await saveJSON('/api/transaction', isEdit ? 'PUT' : 'POST', body);
    if (isEdit) {
      showToast(`Updated ✓ ${category} — ${body.shop}${data.mock ? ' (sample mode)' : ''}`, 'success');
      cancelEdit();
      loadDashboardSoon();
    } else {
      showToast(`Saved ✓ ${category} — ${body.shop}${data.mock ? ' (sample mode)' : ''}`, 'success');
      rule.fields.forEach((f) => { const el = $(`amt_${f}`); if (el) el.value = ''; });
      $('fNotes').value = '';
      loadDashboardSoon();
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = isEdit ? 'Update Transaction' : 'Save Transaction';
  }
});

let dashTimer = null;
function loadDashboardSoon() { TX = null; clearTimeout(dashTimer); dashTimer = setTimeout(loadDashboard, 400); }

let toastTimer = null;
function showToast(msg, kind, id = 'toast') {
  const t = $(id);
  t.textContent = msg;
  t.className = 'toast ' + (kind || '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---- edit transaction ----
let editingRow = null;
let editingTx = null;   // the entry as the app showed it, so the server can check the row still holds it

// What the server compares with the sheet row before changing or deleting it
function originalOf(tx) {
  if (!tx) return null;
  const { date, shop, customer, category, cashIn, bankIn, cashOut, bankOut, creditAmount } = tx;
  return { date, shop, customer, category, cashIn, bankIn, cashOut, bankOut, creditAmount };
}

function startEdit(tx) {
  editingRow = tx.row;
  editingTx = tx;
  $('deleteBtn').hidden = false;
  setTab('money');
  addSub = 'record';
  showPage('record');

  const isOpeningBalance = tx.category === 'Credit Sale' && /opening/i.test(tx.notes);
  const catValue = isOpeningBalance ? 'Credit Opening Balance' : tx.category;
  $('fCategory').value = catValue;
  $('fCategory').dispatchEvent(new Event('change'));

  $('fShop').value = tx.shop;
  if (NEEDS_CUSTOMER.includes(catValue) || NEEDS_CUSTOMER.includes(tx.category)) {
    $('fCustomer').value = tx.customer;
  }
  $('fDate').value = tx.date;
  $('fNotes').value = isOpeningBalance && tx.notes.toLowerCase() === 'opening balance' ? '' : tx.notes;

  const rule = RULES[catValue];
  if (rule) {
    rule.fields.forEach((f) => {
      const el = $(`amt_${f}`);
      if (el && tx[f]) el.value = tx[f];
    });
  }

  $('saveBtn').textContent = 'Update Transaction';
  $('editBanner').hidden = false;
  // An entry older than the lock can be looked at but not changed or deleted
  const locked = isLocked(tx.date);
  $('saveBtn').disabled = locked;
  $('deleteBtn').disabled = locked;
  $('editLocked').hidden = !locked;
  if (locked) $('editLocked').textContent = lockMsg();
}

function cancelEdit() {
  editingRow = null;
  editingTx = null;
  $('deleteBtn').hidden = true;
  $('saveBtn').textContent = 'Save Transaction';
  $('saveBtn').disabled = false; $('deleteBtn').disabled = false; $('editLocked').hidden = true;
  $('editBanner').hidden = true;
  $('fCategory').value = '';
  $('amountFields').innerHTML = '';
  $('ruleHint').textContent = '';
  $('fNotes').value = '';
  $('fDate').value = todayLocalISO();
  $('rowCustomer').hidden = true;
  $('rowShop').hidden = false;

  if (currentDetail) {
    openDetail(currentDetail.kind, currentDetail.name);
  }
}

$('cancelEdit').addEventListener('click', cancelEdit);

// Delete the entry being edited (instead of deleting rows in the sheet by hand)
$('deleteBtn').addEventListener('click', async () => {
  if (editingRow === null || !editingTx) return;
  const t = editingTx;
  if (isLocked(t.date)) return showToast(lockMsg(), 'error');
  const amount = t.cashIn + t.bankIn + t.cashOut + t.bankOut + t.creditAmount;
  if (!confirm(`Delete this entry?\n\n${t.category} · ${t.shop} · ${fmtDate(t.date)} · ${fmt(amount)}\n\nIt is removed from the sheet.`)) return;
  const btn = $('deleteBtn');
  btn.disabled = true; btn.textContent = 'Deleting…';
  try {
    const data = await saveJSON('/api/transaction', 'DELETE', { row: editingRow, original: originalOf(t) });
    showToast(`Deleted ✓ ${t.category} — ${t.shop}${data.mock ? ' (sample mode)' : ''}`, 'success');
    TX = null;
    cancelEdit();
    loadDashboardSoon();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Delete entry';
  }
});

$('detailList').addEventListener('click', (e) => {
  const el = e.target.closest('[data-row]');
  if (!el || !TX || VIEW_ONLY) return;
  const row = parseInt(el.dataset.row, 10);
  const tx = TX.find((t) => t.row === row);
  if (tx) startEdit(tx);
});

// ================= Daily entry (sales + expenses per shop per date) =================
$('dDate').value = todayLocalISO();

function addExpenseLine() {
  const cats = expenseCategories();
  const line = document.createElement('div');
  line.className = 'exp-line';
  line.innerHTML = `
    <div class="exp-top">
      <select class="exp-cat" aria-label="Expense category">
        ${cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
      </select>
      <button type="button" class="exp-remove" aria-label="Remove expense">&times;</button>
    </div>
    <div class="exp-bottom">
      <span class="currency-wrap"><input type="number" inputmode="decimal" min="0" step="any" class="exp-amt" placeholder="0"></span>
      <div class="exp-pay">
        <label><input type="radio" class="exp-cash" checked> Cash</label>
        <label><input type="radio" class="exp-bank"> Bank</label>
      </div>
    </div>
    <input type="text" class="exp-note" maxlength="200" placeholder="Note (optional) — e.g. July rent">`;
  // give this line's two radios a shared, unique name so exactly one stays selected
  const name = 'pay_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  line.querySelector('.exp-cash').name = name;
  line.querySelector('.exp-bank').name = name;
  $('expLines').appendChild(line);
  updateDailySummary();
}

$('addExpBtn').addEventListener('click', addExpenseLine);

$('expLines').addEventListener('click', (e) => {
  const rm = e.target.closest('.exp-remove');
  if (rm) { rm.closest('.exp-line').remove(); updateDailySummary(); }
});
$('expLines').addEventListener('input', updateDailySummary);
$('dSaleCash').addEventListener('input', updateDailySummary);
$('dSaleBank').addEventListener('input', updateDailySummary);
$('dShop').addEventListener('change', () => { updateCollectionVisibility(); renderShopChips(); });

// Shop buttons drive the (hidden) shop list, so everything else reads $('dShop') as before.
// A green dot marks a shop that already has entries on the chosen day.
let SAVED_SHOPS = new Set();
function renderShopChips() {
  const shops = (LISTS && LISTS.shops) || [];
  const cur = $('dShop').value;
  $('dShopChips').innerHTML = shops.map((s) => `<button type="button" class="chip${s === cur ? ' on' : ''}" data-shop="${esc(s)}">${esc(Statement.label(s))}${SAVED_SHOPS.has(s) ? '<i class="dot" title="already has entries for this day"></i>' : ''}</button>`).join('');
  $('dSavedHint').hidden = !SAVED_SHOPS.size;
}
$('dShopChips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-shop]');
  if (!b || b.dataset.shop === $('dShop').value) return;
  $('dShop').value = b.dataset.shop;
  $('dShop').dispatchEvent(new Event('change'));
});
async function refreshSavedDots() {
  const date = $('dDate').value;
  try {
    const tx = await loadTx();
    if ($('dDate').value !== date) return;   // the day changed while loading
    SAVED_SHOPS = new Set(tx.filter((t) => t.date === date).map((t) => t.shop));
  } catch (e) { SAVED_SHOPS = new Set(); }
  renderShopChips();
}
function shiftDailyDate(n) {
  const d = $('dDate').value || todayLocalISO();
  if (n < 0 && isLocked(shiftISO(d, n))) return showToast(lockMsg(), 'error', 'dailyToast');
  $('dDate').value = shiftISO(d, n);
  $('dDate').dispatchEvent(new Event('change'));
}
$('dPrev').addEventListener('click', () => shiftDailyDate(-1));
$('dNext').addEventListener('click', () => shiftDailyDate(1));
$('dDate').addEventListener('change', refreshSavedDots);
$('dNeighbourPaid').addEventListener('input', updateDailySummary);

function readDaily() {
  const sale = {
    cash: parseFloat($('dSaleCash').value || '0') || 0,
    bank: parseFloat($('dSaleBank').value || '0') || 0,
  };
  const collection = parseFloat($('dCollection').value || '0') || 0;
  const neighbourPaid = parseFloat($('dNeighbourPaid').value || '0') || 0;
  const expenses = [...$('expLines').querySelectorAll('.exp-line')].map((line) => ({
    category: line.querySelector('.exp-cat').value,
    amount: parseFloat(line.querySelector('.exp-amt').value || '0') || 0,
    fromBank: line.querySelector('.exp-bank').checked,
    note: line.querySelector('.exp-note').value.trim(),
  })).filter((x) => x.amount > 0);
  return { sale, collection, neighbourPaid, expenses };
}

// Collection means "cash carried from this shop to Palladium", so it only
// applies to the other shops. Hide the card when Palladium itself is selected.
// A shop with a neighbour-card account (Nana) takes card payments on the neighbour's
// machine: that money is owed, not in the bank, until the neighbour pays it in cash.
function updateCollectionVisibility() {
  const shop = $('dShop').value;
  const isHub = shop === 'Palladium';
  $('collectionCard').hidden = isHub;
  if (isHub) $('dCollection').value = '';

  const acct = neighbourAccount(shop);
  $('dSaleBankLabel').innerHTML = acct ? "Card <em>(neighbour's machine — they owe it)</em>" : 'Bank In <em>(card / QR)</em>';
  $('neighbourCard').hidden = !acct;
  if (!acct) $('dNeighbourPaid').value = '';
  const owed = acct && CREDIT.find((c) => c.name === acct);
  $('neighbourOwes').textContent = owed ? `(they owe ${fmt(owed.balance)})` : '';
}

function updateDailySummary() {
  const { sale, expenses } = readDaily();
  const sales = sale.cash + sale.bank;
  const exp = expenses.reduce((s, x) => s + x.amount, 0);
  $('dSumSales').textContent = fmt(sales);
  $('dSumExp').textContent = fmt(exp);
  $('dSumNet').textContent = fmt(sales - exp);
}

$('dailySaveBtn').addEventListener('click', async () => {
  const shop = $('dShop').value;
  const date = $('dDate').value;
  if (!shop) return showToast('Pick a shop', 'error', 'dailyToast');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return showToast('Pick a date', 'error', 'dailyToast');
  if (isLocked(date)) return showToast(lockMsg(), 'error', 'dailyToast');

  const { sale, collection, neighbourPaid, expenses } = readDaily();
  const acct = neighbourAccount(shop);
  if (collection > 0 && shop === 'Palladium') {
    return showToast('Collection is cash taken from a shop TO Palladium — pick a different shop', 'error', 'dailyToast');
  }
  const rows = [];
  if (acct) {
    if (sale.cash > 0) rows.push({ category: 'Retail Sale', shop, date, cashIn: sale.cash, notes: '' });
    if (sale.bank > 0) rows.push({ category: 'Credit Sale', shop, customer: acct, date, creditAmount: sale.bank, notes: "Card sales on neighbour's machine" });
    if (neighbourPaid > 0) rows.push({ category: 'Customer Payment', shop, customer: acct, date, cashIn: neighbourPaid, notes: 'Cash from neighbour for card sales' });
  } else if (sale.cash > 0 || sale.bank > 0) {
    rows.push({ category: 'Retail Sale', shop, date, cashIn: sale.cash, bankIn: sale.bank, notes: '' });
  }
  if (collection > 0) {
    rows.push({ category: 'Collection (to Palladium)', shop, date, cashOut: collection, notes: '' });
  }
  expenses.forEach((x) => {
    rows.push({
      category: x.category,
      shop,
      date,
      cashOut: x.fromBank ? 0 : x.amount,
      bankOut: x.fromBank ? x.amount : 0,
      notes: x.note,
    });
  });
  if (!rows.length) return showToast('Enter a sale, collection or expense', 'error', 'dailyToast');
  if (!confirmBigExpenses(rows)) return;

  const btn = $('dailySaveBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const data = await saveJSON('/api/batch', 'POST', { rows });
    const n = data.count || rows.length;
    showToast(`Saved ✓ ${n} entr${n === 1 ? 'y' : 'ies'} — ${shop}${data.mock ? ' (sample mode)' : ''}`, 'success', 'dailyToast');
    // clear for the next shop/day, keep shop + date
    $('dSaleCash').value = ''; $('dSaleBank').value = '';
    $('dCollection').value = '';
    $('dNeighbourPaid').value = '';
    $('expLines').innerHTML = '';
    updateDailySummary();
    loadDashboardSoon();
  } catch (err) {
    showToast(err.message, 'error', 'dailyToast');
  } finally {
    btn.disabled = false; btn.textContent = 'Save day';
  }
});

// ================= Loyverse import (check first, then save) =================
$('lvFrom').value = todayLocalISO();
$('lvTo').value = todayLocalISO();

const LV_MAX_DAYS = 92;
const LV_SAVE_DAYS = 7;   // same as the server's SAVE_BACK_DAYS
const shiftISO = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// The server handles up to 31 days per call; asking a week at a time keeps each call
// well inside Vercel's time limit even on busy days.
function lvChunks(from, to) {
  const dates = [];
  for (let d = from; d <= to && dates.length <= LV_MAX_DAYS; d = shiftISO(d, 1)) dates.push(d);
  const chunks = [];
  for (let i = 0; i < dates.length; i += 7) {
    const week = dates.slice(i, i + 7);
    chunks.push({ date: week[week.length - 1], days: week.length });
  }
  return { chunks, count: dates.length };
}

async function runLoyverse(dryRun) {
  const from = $('lvFrom').value, to = $('lvTo').value;
  if (!from || !to) return showToast('Pick both dates', 'error', 'lvToast');
  if (from > to) return showToast('The first date must be before the second', 'error', 'lvToast');
  const { chunks, count } = lvChunks(from, to);
  if (count > LV_MAX_DAYS) return showToast('Pick at most 3 months at a time', 'error', 'lvToast');
  // Saving reaches back only a week (as the morning import does): older pay-out notes were
  // changed by hand and would be added again. Older days can still be checked.
  const saveFrom = shiftISO(todayLocalISO(), -LV_SAVE_DAYS);
  if (!dryRun && from < saveFrom) return showToast(`Saving from Loyverse works only for the last ${LV_SAVE_DAYS} days (from ${fmtDate(saveFrom)}). For older days, type any fix by hand.`, 'error', 'lvToast');

  const btn = dryRun ? $('lvCheckBtn') : $('lvSaveBtn');
  const label = btn.textContent;
  btn.disabled = true;
  const merged = { dryRun, mock: false, from, to, results: [], unmatchedStores: [], warnings: [], added: 0, updated: 0 };
  try {
    for (let i = 0; i < chunks.length; i++) {
      btn.textContent = `${dryRun ? 'Checking Loyverse' : 'Saving'}…${chunks.length > 1 ? ` ${i + 1}/${chunks.length}` : ''}`;
      const resp = await api('/api/loyverse-sync', { method: 'POST', body: JSON.stringify({ ...chunks[i], dryRun }) });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Server error');
      merged.mock = data.mock;
      merged.results.push(...data.results);
      merged.added += data.added;
      merged.updated += data.updated;
      data.warnings.forEach((w) => { if (!merged.warnings.includes(w)) merged.warnings.push(w); });
      data.unmatchedStores.forEach((u) => {
        const seen = merged.unmatchedStores.find((x) => x.store === u.store);
        if (seen) seen.receipts += u.receipts; else merged.unmatchedStores.push({ ...u });
      });
    }
    renderLoyverse(merged);
    if (!dryRun) {
      const n = merged.added + merged.updated;
      showToast(`Saved ✓ ${n} entr${n === 1 ? 'y' : 'ies'} from Loyverse${merged.mock ? ' (sample mode)' : ''}`, 'success', 'lvToast');
      loadDashboardSoon();
    }
  } catch (err) {
    // Every save is safe to repeat (rows are updated, never duplicated), so just retry.
    showToast(`${err.message}${dryRun ? '' : ' — part may be saved; tap Check again'}`, 'error', 'lvToast');
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

// One line per shop with its totals for the whole period (to compare with Loyverse's
// own report), what will happen to its days, and any day that needs attention.
function renderLoyverse(d) {
  const verb = d.dryRun ? { add: 'will add', update: 'will update' } : { add: 'added ✓', update: 'updated ✓' };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const entries = (n) => (n === 1 ? '1 entry' : `${n} entries`);
  const total = (x) => x.cash + x.bank + (x.credit || 0);
  const shops = new Map();
  const bucket = { 'Collection (to Palladium)': 'collections', Salary: 'salary', Adjustment: 'adjustments' };
  d.results.forEach((p) => {
    const s = shops.get(p.shop) || { cash: 0, bank: 0, credit: 0, receipts: 0, refunds: 0, n: {}, notes: [], out: {}, paidIn: 0 };
    shops.set(p.shop, s);
    const note = (text, warn) => { if (!s.notes.some((x) => x.text === text)) s.notes.push({ text, warn }); };
    if (p.kind === 'movement') {
      // drawer pay-outs / pay-ins: shown apart from the sales totals
      s.n[p.action] = (s.n[p.action] || 0) + 1;
      if (p.cashOut && p.action !== 'skip') { const b = bucket[p.category] || 'expenses'; s.out[b] = (s.out[b] || 0) + p.cashOut; }
      if (p.cashIn && p.action !== 'skip') s.paidIn += p.cashIn;
      if (p.category === 'Card Fee') {
        // the bank's estimated fee on the day's card sales (Bank Out)
        if (p.action !== 'skip') s.out['card fee (est.)'] = (s.out['card fee (est.)'] || 0) + p.bankOut;
        if (p.reason) note(`${fmtDate(p.date)} card fee: ${p.reason}`, p.action === 'skip' && !p.kept);
        return;
      }
      if (p.action === 'skip') note(p.row ? `${fmtDate(p.date)} pay-outs: ${p.reason}` : `${fmtDate(p.date)} ${p.time}: ${p.reason}`, !p.kept);
      else if (p.review) note(`${fmtDate(p.date)} ${p.note}: ${p.review}`, true);
      return;
    }
    s.cash += p.cash; s.bank += p.bank; s.credit += p.credit || 0;
    // receipts/refunds are per day; count them once (on the sales row) when a day also has a card row
    if (p.kind !== 'credit') { s.receipts += p.receipts; s.refunds += p.refunds; }
    s.n[p.action] = (s.n[p.action] || 0) + 1;
    const label = p.kind === 'credit' ? `${fmtDate(p.date)} neighbour card` : fmtDate(p.date);
    if (p.action === 'update') note(`${label}: sheet had ${fmt(total(p.was))}, Loyverse says ${fmt(total(p))}`);
    // a day typed by hand skips both of its rows: say it once
    if (p.reason) note(`${p.action === 'skip' && p.row ? fmtDate(p.date) : label}: ${p.reason}`, p.action === 'skip' && !p.kept);
  });

  const items = [...shops].map(([shop, s]) => {
    const status = [
      s.n.add && `${verb.add} ${entries(s.n.add)}`,
      s.n.update && `${verb.update} ${entries(s.n.update)}`,
      s.n.unchanged && `${entries(s.n.unchanged)} already in the sheet`,
      s.n.skip && `${entries(s.n.skip)} skipped`,
    ].filter(Boolean).join(' · ');
    const counts = plural(s.receipts, 'receipt') + (s.refunds ? `, ${plural(s.refunds, 'refund')}` : '');
    const outs = Object.entries(s.out).map(([k, v]) => `${k} ${fmt(v)}`);
    const moves = [outs.length && `pay-outs: ${outs.join(' · ')}`, s.paidIn && `pay-ins ${fmt(s.paidIn)}`].filter(Boolean).join(' · ');
    const notes = s.notes.map((x) => `<span class="sub ${x.warn ? 'overdue' : ''}">${esc(x.text)}</span>`).join('');
    return `<li><div class="row">
      <span class="name">${esc(shop)}<span class="sub">cash ${fmt(s.cash)} · ${s.credit ? `card owed by neighbour ${fmt(s.credit)}` : `bank ${fmt(s.bank)}`} · ${counts}</span>${moves ? `<span class="sub">${esc(moves)}</span>` : ''}<span class="sub">${esc(status)}</span>${notes}</span>
      <span class="amount">${fmt(total(s))}</span>
    </div></li>`;
  });
  d.unmatchedStores.forEach((u) => {
    items.push(`<li><div class="row"><span class="name">${esc(u.store)}<span class="sub overdue">Loyverse store not linked to a shop: ${esc(u.reason)} (${plural(u.receipts, 'receipt')} left out)</span></span></div></li>`);
  });
  if (!items.length) items.push('<li><div class="row"><span class="name">No Loyverse sales or pay-outs on these dates</span></div></li>');

  const period = d.from === d.to ? fmtDate(d.from) : `${fmtDate(d.from)} – ${fmtDate(d.to)}`;
  $('lvPeriod').textContent = `${period} · compare each shop with Loyverse → Reports → Sales by payment type for the same dates`;
  $('lvList').innerHTML = items.join('');
  $('lvNotes').textContent = d.warnings.join(' · ');
  $('lvNotes').hidden = !d.warnings.length;
  const tooOld = d.from < shiftISO(todayLocalISO(), -LV_SAVE_DAYS);
  if (tooOld) $('lvPeriod').textContent += ` · older than ${LV_SAVE_DAYS} days: check only, nothing can be saved from here`;
  $('lvSaveBtn').hidden = tooOld || !(d.dryRun && d.results.some((p) => p.action === 'add' || p.action === 'update'));
  $('lvResult').hidden = false;
}

$('lvCheckBtn').addEventListener('click', () => runLoyverse(true));
$('lvSaveBtn').addEventListener('click', () => runLoyverse(false));
$('lvFrom').addEventListener('change', () => { $('lvResult').hidden = true; });
$('lvTo').addEventListener('change', () => { $('lvResult').hidden = true; });

// ================= Staff commission =================
// Terminal 21: 3% of the month's Bicasso 1 + Bicasso 2 sales split between the staff, plus each
// shop's daily bonus. Nana: 1% of Nana's sales split between Nana's staff, no bonus.
// Days off beyond 2 take 1/30 of the total each (entered here by the owner).
const COMM_ALLOWED_OFF = 2;
const monthLabel = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const thisMonth = () => todayLocalISO().slice(0, 7);

async function fetchCommission(month) {
  const resp = await api(`/api/commission?month=${month}`);
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || 'Server error');
  return data;
}

// Days off: what the owner set (saved in the finance sheet, the same on every phone), otherwise
// the person's approved leave that month from the Leave screen.
function getOff(month, name) {
  const d = (COMM && COMM.month === month && COMM.daysOff) || { leave: {}, saved: {} };
  if (name in d.saved) return d.saved[name];
  return d.leave[name] || 0;
}
function offSource(name) {
  const d = (COMM && COMM.daysOff) || { leave: {}, saved: {} };
  if (name in d.saved) return 'set by you';
  return d.leave[name] ? 'from approved leave' : '';
}
const offSaving = {};
function setOff(month, name, n) {
  if (!COMM || COMM.month !== month) return;
  COMM.daysOff = COMM.daysOff || { leave: {}, saved: {} };
  COMM.daysOff.saved[name] = n;
  // Wait for the taps to settle, then save once
  clearTimeout(offSaving[name]);
  offSaving[name] = setTimeout(() => saveOff(month, name, n), 700);
}
async function saveOff(month, name, n) {
  try {
    const resp = await api('/api/commission', { method: 'POST', body: JSON.stringify({ month, name, days: n }) });
    if (!resp.ok) throw new Error((await resp.json()).error || 'Server error');
  } catch (err) {
    const note = $('commStaffNote');
    note.textContent = `Days off for ${name} were not saved (${err.message}). Change the number again to retry.`;
    note.hidden = false;
  }
}
// Days off typed before they were saved to the sheet lived only on that phone: move them over once.
function moveOldDaysOff(c) {
  const names = c.staff.concat(c.nana.staff);
  for (const name of names) {
    const key = `commOff:${c.month}:${name}`;
    let old = null;
    try { old = localStorage.getItem(key); } catch (e) { return; }
    if (old === null) continue;
    if (!(name in c.daysOff.saved)) {
      const n = Math.max(0, Math.round((parseFloat(old) || 0) * 2) / 2);
      c.daysOff.saved[name] = n;
      saveOff(c.month, name, n);
    }
    try { localStorage.removeItem(key); } catch (e) { /* fine */ }
  }
}

let COMM = null;
async function openCommission(month) {
  showPage('commission');
  $('commMonth').value = month;
  $('commPeriod').textContent = 'Loading…';
  $('commSummary').innerHTML = ''; $('commStaff').innerHTML = ''; $('commDays').innerHTML = '';
  $('commNanaSummary').innerHTML = ''; $('commNanaStaff').innerHTML = ''; $('commStaffNote').hidden = true;
  $('commTotal').textContent = '—'; $('commNanaTotal').textContent = '—';
  loadAdvances(month);
  try {
    COMM = await fetchCommission(month);
    COMM.daysOff = COMM.daysOff || { leave: {}, saved: {} };
    moveOldDaysOff(COMM);
    renderCommission();
  } catch (err) {
    $('commPeriod').textContent = 'Could not load: ' + err.message;
  }
}

function renderCommission() {
  const c = COMM;
  const each = c.commissionEach + c.bonusEach;
  const inProgress = c.month === thisMonth();
  $('commPeriod').textContent = `${monthLabel(c.month)}${inProgress ? ` · so far, to ${fmtDate(todayLocalISO())}` : ''}${c.mock ? ' · sample data' : ''}`;
  // The answer first (each person), the working beside it in one line
  const split = (people) => (people ? ` ÷ ${people}` : '');
  $('commSummary').innerHTML = `
    <div><span class="label">Each person</span><span class="comm-each">${fmt(each)}</span></div>
    <div class="comm-calc">${c.shops.map((s) => `${esc(s)} ${fmt(c.sales[s])}`).join(' · ')}<br>
      ${Math.round(c.rate * 100)}% of ${fmt(c.totalSales)}${split(c.staff.length)} = ${fmt(c.commissionEach)}<br>
      + daily bonus ${fmt(c.bonusEach)}</div>`;
  const n = c.nana;
  $('commNanaSummary').innerHTML = `
    <div><span class="label">Each person</span><span class="comm-each">${fmt(n.commissionEach)}</span></div>
    <div class="comm-calc">cash ${fmt(n.cash)} · card ${fmt(n.card)}<br>
      ${Math.round(n.rate * 100)}% of ${fmt(n.totalSales)}${split(n.staff.length)}</div>`;
  $('commStaffNote').textContent = c.staffNote || '';
  $('commStaffNote').hidden = !c.staffNote;
  renderCommissionStaff();

  const bonusDays = c.days.filter((d) => d.total > 0);
  $('commNoDays').hidden = c.days.length > 0;
  $('commDays').innerHTML = (bonusDays.length ? bonusDays : []).map((d) => `
    <li><div class="row"><span class="name">${fmtDate(d.date)}<span class="sub">${c.shops.map((s) => `${esc(s)} ${fmt(d.sales[s])} → ${d.bonus[s]}`).join(' · ')}</span></span>
      <span class="amount">${fmt(d.total)}</span></div></li>`).join('')
    + (c.days.length ? `<li><div class="row total-row"><span>${bonusDays.length} of ${c.days.length} days earned a bonus</span><strong>${fmt(c.bonusEach)}</strong></div></li>` : '');
}

// One staff list with days off (− / + or type it) and the amount to pay; group is 't21' or 'nana'
function commStaffRows(group, names, each) {
  if (!names.length) return { html: '<li><div class="row"><span class="name">No staff found<span class="sub">Add them in Staff &amp; Leave → Staff.</span></span></div></li>', total: 0 };
  let total = 0;
  const html = names.map((name, i) => {
    const off = getOff(COMM.month, name);
    const extra = Math.max(0, off - COMM_ALLOWED_OFF);
    const cut = Math.round((each / 30) * extra);
    total += each - cut;
    return `<li><div class="row comm-staff">
      <span class="name">${esc(name)}<span class="sub ${extra ? 'overdue' : ''}">${extra ? `${extra} extra day${extra === 1 ? '' : 's'} off: −${fmt(cut)}` : 'no deduction'}${offSource(name) ? ` · ${offSource(name)}` : ''}</span></span>
      <span class="stepper">
        <button type="button" data-step="-1" data-group="${group}" data-i="${i}" aria-label="One day off less">−</button>
        <input type="number" inputmode="decimal" min="0" max="31" step="0.5" class="comm-off" data-group="${group}" data-i="${i}" value="${off}" aria-label="Days off for ${esc(name)}">
        <button type="button" data-step="1" data-group="${group}" data-i="${i}" aria-label="One day off more">+</button>
      </span>
      <span class="amount">${fmt(each - cut)}</span>
    </div></li>`;
  }).join('');
  return { html, total };
}
function renderCommissionStaff() {
  const c = COMM;
  const t21 = commStaffRows('t21', c.staff, c.commissionEach + c.bonusEach);
  const nana = commStaffRows('nana', c.nana.staff, c.nana.commissionEach);
  $('commStaff').innerHTML = t21.html;
  $('commNanaStaff').innerHTML = nana.html;
  $('commTotal').textContent = fmt(t21.total);
  $('commNanaTotal').textContent = fmt(nana.total);
  renderPayday();
}

$('commMonth').addEventListener('change', () => { if ($('commMonth').value) openCommission($('commMonth').value); });
function shiftMonth(n) {
  const [y, m] = ($('commMonth').value || thisMonth()).split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  openCommission(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
}
$('commPrev').addEventListener('click', () => shiftMonth(-1));
$('commNext').addEventListener('click', () => shiftMonth(1));
function onDaysOff(e) {
  const el = e.target.closest('.comm-off');
  if (!el || !COMM) return;
  const names = el.dataset.group === 'nana' ? COMM.nana.staff : COMM.staff;
  setOff(COMM.month, names[+el.dataset.i], Math.min(31, Math.max(0, Math.round((parseFloat(el.value) || 0) * 2) / 2)));
  renderCommissionStaff();
}
function onDaysOffStep(e) {
  const b = e.target.closest('[data-step]');
  if (!b || !COMM) return;
  const names = b.dataset.group === 'nana' ? COMM.nana.staff : COMM.staff;
  const name = names[+b.dataset.i];
  setOff(COMM.month, name, Math.min(31, Math.max(0, getOff(COMM.month, name) + Number(b.dataset.step))));
  renderCommissionStaff();
}
['commStaff', 'commNanaStaff'].forEach((id) => {
  $(id).addEventListener('change', onDaysOff);
  $(id).addEventListener('click', onDaysOffStep);
});

// ================= Salary and advances =================
// Each staff member's monthly salary (shops and Palladium), the advances they took (Salary rows with "advance" and
// their name in the note) and what they owe. The Payday card above compares pay with what they took.
// The server does the counting (api/_advances.js); salaries are saved in the finance sheet so
// every phone shows the same.
let ADV = null;
async function loadAdvances(month) {
  $('advStaff').innerHTML = '<li><div class="row"><span class="name">Loading…</span></div></li>';
  $('advList').innerHTML = ''; $('advNote').hidden = true;
  try {
    const resp = await api(`/api/advances?month=${month}`);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    if ($('commMonth').value !== month) return;   // the month changed while loading
    ADV = data;
    renderAdvances();
  } catch (err) {
    $('advStaff').innerHTML = `<li><div class="row"><span class="name">Could not load: ${esc(err.message)}</span></div></li>`;
  }
}

function advTotal() {
  const missing = ADV.staff.filter((p) => !p.salary).length;
  $('advMissing').textContent = missing ? `${missing} ${missing === 1 ? 'person has' : 'people have'} no salary typed yet.` : '';
  renderPayday();
}
function renderAdvances() {
  const a = ADV;
  $('advNote').textContent = a.staffNote || '';
  $('advNote').hidden = !a.staffNote;
  if (!a.staff.length) {
    $('advStaff').innerHTML = '<li><div class="row"><span class="name">No staff found<span class="sub">Add them in Staff &amp; Leave → Staff.</span></span></div></li>';
  } else {
    $('advStaff').innerHTML = a.staff.map((p, i) => {
      return `<li><div class="row adv-row">
        <span class="name">${esc(p.name)}<span class="sub ${p.owesAfter ? 'overdue' : ''}">${p.owesAfter ? `owes ${fmt(p.owesAfter)} in advances` : 'no advance owed'}</span></span>
        <input type="number" inputmode="numeric" min="0" step="1" class="adv-salary" data-i="${i}" value="${p.salary || ''}" placeholder="0" aria-label="Monthly salary for ${esc(p.name)}">
      </div></li>`;
    }).join('');
  }
  advTotal();

  // Every advance behind what someone owes (earlier months too), what earlier paydays took
  // off, and this month's advances with no name found
  const line = (it) => (it.earlier
    ? `${it.date ? fmtDate(it.date) + ' · ' : ''}from before tracking · “${esc(it.notes)}”`
    : it.carried ? `took more salary than they should get in ${monthLabel(it.fromMonth)} (carried over)`
    : `${fmtDate(it.date)} · ${esc(it.shop)} · “${esc(String(it.notes).replace(/ · \d\d:\d\d$/, ''))}” · row ${it.row}`);
  const owing = a.staff.filter((p) => p.owes || p.overpaid || p.items.some((it) => it.thisMonth));
  const html = owing.map((p) => p.items.map((it) => `
    <li><div class="row"><span class="name">${esc(p.name)}<span class="sub">${line(it)}${it.thisMonth || it.earlier ? '' : ' · earlier month'}</span></span>
      <span class="amount">${fmt(it.amount)}</span></div></li>`).join('')
    + (p.earlierCuts ? `<li><div class="row"><span class="name">${esc(p.name)}<span class="sub">paid back on earlier paydays (took less salary)</span></span>
      <span class="amount">−${fmt(p.earlierCuts)}</span></div></li>` : '')
    + (p.cut ? `<li><div class="row"><span class="name">${esc(p.name)}<span class="sub">paid back this payday (took less salary)</span></span>
      <span class="amount">−${fmt(p.cut)}</span></div></li>` : '')
    + (p.overpaid ? `<li><div class="row"><span class="name">${esc(p.name)}<span class="sub">took more salary than they should get this month (owed from next month)</span></span>
      <span class="amount">+${fmt(p.overpaid)}</span></div></li>` : '')
    + `<li><div class="row adv-owes-row"><span class="name">${esc(p.name)} owes</span><strong>${fmt(p.owesAfter)}</strong></div></li>`).join('')
    + a.unmatched.map((it) => `
    <li><div class="row adv-who"><span class="name"><span class="overdue">Whose advance?</span>
      <span class="sub overdue">${line(it)}</span>
      <select class="adv-owner" data-key="${esc(it.key)}" aria-label="Whose advance is this?">
        <option value="">Pick the person…</option>${a.staff.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
      </select></span>
      <span class="amount">${fmt(it.amount)}</span></div></li>`).join('');
  $('advList').innerHTML = html || '<li><div class="row"><span class="name sub">Nobody owes an advance.</span></div></li>';

  const sel = $('advName');
  const was = sel.value;
  sel.innerHTML = a.staff.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
  if (was) sel.value = was;
  if (!$('advDate').value) $('advDate').value = todayLocalISO();
}

// Saves a monthly salary a moment after the last key press
const advSaving = {};
function saveAdvField(kind, p) {
  const key = kind + '|' + p.name;
  clearTimeout(advSaving[key]);
  advSaving[key] = setTimeout(async () => {
    try {
      const resp = await api('/api/advances', { method: 'POST', body: JSON.stringify({ kind, name: p.name, amount: p.salary }) });
      if (!resp.ok) throw new Error((await resp.json()).error || 'Server error');
    } catch (err) {
      $('advNote').textContent = `Salary for ${p.name} was not saved (${err.message}). Type it again to retry.`;
      $('advNote').hidden = false;
    }
  }, 700);
}
function onSalaryInput(e) {
  const el = e.target.closest('.adv-salary');
  if (!el || !ADV) return;
  const p = ADV.staff[+el.dataset.i];
  p.salary = Math.max(0, Math.round(parseFloat(el.value) || 0));
  saveAdvField('salary', p);
  advTotal();
}
$('advStaff').addEventListener('input', onSalaryInput);

// A note that doesn't say clearly whose advance or salary it is: the owner picks the person once
async function pickOwner(e) {
  const el = e.target.closest('.adv-owner');
  if (!el || !el.value || !ADV) return;
  el.disabled = true;
  try {
    await saveJSON('/api/advances', 'POST', { kind: 'owner', key: el.dataset.key, name: el.value });
    loadAdvances(ADV.month);
  } catch (err) {
    el.disabled = false;
    $('advNote').textContent = `Not saved: ${err.message}`;
    $('advNote').hidden = false;
  }
}
$('advList').addEventListener('change', pickOwner);

// The owner paid an advance by hand (from Palladium's cash or the bank): a Salary row whose
// note is "<name> Advance", so it's counted like the ones staff type in Loyverse.
$('advForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ADV) return;
  const name = $('advName').value, amount = Math.round(parseFloat($('advAmount').value) || 0), date = $('advDate').value;
  if (!name || amount <= 0 || !date) return showToast('Pick a person, an amount and a date', 'error', 'advToast');
  const bank = $('advFrom').value === 'bank', earlier = $('advFrom').value === 'earlier';
  if (!earlier && isLocked(date)) return showToast(lockMsg(), 'error', 'advToast');
  const btn = $('advSave');
  btn.disabled = true;
  try {
    // An advance from before tracking started: the cash already went out (it's in Master Entry
    // or was never recorded), so only what they owe is saved, in tab "Advance Opening"
    if (earlier) await saveJSON('/api/advances', 'POST', { kind: 'opening', name, amount, date, note: 'earlier advance' });
    else await saveJSON('/api/transaction', 'POST', { category: 'Salary', shop: 'Palladium', date, notes: `${name} Advance`,
      cashOut: bank ? 0 : amount, bankOut: bank ? amount : 0 });
    showToast(`Saved: ${name} advance ${fmt(amount)}`, 'success', 'advToast');
    $('advAmount').value = '';
    loadDashboardSoon();
    loadAdvances(ADV.month);
  } catch (err) {
    showToast(err.message, 'error', 'advToast');
  } finally {
    btn.disabled = false;
  }
});

// ================= Payday: what each person should get and what they took =================
// View only: staff pay themselves from the shop drawer ("<Name> Salary" pay-outs in Loyverse,
// salary and commission together). For each person: salary + commission = should get, what
// they took, and their advances. Once the month is over, taking less than they should get while
// owing an advance counts as advance paid back (the server works out earlier months the same way).
// Commission per person for the month, as the Terminal 21 and Nana cards show it
function commissionByName() {
  const out = {};
  if (!COMM || !ADV || COMM.month !== ADV.month) return null;
  const add = (names, each) => names.forEach((name) => {
    const extra = Math.max(0, getOff(COMM.month, name) - COMM_ALLOWED_OFF);
    out[name] = (out[name] || 0) + each - Math.round((each / 30) * extra);
  });
  add(COMM.staff, COMM.commissionEach + COMM.bonusEach);
  add(COMM.nana.staff, COMM.nana.commissionEach);
  return out;
}
// Advance paid back this payday: what they took less than they should get, up to what they owe
const cutsApply = () => ADV && ADV.monthOver && ADV.cutsFrom && ADV.month >= ADV.cutsFrom;
function payCut(p) {
  if (!cutsApply() || !p.took) return 0;
  return Math.max(0, Math.min(p.shouldGet - p.took, p.owes));
}
// Today's figures for everyone with a salary, commission, salary taken or an advance owed
function paydayNow() {
  const comm = commissionByName();
  if (!comm) return null;
  const people = new Map();
  for (const p of ADV.staff) people.set(p.name, { ...p, commission: 0 });
  for (const [name, c] of Object.entries(comm)) {
    const p = people.get(name) || { name, salary: 0, owes: 0, took: 0, taken: 0, salaryItems: [] };
    p.commission = Math.round(c);
    people.set(name, p);
  }
  return [...people.values()].map((p) => {
    // A closed month keeps "should get" as it was when it was closed
    const closed = ADV.closed && p.closedShouldGet != null;
    const q = { ...p, shouldGet: closed ? p.closedShouldGet : (p.salary || 0) + p.commission };
    q.cut = ADV.closed ? (p.cut || 0) : payCut(q);
    q.overpaid = ADV.closed ? (p.overpaid || 0) : 0;
    return q;
  }).filter((p) => p.salary || p.owes || p.commission || p.took);
}
const shortDay = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`; };
// One person: should get (and how), what they took, advances, and how the two compare
function payRow(p) {
  const running = !ADV.monthOver;
  const parts = [p.salary ? `salary ${fmt(p.salary)}` : '', p.commission ? `commission & bonus ${fmt(p.commission)}` : ''].filter(Boolean).join(' + ')
    + ' = should get' + (p.salary ? '' : ' (no salary typed below)');
  const took = p.took
    ? `took ${fmt(p.took)} as salary · ${p.salaryItems.map((it) => `${shortDay(it.date)} ${esc(it.shop)}${p.salaryItems.length > 1 ? ' ' + fmt(it.amount) : ''}`).join(', ')}`
    : (running ? 'no salary taken yet' : 'no salary pay-out found');
  const adv = p.owes || p.taken
    ? `advances: ${p.taken ? `took ${fmt(p.taken)} this month · ` : ''}owes ${fmt(p.owes)}${p.carriedIn ? ` (${fmt(p.carriedIn)} of it carried from ${monthLabel(prevMonth(ADV.month))}: took too much salary)` : ''}` : '';
  const diff = p.shouldGet - p.took;
  let check = '', cls = '';
  if (!p.took) { check = running ? '' : 'Ask them: no "Salary" pay-out in Loyverse for this month.'; cls = 'pay-flag'; }
  else if (diff === 0) { check = 'Took the right amount ✓'; cls = 'pay-flag'; }
  else if (diff < 0) {
    check = ADV.closed
      ? `Took ${fmt(-diff)} more than they should get: carried to ${monthLabel(nextMonthOf(ADV.month))} as owed. Owes ${fmt(p.owes - p.cut + p.overpaid)} now.`
      : `Took ${fmt(-diff)} more than they should get.${canClose() ? ' When you close the month, this is carried to next month as owed.' : ''}`;
    cls = 'pay-flag';
  }
  else if (p.cut) {
    check = `Took ${fmt(diff)} less: ${fmt(p.cut)} counts as advance paid back, owes ${fmt(p.owes - p.cut)} now.${diff > p.cut ? ` ${fmt(diff - p.cut)} more is still theirs to take.` : ''}`;
    cls = 'pay-flag';
  } else if (running) { check = `${fmt(diff)} not taken yet${p.owes && ADV.cutsFrom && ADV.month >= ADV.cutsFrom ? ' (if left, it counts as advance paid back)' : ''}.`; }
  else { check = `Took ${fmt(diff)} less than they should get.`; cls = 'pay-flag'; }
  return `<li><div class="pay-row">
    <div class="pay-top"><span class="name pay-text">${esc(p.name)}</span><span class="amount pay-amt">${fmt(p.shouldGet)}</span></div>
    <span class="sub">${parts}</span>
    <span class="sub">${took}</span>
    ${adv ? `<span class="sub ${p.owes ? 'pay-flag' : ''}">${adv}</span>` : ''}
    ${check ? `<span class="sub ${cls}">${check}</span>` : ''}
  </div></li>`;
}
function renderPayday() {
  const now = paydayNow();
  if (!now) { $('payList').innerHTML = ''; $('payTotal').textContent = '—'; $('payTook').textContent = '—'; $('payStatus').textContent = 'Loading…'; return; }
  $('payList').innerHTML = now.length ? now.map(payRow).join('') : '<li><div class="row"><span class="name sub">Type salaries below to see the pay.</span></div></li>';
  // Salary pay-outs whose note names nobody clearly: the owner picks the person once
  const un = ADV.unmatchedSalary || [];
  $('payWho').innerHTML = un.map((it) => `
    <li><div class="row adv-who"><span class="name"><span class="pay-flag">Whose salary?</span>
      <span class="sub">${fmtDate(it.date)} · ${esc(it.shop)} · “${esc(String(it.notes).replace(/ · \d\d:\d\d$/, ''))}”</span>
      <select class="adv-owner" data-key="${esc(it.key)}" aria-label="Whose salary is this?">
        <option value="">Pick the person…</option>${ADV.staff.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
        <option value="-">Not staff (leave it out)</option>
      </select></span>
      <span class="amount">${fmt(it.amount)}</span></div></li>`).join('');
  $('payTotal').textContent = fmt(now.reduce((n, p) => n + p.shouldGet, 0));
  $('payTook').textContent = fmt(now.reduce((n, p) => n + p.took, 0));
  const tookAll = now.filter((p) => p.took).length;
  renderPayClose(now);
  $('payStatus').textContent = ADV.closed
    ? `${monthLabel(ADV.month)} pay was closed on ${fmtDate(ADV.closed.closedOn)}. Salary taken after that counts for ${monthLabel(nextMonthOf(ADV.month))}.`
    : ADV.monthOver
    ? `${monthLabel(ADV.month)} is over. ${tookAll} of ${now.length} took their salary.`
    : `${ADV.month === thisMonth() ? 'This month is still running: commission can still go up. ' : ''}Salary pay-outs on the 1st to the 5th of next month count for this month.`;
}
$('payWho').addEventListener('change', pickOwner);

// ---- Close the month's pay ----
// Once everyone has taken their pay, the owner closes the month: "should get" is kept as it is
// now, salary taken after today counts for the next month, and anyone who took too much owes
// the extra from next month on. Months close oldest first; the last closed one can be opened again.
const prevMonth = (m) => { const [y, n] = m.split('-').map(Number); const d = new Date(y, n - 2, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const nextMonthOf = (m) => { const [y, n] = m.split('-').map(Number); const d = new Date(y, n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const canClose = () => !!(ADV && !ADV.closed && ADV.closable && ADV.closable === ADV.month);
function renderPayClose(now) {
  const box = $('payClose');
  if (ADV.closed) {
    box.innerHTML = ADV.lastClosed === ADV.month
      ? `<button type="button" id="payReopen" class="ghost-btn">Open ${esc(monthLabel(ADV.month))} pay again</button>` : '';
  } else if (canClose()) {
    const over = now.filter((p) => p.took > p.shouldGet).length;
    box.innerHTML = `<p class="rule-hint">${over ? `${over} ${over === 1 ? 'person' : 'people'} took more than they should get: closing carries it to next month as owed.` : 'Close when everyone has taken their pay.'}</p>
      <button type="button" id="payCloseBtn" class="ghost-btn">Close ${esc(monthLabel(ADV.month))} pay</button>`;
  } else if (ADV.closable && ADV.closable < ADV.month && ADV.month >= ADV.cutsFrom) {
    box.innerHTML = `<p class="rule-hint">Close ${esc(monthLabel(ADV.closable))} first.</p>`;
  } else box.innerHTML = '';
}
$('payClose').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn || !ADV) return;
  const month = ADV.month, label = monthLabel(month);
  if (btn.id === 'payCloseBtn') {
    const now = paydayNow();
    if (!now) return;
    const over = now.filter((p) => p.took > p.shouldGet).map((p) => `${p.name}: took ${fmt(p.took - p.shouldGet)} too much, owes it from next month`);
    if (!confirm(`Close ${label} pay?\n\nSalary taken after today will count for ${monthLabel(nextMonthOf(month))}.${over.length ? '\n\n' + over.join('\n') : ''}\n\nOK = close, Cancel = not yet.`)) return;
    btn.disabled = true;
    try {
      await saveJSON('/api/advances', 'POST', { kind: 'close', month, people: now.map((p) => ({ name: p.name, shouldGet: p.shouldGet, took: p.took })) });
      loadAdvances(month);
    } catch (err) { btn.disabled = false; $('payStatus').textContent = `Not closed: ${err.message}`; }
  } else if (btn.id === 'payReopen') {
    if (!confirm(`Open ${label} pay again?\n\nSalary taken after the closing day goes back to ${label} if it is the 1st to the 5th, and nothing is carried over until you close it again.`)) return;
    btn.disabled = true;
    try {
      await saveJSON('/api/advances', 'POST', { kind: 'reopen', month });
      loadAdvances(month);
    } catch (err) { btn.disabled = false; $('payStatus').textContent = `Not opened: ${err.message}`; }
  }
});

// ================= daily statement =================
// Opening balance, each shop's drawer cash and bank, sales, every expense and pay-out, and
// the closing balance, for the dates picked (one day by default). The numbers come from
// finance/statement.js; this part only draws them, prints them and shares them as a PDF.
let ST = null;   // the last statement drawn

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function longDate(iso, withDay) {
  const [y, m, d] = iso.split('-').map(Number);
  const day = WEEKDAYS[new Date(y, m - 1, d).getDay()];
  return `${withDay ? day + ' ' : ''}${d} ${MONTH_NAMES[m - 1]} ${y}`;
}
const shortDate = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTH_NAMES[m - 1]}`; };
// Table figures: no ฿ (the heading says so), a dash for nothing, a minus sign for less than zero
const n0 = (v) => { const r = Math.round(v); return r === 0 ? '–' : (r < 0 ? '−' : '') + Math.abs(r).toLocaleString('en-US'); };
const baht = (v) => { const r = Math.round(v); return (r < 0 ? '−฿' : '฿') + Math.abs(r).toLocaleString('en-US'); };
const daysBetween = (a, b) => Math.round((Date.UTC(...b.split('-').map((x, i) => (i === 1 ? x - 1 : +x))) - Date.UTC(...a.split('-').map((x, i) => (i === 1 ? x - 1 : +x)))) / 86400000) + 1;

function setStRange(kind) {
  const now = new Date();
  let from = now, to = now;
  if (kind === 'yesterday') { from = to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1); }
  if (kind === 'week') { from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6); }
  if (kind === 'month') { from = new Date(now.getFullYear(), now.getMonth(), 1); }
  $('stFrom').value = isoOf(from); $('stTo').value = isoOf(to);
  renderStatement();
}

async function openStatement() {
  if (!$('stFrom').value) { $('stFrom').value = $('stTo').value = todayLocalISO(); }
  TX = null;   // always fresh numbers on opening the tab
  renderStatement();
}

async function renderStatement() {
  // Days before 27 Nov are hidden: an earlier start moves up to 27 Nov
  if ($('stFrom').value && $('stFrom').value < SHOW_FROM) $('stFrom').value = SHOW_FROM;
  if ($('stTo').value && $('stTo').value < SHOW_FROM) $('stTo').value = SHOW_FROM;
  const from = $('stFrom').value, to = $('stTo').value;
  document.querySelectorAll('.stmt-quick .chip').forEach((c) => c.classList.remove('on'));
  const state = $('stState');
  if (!from || !to) return;
  if (from > to) { state.hidden = false; state.classList.add('error'); state.textContent = 'The first date must be before the second.'; $('stDoc').innerHTML = ''; return; }
  // A statement already on screen just fades while the new one loads (no "Loading…" block above it)
  const redraw = !!$('stDoc').innerHTML;
  state.classList.remove('error');
  if (redraw) { state.hidden = true; $('stDoc').classList.add('stale'); }
  else { state.hidden = false; state.textContent = 'Loading…'; }
  try {
    const tx = await loadTx();
    if (!LISTS) {
      const resp = await api('/api/dashboard');
      if (!resp.ok) throw new Error((await resp.json()).error || 'Server error');
      LISTS = (await resp.json()).lists;
    }
    ST = Statement.build(tx, LISTS, from, to);
    ST.madeAt = new Date();
    $('stDoc').innerHTML = statementHtml(ST);
    state.hidden = true;
  } catch (err) {
    state.hidden = false; state.classList.add('error'); state.textContent = 'Could not load: ' + err.message;
  } finally {
    $('stDoc').classList.remove('stale');
  }
}

// The page itself is drawn by finance/statement.js (shared with the 7 AM email)
const statementHtml = (s) => Statement.html(s);

$('reportSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-report]');
  if (!b) return;
  $('reportSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  $('stPanel').hidden = b.dataset.report !== 'statement';
  $('bankCard').hidden = b.dataset.report !== 'bank';
  $('clockPanel').hidden = b.dataset.report !== 'clock';
  $('cashPanel').hidden = b.dataset.report !== 'cash';
  if (b.dataset.report === 'bank') loadBankCard();
  if (b.dataset.report === 'clock') openClock();
  if (b.dataset.report === 'cash') { if (!$('cashFrom').value) setCashRange('week'); else loadCash(); }
});

// ================= cash check (live from Loyverse) =================
// Every POS shift (api/_cashshifts.js): counted cash at closing vs expected cash, and starting
// cash vs the cash counted when that POS last closed. Anything that doesn't match is marked.
let CASH = null;
function setCashRange(kind) {
  const now = new Date();
  let from = now, to = now;
  if (kind === 'yesterday') from = to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (kind === 'week') from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  if (kind === 'month') from = new Date(now.getFullYear(), now.getMonth(), 1);
  $('cashFrom').value = isoOf(from); $('cashTo').value = isoOf(to);
  $('cashQuick').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.range === kind));
  loadCash();
}
$('cashQuick').addEventListener('click', (e) => { const c = e.target.closest('[data-range]'); if (c) setCashRange(c.dataset.range); });
['cashFrom', 'cashTo'].forEach((id) => $(id).addEventListener('change', () => {
  $('cashQuick').querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
  loadCash();
}));
$('cashRefresh').addEventListener('click', loadCash);
$('cashOnlyOff').addEventListener('change', () => { if (CASH) $('cashDoc').innerHTML = cashHtml(CASH, $('cashOnlyOff').checked); });

async function loadCash() {
  const from = $('cashFrom').value, to = $('cashTo').value;
  const state = $('cashState'), doc = $('cashDoc');
  if (!from || !to) return;
  state.classList.remove('error');
  if (doc.innerHTML) { state.hidden = true; doc.classList.add('stale'); }
  else { state.hidden = false; state.textContent = 'Loading…'; }
  try {
    const resp = await api(`/api/timecards?cash=1&from=${from}&to=${to}`);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    CASH = data;
    doc.innerHTML = cashHtml(data, $('cashOnlyOff').checked);
    state.hidden = true;
  } catch (err) {
    state.hidden = false; state.classList.add('error'); state.textContent = 'Could not load: ' + err.message;
  } finally {
    doc.classList.remove('stale');
  }
}

// ฿ with a + for more, − for less
const bahtDiff = (v) => (v > 0 ? '+' : '') + baht(v);
function cashShiftHtml(s) {
  const line = (label, v, sign) => `<tr><td>${label}</td><td class="num">${v ? sign + Math.round(v).toLocaleString('en-US') : '–'}</td></tr>`;
  const flag = (v, overWord, shortWord) => (v === 0 ? ' <span class="cash-ok">matches</span>'
    : ` <span class="st-flag">${v > 0 ? overWord : shortWord} ${baht(Math.abs(v))}</span>`);
  const moves = s.moves.length ? `<tr><td colspan="2" class="note">${s.moves.map((m) =>
    `${esc(m.type)} ${baht(m.amount)}${m.note ? ' · ' + esc(m.note) : ''}${m.by ? ' · ' + esc(m.by) : ''}${m.time ? ' · ' + esc(m.time) : ''}`).join('<br>')}</td></tr>` : '';
  const closed = s.open ? '<span class="st-flag open">still open</span>'
    : `${esc(s.closed)}${s.closedDay && s.closedDay !== s.day ? ' <span class="note">(next day)</span>' : ''} ${esc(s.closedBy)}`;
  const opening = s.lastClose === null ? '<span class="note">no earlier shift found</span>'
    : `last closing count ${baht(s.lastClose)}${flag(s.startDiff, 'more', 'less')}`;
  const closing = s.open ? '<span class="note">not counted yet</span>' : `${baht(s.counted)}${flag(s.diff, 'over', 'short')}`;
  return `
    <table class="st-list cash-shift">
      <thead><tr><th colspan="2"><b>${esc(s.shop)}</b> <span class="note">${esc(s.pos)}</span><br>
        <span class="note">Opened ${esc(s.opened)} ${esc(s.openedBy)} · Closed</span> ${closed}</th></tr></thead>
      <tbody>
        <tr><td><b>Starting cash</b> <span class="note">${opening}</span></td><td class="num"><b>${Math.round(s.starting).toLocaleString('en-US')}</b></td></tr>
        ${line('Cash sales', s.cashSales, '+')}${line('Cash refunds', s.refunds, '−')}
        ${line('Paid in', s.paidIn, '+')}${line('Paid out', s.paidOut, '−')}${moves}
        <tr><td><b>Expected cash</b></td><td class="num"><b>${Math.round(s.expected).toLocaleString('en-US')}</b></td></tr>
        <tr><td><b>Counted at closing</b></td><td class="num">${closing}</td></tr>
      </tbody>
    </table>`;
}
// Finance drawer at the end of each day vs the last Loyverse closing count (should match)
function drawersHtml(list, onlyOff) {
  if (!list) return '<p class="note">Could not read the Finance drawers this time.</p>';
  const rows = onlyOff ? list.filter((d) => d.gap !== 0) : list;
  const off = list.filter((d) => d.gap !== 0).length;
  const gap = (d) => (d.gap === 0 ? '<span class="cash-ok">matches</span>'
    : `<span class="st-flag">Finance ${baht(Math.abs(d.gap))} ${d.gap > 0 ? 'higher' : 'lower'}</span>`);
  return `
    <h3>Finance drawer vs Loyverse count <span>end of each day, after the 06:00 import</span></h3>
    ${rows.length ? `<table class="st-list">
      <thead><tr><th>Day</th><th>Shop</th><th class="num">Finance</th><th class="num">Counted</th><th></th></tr></thead>
      <tbody>${rows.map((d) => `<tr><td class="nowrap">${shortDate(d.day)}</td><td class="nowrap">${esc(d.shop)}</td>
        <td class="num">${Math.round(d.finance).toLocaleString('en-US')}</td><td class="num">${Math.round(d.counted).toLocaleString('en-US')}</td><td>${gap(d)}</td></tr>`).join('')}</tbody>
    </table>` : `<p class="st-none">${off || !list.length ? 'No finished days in these dates yet.' : 'Every day matches.'}</p>`}`;
}
function cashHtml(r, onlyOff) {
  const m = r.summary;
  const off = (s) => (s.diff !== null && s.diff !== 0) || (s.startDiff !== null && s.startDiff !== 0);
  const list = onlyOff ? r.shifts.filter(off) : r.shifts;
  const days = [...new Set(list.map((s) => s.day))];
  const body = days.length ? days.map((d) => `<h3>${longDate(d, true)}</h3>${list.filter((s) => s.day === d).map(cashShiftHtml).join('')}`).join('')
    : `<p class="st-none">${onlyOff && r.shifts.length ? 'Every shift matches.' : 'No POS shifts on these days.'}</p>`;
  const period = r.from === r.to ? longDate(r.from, true) : `${longDate(r.from)} – ${longDate(r.to)}`;
  return `
    <header class="st-head">
      <div><div class="st-brand">Burmelin</div><h2>Cash check</h2><div class="st-period">${period} · updated ${esc(r.at || '')}</div></div>
    </header>
    <table class="st-list cash-sum"><tbody>
      <tr><td>POS shifts</td><td class="num">${m.shifts}${m.open ? ` <span class="note">(${m.open} still open)</span>` : ''}</td></tr>
      <tr><td>Closing count didn't match</td><td class="num">${m.closeOff ? `<span class="st-flag">${m.closeOff}</span>` : '<span class="cash-ok">none</span>'}</td></tr>
      ${m.over ? `<tr><td>Cash over (more than expected)</td><td class="num">${bahtDiff(m.over)}</td></tr>` : ''}
      ${m.short ? `<tr><td>Cash short (less than expected)</td><td class="num">${baht(m.short)}</td></tr>` : ''}
      ${r.drawers ? `<tr><td>Finance drawer didn't match the count</td><td class="num">${r.drawers.some((d) => d.gap !== 0) ? `<span class="st-flag">${r.drawers.filter((d) => d.gap !== 0).length} day${r.drawers.filter((d) => d.gap !== 0).length === 1 ? '' : 's'}</span>` : '<span class="cash-ok">none</span>'}</td></tr>` : ''}
      <tr><td>Starting cash didn't match last closing</td><td class="num">${m.startOff ? `<span class="st-flag">${m.startOff}</span>` : '<span class="cash-ok">none</span>'}</td></tr>
    </tbody></table>
    ${drawersHtml(r.drawers, onlyOff)}
    ${body}
    <p class="st-foot">Expected cash = starting cash + cash sales − cash refunds + paid in − paid out (Loyverse). Starting cash should equal what was counted when that POS last closed: a gap means cash was taken out or added without a Paid out / Paid in, or a count was typed wrong. Card and QR sales are not in the drawer, so they are not here. The daily import books every closing or starting-cash difference as an Adjustment, so the Finance drawer follows what staff counted.</p>`;
}

// ================= clock in / out =================
// Staff clock in and out on the Loyverse Time clock. Loyverse's API doesn't share those
// timecards, so the owner exports them from Back Office (Employees → Timecards → Export) and
// uploads the file here; finance/timecards.js reads it and builds the report, and
// api/timecards.js keeps them in the Finance sheet (tab "Timecards"). The report also shows
// the month's leave from the staff app. Printed / shared as an A4 PDF like the statement.
let CLOCK = null;   // the last report drawn
function setClockRange(kind) {
  const now = new Date();
  let from = now, to = now;
  if (kind === 'week') { from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7); to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1); }
  if (kind === 'month') { from = new Date(now.getFullYear(), now.getMonth(), 1); }
  if (kind === 'lastmonth') { from = new Date(now.getFullYear(), now.getMonth() - 1, 1); to = new Date(now.getFullYear(), now.getMonth(), 0); }
  $('clockFrom').value = isoOf(from); $('clockTo').value = isoOf(to);
  document.querySelectorAll('#clockQuick .chip').forEach((c) => c.classList.toggle('on', c.dataset.range === kind));
  loadClock();
}
function openClock() {
  if (!$('clockFrom').value) setClockRange('week');
  else loadClock();
}
const clockHours = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
// 0.5 -> "half day", 1 -> "1 day", 2.5 -> "2½ days"
const halfDays = (n) => (!n ? '–' : n === 0.5 ? 'half day' : `${Math.floor(n)}${n % 1 ? '½' : ''} day${n > 1 ? 's' : ''}`);
// one leave date: "4 Nov", "9 Nov (half)", for requests also "(sick)"
const leaveDate = (d, showSick) => `${shortDate(d.date)}${d.half ? ' (half)' : ''}${showSick && d.sick ? ' (sick)' : ''}`;

async function loadClock() {
  const from = $('clockFrom').value, to = $('clockTo').value;
  const state = $('clockState'), doc = $('clockDoc');
  if (!from || !to) return;
  if (from > to) { state.hidden = false; state.classList.add('error'); state.textContent = 'The first date must be before the second.'; doc.innerHTML = ''; CLOCK = null; return; }
  const redraw = !!doc.innerHTML;
  state.classList.remove('error');
  if (redraw) { state.hidden = true; doc.classList.add('stale'); }
  else { state.hidden = false; state.textContent = 'Loading…'; }
  try {
    // from the 1st of the month, so the Burmelin late days count the whole month
    const resp = await api(`/api/timecards?from=${from.slice(0, 7)}-01&to=${to}`);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    const status = $('clockStatus');
    if (!status.classList.contains('good') && !status.classList.contains('bad')) {
      status.textContent = data.lastDay
        ? `Timecards saved up to ${longDate(data.lastDay, true)}${data.uploaded ? ` · last upload ${longDate(data.uploaded)}` : ''}.`
        : 'No timecards uploaded yet.';
    }
    CLOCK = { ...Timecards.build(data.cards || [], from, to, { firstHalf: data.firstHalf }), lastDay: data.lastDay, month: data.month, leave: data.leave, madeAt: new Date() };
    doc.innerHTML = clockHtml(CLOCK);
    state.hidden = true;
  } catch (err) {
    state.hidden = false; state.classList.add('error'); state.textContent = 'Could not load: ' + err.message;
  } finally {
    doc.classList.remove('stale');
  }
}

function clockHtml(r) {
  const one = r.from === r.to;
  const period = one ? longDate(r.from, true) : `${longDate(r.from, true)} – ${longDate(r.to, true)}`;
  const [my, mm] = (r.month || r.to.slice(0, 7)).split('-').map(Number);
  const monthName = `${MONTH_NAMES[mm - 1]} ${my}`;
  // empty = "Missing" in Loyverse: the person forgot to clock in or out
  const missing = '<span class="st-flag open">Missing</span>';
  const out = (l) => (l.out ? esc(l.out) : l.open ? '<span class="st-flag open">still clocked in</span>' : missing);
  // Burmelin late rule: by 10:30 on time; 10:31–1 PM late (7 days a month); after 1 PM flagged;
  // only one person late a day
  const lateFlag = (l) => {
    const x = l.lateRule;
    if (!x) return '';
    const tags = [x.kind === 'veryLate' ? '<span class="st-flag">Late after 1 PM</span>' : `<span class="st-flag open">Late ${x.n}/${Timecards.LATE_RULE.perMonth}</span>`];
    if (x.kind === 'veryLate') tags.push(`<span class="st-flag open">${x.n}/${Timecards.LATE_RULE.perMonth}</span>`);
    if (x.over) tags.push('<span class="st-flag">Over 7 days</span>');
    if (x.together) tags.push('<span class="st-flag">2 late today</span>');
    return '<br>' + tags.join(' ');
  };
  // Burmelin: a forgotten clock-in is flagged (owner, 7 Dec 2026)
  const burmelin = (l) => l.shop === 'Burmelin' || l.shop === 'Bicasso 2';
  const inn = (l) => (l.in ? esc(l.in) : burmelin(l) ? '<span class="st-flag">Missing</span>' : missing) + lateFlag(l);

  const empty = `<p class="st-none">No timecards in these dates.${r.lastDay && r.lastDay < r.from ? ` Timecards are saved up to ${longDate(r.lastDay)}: upload a newer export.` : r.lastDay ? '' : ' Upload the Loyverse timecards file first.'}</p>`;

  const leaveRows = r.leave || [];
  const dates = (list, showSick) => (list.length ? `<br><span class="note">${list.map((d) => esc(leaveDate(d, showSick))).join(', ')}</span>` : '');
  const leave = r.leave === null
    ? `<h3>Leave · ${monthName}</h3><p class="st-none">Could not read the staff app's Leave tab.</p>`
    : `<h3>Leave · ${monthName} <span>from the staff app</span></h3>${leaveRows.length ? `
    <table class="st-list">
      <thead><tr><th>Name</th><th class="num">Day off</th><th class="num">Sick leave</th><th class="num">Waiting for OK</th></tr></thead>
      <tbody>${leaveRows.map((p) => `<tr><td><b>${esc(p.name)}</b></td>
        <td class="num">${halfDays(p.dayOff)}${dates(p.dates.dayOff)}</td><td class="num">${halfDays(p.sick)}${dates(p.dates.sick)}</td>
        <td class="num">${halfDays(p.pending)}${dates(p.dates.pending, true)}</td></tr>`).join('')}</tbody>
    </table>` : '<p class="st-none">No leave this month.</p>'}`;

  const days = r.days.length ? `
    <h3>Day by day <span>Thai time</span></h3>
    <table class="st-list st-clock">
      <thead><tr><th>Name</th><th>Shop</th><th>In</th><th>Out</th><th class="num">Hours</th></tr></thead>
      <tbody>${r.days.slice().reverse().map((d) => `<tr class="sect"><td colspan="5">${longDate(d.date, true)}</td></tr>`
        + d.lines.map((l) => `<tr><td><b>${esc(l.employee)}</b></td><td class="nowrap">${esc(l.shop || '')}</td><td class="nowrap">${inn(l)}</td>
          <td class="nowrap">${out(l)}</td><td class="num">${l.hours == null ? '' : clockHours(l.hours)}</td></tr>`).join('')).join('')}</tbody>
    </table>` : '';

  const lateRows = (r.lateMonths || []).map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    const max = Timecards.LATE_RULE.perMonth;
    return `<h3>Burmelin late days · ${MONTH_NAMES[mo - 1]} ${y} <span>${m.month === r.to.slice(0, 7) ? 'up to ' + longDate(r.to) : 'whole month'}</span></h3>
    <p class="note">On time = in by 10:30. Late = 10:31 to 1:00 PM, allowed ${max} days a month. After 1:00 PM is always flagged. Only one person may be late on a day. First-half leave is not late. Forgot to clock in is flagged, not counted as late.</p>
    <table class="st-list">
      <thead><tr><th>Name</th><th class="num">Late days used</th><th class="num">After 1 PM</th><th class="num">Late with someone else</th><th class="num">Forgot to clock in</th></tr></thead>
      <tbody>${m.people.map((p) => `<tr><td><b>${esc(p.employee)}</b></td>
        <td class="num">${p.used} / ${max}${p.over ? ' <span class="st-flag">Over by ' + p.over + '</span>' : ''}</td>
        <td class="num">${p.veryLate ? '<span class="st-flag">' + p.veryLate + '</span>' : '–'}</td>
        <td class="num">${p.together ? '<span class="st-flag">' + p.together + '</span>' : '–'}</td>
        <td class="num">${p.noIn ? '<span class="st-flag">' + p.noIn + '</span>' : '–'}</td></tr>`).join('')}</tbody>
    </table>`;
  }).join('');

  return `
    <header class="st-head">
      <div><div class="st-brand">Burmelin</div><h2>Clock in / out</h2><div class="st-period">${period}</div></div>
      <div class="st-made">Made ${longDate(isoOf(r.madeAt))}, ${r.madeAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}<br>From the Loyverse Time clock</div>
    </header>
    ${days || empty}
    ${r.days.length ? lateRows : ''}
    ${leave}`;
}

async function uploadClockFile(file) {
  const status = $('clockStatus');
  status.className = 'clock-status'; status.textContent = 'Reading the file…';
  try {
    const parsed = Timecards.parseTimecards(await file.text());
    if (parsed.error) throw new Error(parsed.error);
    if (!parsed.cards.length) throw new Error('No timecards found in this file.');
    status.textContent = `Saving ${parsed.cards.length} timecards…`;
    const resp = await api('/api/timecards', { method: 'POST', body: JSON.stringify({ from: parsed.from, to: parsed.to, cards: parsed.cards }) });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Server error');
    status.className = 'clock-status good';
    // a shift still "Open" from days before the file's last day: forgot to clock out
    const stale = parsed.cards.filter((c) => c.outAt === 'Open' && Timecards.businessDay(c.inAt) < parsed.to)
      .map((c) => `${c.employee} since ${shortDate(Timecards.businessDay(c.inAt))}`);
    const staleNote = stale.length ? ` Still clocked in from an old day: ${stale.join(', ')}. Clock them out in Loyverse Back Office.` : '';
    status.textContent = `Saved ${data.saved} timecards, ${shortDate(parsed.from)} – ${shortDate(parsed.to)}.${parsed.noClockIn ? ` ${parsed.noClockIn} with clock-in "Missing": shown as Missing in the report.` : ''}${parsed.duplicates ? ` ${parsed.duplicates} double tap${parsed.duplicates > 1 ? 's' : ''} skipped (same person and clock-out twice).` : ''}${staleNote}`;
    $('clockFrom').value = parsed.from; $('clockTo').value = parsed.to;
    document.querySelectorAll('#clockQuick .chip').forEach((c) => c.classList.remove('on'));
    await loadClock();
  } catch (err) {
    status.className = 'clock-status bad'; status.textContent = 'Could not upload: ' + err.message;
  }
}
function clockFileName() {
  if (!CLOCK) return 'Burmelin-clock-in-out';
  return 'Burmelin-clock-in-out-' + (CLOCK.from === CLOCK.to ? CLOCK.from : CLOCK.from + '_to_' + CLOCK.to);
}
function printClock() {
  if (!CLOCK) return;
  if (window.navigator.standalone === true) { shareClock(); return; }
  $('printArea').innerHTML = `<article class="stmt">${$('clockDoc').innerHTML}</article>`;
  window.print();
}
function shareClock() {
  if (CLOCK) sharePdf($('clockShareBtn'), $('clockDoc').innerHTML, clockFileName());
}
$('clockFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadClockFile(f); });
$('clockQuick').addEventListener('click', (e) => { const c = e.target.closest('[data-range]'); if (c) { $('clockStatus').className = 'clock-status'; setClockRange(c.dataset.range); } });
$('clockFrom').addEventListener('change', () => { document.querySelectorAll('#clockQuick .chip').forEach((c) => c.classList.remove('on')); loadClock(); });
$('clockTo').addEventListener('change', () => { document.querySelectorAll('#clockQuick .chip').forEach((c) => c.classList.remove('on')); loadClock(); });
$('clockShareBtn').addEventListener('click', shareClock);
$('clockPrintBtn').addEventListener('click', printClock);

$('stFrom').addEventListener('change', renderStatement);
$('stTo').addEventListener('change', renderStatement);
document.querySelector('.stmt-quick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-range]');
  if (b) { setStRange(b.dataset.range); b.classList.add('on'); }
});

function statementFileName() {
  if (!ST) return 'Burmelin-statement';
  return 'Burmelin-statement-' + (ST.from === ST.to ? ST.from : ST.from + '_to_' + ST.to);
}

// Print: the statement alone, on A4 (see @media print in styles.css)
function printStatement() {
  if (!ST) return;
  // iOS home-screen apps ignore window.print(): the share sheet has Print instead
  if (window.navigator.standalone === true) { shareStatement(); return; }
  $('printArea').innerHTML = `<article class="stmt">${$('stDoc').innerHTML}</article>`;
  window.print();
}
$('stPrintBtn').addEventListener('click', printStatement);

// Share: an A4 PDF handed to the phone's share sheet (WhatsApp, LINE, Mail, Save to Files, Print).
// Where sharing files isn't possible (most computers) the PDF is downloaded instead.
function loadHtml2Pdf() {
  if (window.html2pdf) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
    sc.onload = () => (window.html2pdf ? resolve() : reject(new Error('PDF tool did not load')));
    sc.onerror = () => reject(new Error('Could not load the PDF tool. Check the connection.'));
    document.head.appendChild(sc);
  });
}
// Any report (statement, clock in/out) as an A4 PDF, drawn off-screen at A4 width so it
// looks the same from any phone
async function reportPdf(html, name) {
  await loadHtml2Pdf();
  const box = document.createElement('div');
  box.className = 'pdf-stage';
  box.innerHTML = `<article class="stmt pdf">${html}</article>`;
  document.body.appendChild(box);
  try {
    const blob = await html2pdf().set({
      margin: [10, 10, 12, 10],
      image: { type: 'jpeg', quality: 0.96 },
      html2canvas: { scale: 2, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', 'h3', '.st-kpis'] },
    }).from(box.firstElementChild).outputPdf('blob');
    return new File([blob], name + '.pdf', { type: 'application/pdf' });
  } finally {
    box.remove();
  }
}
// Share sheet (Print is in it on iPhone), or a download where sharing files isn't possible
async function sharePdf(btn, html, name) {
  const label = btn.innerHTML;
  btn.disabled = true; btn.textContent = 'Making PDF…';
  try {
    const file = await reportPdf(html, name);
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name.replace(/\.pdf$/, '') }); }
      catch (e) { if (e.name !== 'AbortError') throw e; }
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
  } catch (err) {
    alert('Could not make the PDF: ' + err.message);
  } finally {
    btn.disabled = false; btn.innerHTML = label;
  }
}
function shareStatement() {
  if (ST) sharePdf($('stShareBtn'), $('stDoc').innerHTML, statementFileName());
}
$('stShareBtn').addEventListener('click', shareStatement);


// ---- Leave (Today + People): read from the staff app's server with the Office login ----
// Approving, writing leave and the staff list stay on the staff app's Staff & Leave screen
// (/#staff, /#staff-list); here the owner only sees who is waiting and who is off.
const LEAVE_KIND = { dayoff: 'day off', sick: 'sick' };
let LEAVE = null, leaveLoading = null;
function bkkToday() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }); }
function leaveDay(iso) {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function leaveWho(q) {
  const extra = [q.type === 'sick' ? 'sick' : '', q.half ? (q.half === 'first' ? 'first half' : 'second half') : ''].filter(Boolean).join(', ');
  return esc(q.name) + (extra ? ` <span class="sub-inline">(${extra})</span>` : '');
}
async function loadLeave(force) {
  if (leaveLoading && !force) return leaveLoading;
  leaveLoading = (async () => {
    try {
      const s = readSession();
      if (!s || !s.token) throw new Error('no login');
      const resp = await fetch(OFFICE_API, { method: 'POST', body: JSON.stringify({ action: 'ownerLeave', token: s.token }) });
      const r = await resp.json();
      if (r && r._token) { s.token = r._token; localStorage.setItem(sessionKey(), JSON.stringify(s)); }
      if (!r || !r.success) throw new Error((r && r.error) || 'Could not load');
      LEAVE = r;
    } catch (e) {
      if (!LEAVE) LEAVE = { error: true };
    }
    renderLeave();
    leaveLoading = null;
  })();
  return leaveLoading;
}
function renderLeave() {
  const r = LEAVE;
  if (!r || r.error) {
    $('todayLeaveList').innerHTML = '<li><div class="row"><span class="name sub">Could not load leave. Tap Refresh.</span></div></li>';
    $('leaveBody').innerHTML = '<p class="rule-hint">Could not load leave. Tap Refresh at the top.</p>';
    return;
  }
  const today = r.today;
  const pending = r.requests.filter((q) => q.status === 'Pending');
  const approved = r.requests.filter((q) => q.status === 'Approved');
  const offOn = (day) => approved.filter((q) => q.dates.includes(day));
  const offToday = offOn(today);
  // Today: waiting + off today, one tap to People
  $('todayLeaveList').innerHTML = `
    <li><div class="row tappable" data-go-people>
      <span class="name">${VIEW_ONLY ? 'Leave waiting for the Office' : 'Leave waiting for you'}</span>
      <span class="amount ${pending.length ? 'warn' : ''}">${pending.length || 'none'}<span class="chevron">›</span></span>
    </div></li>
    <li><div class="row tappable" data-go-people>
      <span class="name">Off today<span class="sub">${offToday.length ? offToday.map(leaveWho).join(', ') : 'everyone is in'}</span></span>
      <span class="amount">${offToday.length || ''}<span class="chevron">›</span></span>
    </div></li>`;
  document.querySelectorAll('[data-go-people]').forEach((el) => el.addEventListener('click', () => openTab('staff')));
  // People: who is waiting, then the next 7 days
  $('leaveCount').textContent = pending.length ? `${pending.length} waiting` : '';
  let h = `<span class="label comm-list-label">${VIEW_ONLY ? 'Waiting for the Office' : 'Waiting for you'}</span>`;
  h += pending.length ? '<ul class="rows">' + pending.map((q) => `
      <li><div class="row"><span class="name">${esc(q.name)}<span class="sub">${LEAVE_KIND[q.type] || esc(q.type)} · ${q.dates.map(leaveDay).join(', ')}${q.reason ? ' · “' + esc(q.reason) + '”' : ''}</span></span></div></li>`).join('') + '</ul>'
    : '<p class="rule-hint">Nothing waiting.</p>';
  h += '<span class="label comm-list-label">Who is off, next 7 days</span><ul class="rows">';
  let any = false;
  for (let i = 0; i < 7; i++) {
    const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() + i);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const off = offOn(day);
    if (!off.length) continue;
    any = true;
    h += `<li><div class="row"><span class="name">${i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : leaveDay(day)}<span class="sub">${off.map(leaveWho).join(', ')}</span></span></div></li>`;
  }
  h += '</ul>';
  if (!any) h += '<p class="rule-hint">Nobody is off in the next 7 days.</p>';
  $('leaveBody').innerHTML = h;
}

// ---- Shops from Loyverse (Today's sales + the Stock tab) ----
// The same live read the staff app uses (/api/shop-stock, kept 2 minutes on the server).
const SHOP_STORES = [{ key: 'burmelin', name: 'Burmelin', shops: ['Bicasso 1', 'Bicasso 2'] }, { key: 'nana', name: 'Nana', shops: ['Bicasso Nana'] }];
const SHOP_LABEL = { 'Bicasso 1': 'Burmelin · POS 1', 'Bicasso 2': 'Burmelin · POS 2', 'Bicasso Nana': 'Nana' };
let SHOPS = null, shopsLoading = null;
async function loadShops(fresh) {
  if (shopsLoading) return shopsLoading;
  if (SHOPS && !fresh) { renderShops(); return null; }
  shopsLoading = (async () => {
    const out = {};
    await Promise.all(SHOP_STORES.map(async (st) => {
      try {
        const resp = await api(`/api/shop-stock?store=${st.key}${fresh ? '&fresh=1' : ''}`);
        const d = await resp.json();
        out[st.key] = resp.ok || d.stale ? d : { error: d.error || 'Could not read Loyverse' };
      } catch (e) { out[st.key] = { error: 'Could not reach Loyverse' }; }
    }));
    SHOPS = out;
    renderShops();
    shopsLoading = null;
  })();
  return shopsLoading;
}
function stockPieces(d) {
  let n = 0;
  Object.values(d.sized || {}).forEach((cols) => Object.values(cols).forEach((sz) => Object.values(sz).forEach((q) => { if (q > 0) n += q; })));
  (d.totals || []).forEach((l) => { if (l.qty > 0) n += l.qty; });
  return n;
}
function renderShops() {
  const today = bkkToday();
  // Today: sales per POS
  const rows = [];
  let total = 0, failed = false;
  SHOP_STORES.forEach((st) => {
    const d = SHOPS[st.key];
    if (!d || d.error && !d.money) { failed = true; return; }
    st.shops.forEach((shop) => {
      const m = (d.money || []).filter((x) => x.day === today && x.shop === shop);
      const amt = m.reduce((a, x) => a + (Number(x.total) || 0), 0);
      const pcs = (d.sales || []).filter((x) => x.day === today && x.shop === shop).reduce((a, x) => a + x.qty, 0);
      total += amt;
      rows.push(`<li><div class="row"><span class="name">${SHOP_LABEL[shop] || esc(shop)}<span class="sub">${pcs} piece${pcs === 1 ? '' : 's'}</span></span><span class="amount">${fmt(amt)}</span></div></li>`);
    });
  });
  if (failed) rows.push('<li><div class="row"><span class="name sub">Some shops could not be read from Loyverse. Tap Refresh.</span></div></li>');
  $('todaySalesList').innerHTML = rows.join('');
  $('todaySalesTotalRow').hidden = !rows.length;
  $('todaySalesTotal').textContent = fmt(total);
  if (RC_NEW) renderRecounts();   // the recount picker reads the same stock
  // Stock tab: per shop, pieces in stock, sold in 7 days, best sellers
  $('stockState').hidden = true;
  $('stockShops').innerHTML = SHOP_STORES.map((st) => {
    const d = SHOPS[st.key];
    if (!d || (d.error && !d.sized)) return `<section class="card"><h2>${st.name}</h2><p class="rule-hint">${esc((d && d.error) || 'Could not load')}. Tap Refresh.</p></section>`;
    const sold = (d.sales || []);
    const pcs7 = sold.reduce((a, x) => a + x.qty, 0);
    const amt7 = sold.reduce((a, x) => a + (Number(x.amount) || 0), 0);
    const best = new Map();
    sold.forEach((x) => { const k = x.pid || x.name; const b = best.get(k) || { pid: x.pid, name: x.name, qty: 0 }; b.qty += x.qty; best.set(k, b); });
    const top = [...best.values()].filter((b) => b.qty > 0).sort((a, b) => b.qty - a.qty).slice(0, 5);
    return `<section class="card">
      <h2>${st.name} <span class="hint">${d.stale ? 'last saved copy' : 'live'}</span></h2>
      <ul class="rows">
        <li><div class="row"><span class="name">Pieces in the shop</span><span class="amount">${stockPieces(d).toLocaleString('en-US')}</span></div></li>
        <li><div class="row"><span class="name">Sold, last 7 days<span class="sub">${fmt(amt7)}</span></span><span class="amount">${pcs7.toLocaleString('en-US')}</span></div></li>
      </ul>
      ${top.length ? `<span class="label comm-list-label">Best sellers, last 7 days</span><ul class="rows">${top.map((b) => `<li><div class="row"><span class="name">${esc(b.pid || '')} <span class="sub-inline">${esc(b.pid && b.name && b.name !== b.pid ? b.name : '')}</span></span><span class="amount">${b.qty} pcs</span></div></li>`).join('')}</ul>` : ''}
    </section>`;
  }).join('');
}

// ---- Shop recount (Stock tab, 20 Dec 2026) ----
// Only the owner starts a recount: pick Burmelin or Nana and the sizes to count. The shop then sees
// just those sizes (My Store → Recount) and types what is on the shelf, without seeing Loyverse's
// number. Here the owner sees Loyverse (at the moment of the count) / counted / difference and:
//   Approve       Loyverse changes by the difference (on top of today's number, so a sale since the
//                 count is not lost)
//   Count again   the shop sees the list again, empty
//   Close         nothing changes
// Saved in the Stock sheet tab "Shop Recounts" (POST /api/shop-stock { recount }, see api/_recount.js).
let RC = null, RC_ERR = '', RC_NEW = null, RC_BUSY = '', RC_PICKS = [];
const rcAttr = (v) => esc(String(v)).replace(/"/g, '&quot;');
const RC_MAX = 250;          // sizes in ONE recount (the server's limit); a longer list is sent as several
const RC_PICK_MAX = 1000;    // sizes the owner can pick at once (21 Dec 2026: F1165 + T9039 + T9027 is ~400)
// Old item codes the owner may still type; Loyverse stock is shown under the new code (api/_shopstock.js CODE_MAP)
const RC_OLD_CODE = { S152: 'B152', F9027: 'T9027', FD9039: 'T9039' };
const rcCodeOf = (l) => l.pid || l.name;
const rcLabel = (l) => (l.name ? esc(l.name) : `<b>${esc(l.pid)}-${esc(l.col)}</b> · Size ${esc(l.sz)}`);
const rcKey = (l) => (l.name ? 'N|' + l.name : `${l.pid}|${l.col}|${l.sz}`);
const rcShopKey = (shop) => (shop === 'Nana' ? 'nana' : 'burmelin');
const rcSigned = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0');
const rcDay = (s) => String(s || '').replace(/\/\d{4}/, '');
async function rcCall(recount) {
  const resp = await api('/api/shop-stock', { method: 'POST', body: JSON.stringify({ recount }) });
  const d = await resp.json().catch(() => ({}));
  if (!resp.ok || !d.success) { const e = new Error(d.error || 'Could not save'); e.data = d; throw e; }
  return d;
}
async function loadRecounts() {
  if (VIEW_ONLY) { $('recountCard').hidden = true; return; }
  try { const d = await rcCall({ action: 'list' }); RC = d.recounts || []; RC_ERR = ''; } catch (e) { RC_ERR = e.message; }
  renderRecounts();
}
function rcStart() {
  RC_NEW = { id: 'SR-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7), shop: 'Burmelin', lines: [], note: '', q: '' };
  renderRecounts();
}
// Loyverse's number now for a line, from the live shop stock the Stock tab already reads
function rcHave(shop, l) {
  const d = SHOPS && SHOPS[rcShopKey(shop)];
  if (!d) return null;
  if (l.name) { const t = (d.totals || []).find((x) => x.name === l.name); return t ? t.qty : 0; }
  const c = d.sized && d.sized[l.pid] && d.sized[l.pid]['Color ' + l.col];
  return c ? (Number(c[l.sz]) || 0) : 0;
}
function rcBelowZero(shop) {
  const d = SHOPS && SHOPS[rcShopKey(shop)], out = [];
  if (!d) return out;
  // every size of each colour that has a size below zero: the shop counts the whole colour (owner, 20 Dec)
  Object.entries(d.sized || {}).forEach(([pid, cols]) => Object.entries(cols).forEach(([ck, sizes]) => {
    if (!Object.values(sizes).some((q) => q < 0)) return;
    Object.keys(sizes).sort(sizeSort).forEach((sz) => out.push({ pid, col: ck.replace(/^Color\s*/i, ''), sz }));
  }));
  (d.totals || []).forEach((t) => { if (t.qty < 0) out.push({ name: t.name }); });
  return out;
}
// A typed or pasted list ("F1165 T9039 T9027", "1. F1165-3", "T9027-43", "BZ001", one or more a line) ->
// every size Loyverse knows at the shop: an item code alone = every colour and size, code-colour = that
// colour's sizes. Old codes (FD9039) count as the new one (T9039). Returns { lines, missing }.
function rcParseList(text, shop) {
  const d = SHOPS && SHOPS[rcShopKey(shop)];
  const out = [], missing = [];
  if (!d) return { lines: out, missing: ['Stock is still loading, tap again in a moment'] };
  const pids = Object.keys(d.sized || {});
  const tokens = String(text || '').toUpperCase().split(/[\s,;]+/).map((t) => t.replace(/^\d+[.)]$/, '').replace(/[.:]$/, '')).filter((t) => /\d/.test(t));
  for (let t of tokens) {
    const old = /^([^-]+)(-.*)?$/.exec(t);
    if (old && RC_OLD_CODE[old[1]]) t = RC_OLD_CODE[old[1]] + (old[2] || '');
    const addColour = (pid, ck) => Object.keys(d.sized[pid][ck]).sort(sizeSort).forEach((sz) => out.push({ pid, col: ck.replace(/^Color\s*/i, ''), sz }));
    let pid = pids.find((p) => p.toUpperCase() === t);
    if (pid) { Object.keys(d.sized[pid]).forEach((ck) => addColour(pid, ck)); continue; }
    const m = /^(.+)-([^-]+)$/.exec(t);
    pid = m && pids.find((p) => p.toUpperCase() === m[1]);
    const ck = pid && Object.keys(d.sized[pid]).find((c) => c.replace(/^Color\s*/i, '').toUpperCase() === m[2]);
    if (ck) { addColour(pid, ck); continue; }
    const tot = (d.totals || []).filter((x) => x.pid.toUpperCase() === t || x.name.toUpperCase().replace(/\s+/g, '') === t);
    if (tot.length) { tot.forEach((x) => out.push({ name: x.name })); continue; }
    missing.push(t);
  }
  return { lines: out, missing };
}
function rcAddLines(list) {
  const have = new Set(RC_NEW.lines.map(rcKey));
  for (const l of list) {
    if (RC_NEW.lines.length >= RC_PICK_MAX) { showToast(`At most ${RC_PICK_MAX} sizes at once`, 'error'); RC_NEW.full = true; break; }
    if (!have.has(rcKey(l))) { RC_NEW.lines.push(l); have.add(rcKey(l)); }
  }
}
// The picked sizes as one or more recounts of at most `max` sizes. An item code is never split over two
// recounts unless it alone has more than `max` sizes; then it is split between its colours (a colour is
// split only if it alone is too long). Order is kept, so the shop counts in the order the owner typed.
function rcSplit(lines, max) {
  const items = new Map();
  lines.forEach((l) => { const k = rcCodeOf(l); if (!items.has(k)) items.set(k, []); items.get(k).push(l); });
  const pieces = [];   // groups that must stay together, each at most max
  for (const ls of items.values()) {
    if (ls.length <= max) { pieces.push(ls); continue; }
    const cols = new Map();
    ls.forEach((l) => { const k = l.col; if (!cols.has(k)) cols.set(k, []); cols.get(k).push(l); });
    let cur = [];
    for (const cl of cols.values()) {
      for (let i = 0; i < cl.length; i += max) {
        const part = cl.slice(i, i + max);
        if (cur.length + part.length > max) { pieces.push(cur); cur = []; }
        cur = cur.concat(part);
      }
    }
    if (cur.length) pieces.push(cur);
  }
  const out = [];
  let cur = [];
  for (const p of pieces) {
    if (cur.length + p.length > max) { out.push(cur); cur = []; }
    cur = cur.concat(p);
  }
  if (cur.length) out.push(cur);
  return out;
}
// "F1165, T9039" for a recount's list
const rcCodes = (items) => [...new Set((items || []).map(rcCodeOf))].join(', ');
// The same for one list of a split send: an item cut in two shows its colours ("T9027 colours 1–25")
function rcPartLabel(part, all) {
  const total = new Map();
  all.forEach((l) => total.set(rcCodeOf(l), (total.get(rcCodeOf(l)) || 0) + 1));
  const mine = new Map();
  part.forEach((l) => { const k = rcCodeOf(l); if (!mine.has(k)) mine.set(k, []); mine.get(k).push(l); });
  return [...mine].map(([k, ls]) => {
    if (ls.length === total.get(k)) return k;
    const cols = [...new Set(ls.map((l) => l.col))];
    return `${k} colours ${cols[0]}–${cols[cols.length - 1]}`;
  }).join(', ');
}
const sizeSort = (a, b) => { const x = parseFloat(a), y = parseFloat(b); return (isNaN(x) || isNaN(y)) ? String(a).localeCompare(String(b)) : x - y; };
// Search results: each product's colours and sizes (all sizes Loyverse knows for this shop, also 0)
function rcSearchHtml() {
  const q = RC_NEW.q.trim().toUpperCase().replace(/\s+/g, '');
  RC_PICKS = [];
  if (!q) return '';
  const d = SHOPS && SHOPS[rcShopKey(RC_NEW.shop)];
  if (!d) return '<p class="rule-hint">Reading stock from Loyverse… tap Refresh if it stays like this.</p>';
  const picked = new Set(RC_NEW.lines.map(rcKey));
  let pids = Object.keys(d.sized || {}).filter((p) => p.toUpperCase().includes(q)).sort().slice(0, 4);
  let onlyCol = null;   // "F1165-3": product F1165, colour 3 only
  if (!pids.length) {
    const m = /^(.+)-([^-]+)$/.exec(q);
    const pid = m && Object.keys(d.sized || {}).find((p) => p.toUpperCase() === m[1]);
    if (pid) { pids = [pid]; onlyCol = m[2]; }
  }
  let h = pids.map((pid) => {
    const cols = Object.keys(d.sized[pid]).filter((ck) => !onlyCol || ck.replace(/^Color\s*/i, '').toUpperCase() === onlyCol)
      .sort((a, b) => sizeSort(a.replace(/^Color\s*/i, ''), b.replace(/^Color\s*/i, '')));
    return `<div class="rc-prod"><div class="rc-prod-head"><b>${esc(pid)}</b><button type="button" class="link-btn" data-rc-all="${rcAttr(pid)}">Add every colour</button></div>`
      + cols.map((ck) => {
        const col = ck.replace(/^Color\s*/i, '');
        const sizes = Object.keys(d.sized[pid][ck]).sort(sizeSort);
        return `<div class="rc-col"><span class="rc-col-name">${esc(pid)}-${esc(col)} <button type="button" class="link-btn" data-rc-colour="${RC_PICKS.push({ pid, col, colour: true }) - 1}">Add all sizes</button></span><div class="chips">`
          + sizes.map((sz) => {
            const l = { pid, col, sz }, q2 = d.sized[pid][ck][sz];
            return `<button type="button" class="chip${picked.has(rcKey(l)) ? ' on' : ''}" data-rc-pick="${RC_PICKS.push(l) - 1}">${esc(sz)} <span class="rc-q">${q2}</span></button>`;
          }).join('') + '</div></div>';
      }).join('') + '</div>';
  }).join('');
  const tots = (d.totals || []).filter((t) => (t.pid + t.name).toUpperCase().replace(/\s+/g, '').includes(q)).slice(0, 6);
  if (tots.length) {
    h += '<div class="chips rc-tots">' + tots.map((t) => {
      const l = { name: t.name };
      return `<button type="button" class="chip${picked.has(rcKey(l)) ? ' on' : ''}" data-rc-pick="${RC_PICKS.push(l) - 1}">${esc(t.name)} <span class="rc-q">${t.qty}</span></button>`;
    }).join('') + '</div>';
  }
  return h || `<p class="rule-hint">Nothing at ${esc(RC_NEW.shop)} matching ${esc(q)}.</p>`;
}
function rcNewHtml() {
  const n = RC_NEW, below = rcBelowZero(n.shop);
  return `<div class="seg">${['Burmelin', 'Nana'].map((s) => `<button type="button" class="${n.shop === s ? 'on' : ''}" data-rc-shop="${s}">${s}</button>`).join('')}</div>
    ${below.length ? `<button type="button" class="ghost-btn rc-below" data-rc-below>Add ${new Set(below.map((l) => l.name || `${l.pid}-${l.col}`)).size} colours with a size below zero (all their sizes)</button>` : `<p class="rule-hint">No sizes below zero at ${esc(n.shop)}.</p>`}
    <div class="form"><textarea id="rcList" class="exp-note rc-list" rows="3" placeholder="Type the item codes, e.g.&#10;F1165 T9039 T9027&#10;(every colour and size is added)&#10;One colour only: F1165-3" autocapitalize="characters">${esc(n.list || '')}</textarea></div>
    <button type="button" class="ghost-btn rc-below" data-rc-list>Add every colour and size</button>
    ${n.listMsg ? `<p class="rule-hint">${n.listMsg}</p>` : ''}
    <div class="form"><input type="text" id="rcSearch" class="exp-note" placeholder="Or type one code, e.g. T9027 or T9027-43" value="${esc(n.q)}" autocomplete="off" autocapitalize="characters"></div>
    <div id="rcResults">${rcSearchHtml()}</div>
    <span class="label comm-list-label">To count: ${new Set(n.lines.map((l) => l.name || `${l.pid}-${l.col}`)).size} items · ${n.lines.length} size${n.lines.length === 1 ? '' : 's'}</span>
    ${rcSplit(n.lines, RC_MAX).length > 1 ? `<p class="rule-hint">More than ${RC_MAX} sizes, so ${esc(n.shop)} gets ${rcSplit(n.lines, RC_MAX).length} lists to count: ${rcSplit(n.lines, RC_MAX).map((c, i) => `<br>${i + 1}. ${esc(rcPartLabel(c, n.lines))}`).join('')}<br>You approve each list on its own.</p>` : ''}
    ${n.lines.length ? rcPickedHtml(n) : '<p class="rule-hint">Tap sizes above to add them.</p>'}
    <div class="form"><input type="text" id="rcNote" class="exp-note" maxlength="200" placeholder="Note for the shop (optional)" value="${esc(n.note)}"></div>
    <button type="button" class="save-btn" data-rc-send ${n.lines.length && !RC_BUSY ? '' : 'disabled'}>${RC_BUSY === 'start' ? 'Sending…' : `Ask ${esc(n.shop)} to count ${n.lines.length} size${n.lines.length === 1 ? '' : 's'}`}</button>
    <button type="button" class="link-btn rc-cancel" data-rc-cancel>Cancel</button>`;
}
// The picked sizes, one line per code-colour ("F1165-3 · sizes 30 32 34"), tap Remove to take it off
function rcPickedHtml(n) {
  const groups = new Map();
  n.lines.forEach((l) => { const k = l.name || `${l.pid}-${l.col}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); });
  return `<ul class="rows">${[...groups].map(([k, ls]) => `<li><div class="row"><span class="name"><b>${esc(k)}</b><span class="sub">${ls[0].name ? 'Loyverse now: ' + (rcHave(n.shop, ls[0]) ?? '–') : 'Sizes ' + ls.map((l) => esc(l.sz)).sort(sizeSort).join(' ')}</span></span><button type="button" class="link-btn" data-rc-del-group="${rcAttr(k)}">Remove</button></div></li>`).join('')}</ul>`;
}
function rcCountedHtml(r) {
  let up = 0, down = 0, changed = 0;
  const rows = r.items.map((l) => {
    const diff = (Number(l.now) || 0) - (Number(l.was) || 0);
    if (diff > 0) up += diff; else down -= diff;
    if (diff) changed++;
    return `<tr class="${diff ? 'rc-diff' : ''}"><td>${rcLabel(l)}${l.missing ? ' <span class="sub-inline">not in Loyverse</span>' : ''}</td><td>${l.was}</td><td>${l.now}</td><td><b>${rcSigned(diff)}</b></td></tr>`;
  }).join('');
  const busy = RC_BUSY === r.id;
  return `<div class="rc-item">
    <div class="rc-item-head"><b>${esc(r.shop)} · ${esc(rcCodes(r.items))}</b> <span class="sub-inline">asked ${esc(rcDay(r.asked))} · counted ${esc(rcDay(r.counted))} by ${esc(r.by)}</span></div>
    ${r.status === 'Failed' ? `<p class="rc-fail">${esc(r.result)}</p>` : ''}
    <table class="rc-table"><thead><tr><th></th><th>Loyverse</th><th>Counted</th><th>Diff.</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="rule-hint rc-sum">${changed ? `${changed} size${changed === 1 ? '' : 's'} change: <b>+${up}</b> / <b>−${down}</b> pcs. Loyverse is the number when the shop sent the count.` : 'Every count matches Loyverse. Nothing to change.'}</p>
    <button type="button" class="save-btn" data-rc-approve="${rcAttr(r.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Changing Loyverse…' : changed ? 'Approve: change Loyverse' : 'Approve (no change)'}</button>
    <div class="rc-actions"><button type="button" class="link-btn" data-rc-again="${rcAttr(r.id)}" ${busy ? 'disabled' : ''}>Ask to count again</button><button type="button" class="link-btn" data-rc-close="${rcAttr(r.id)}" ${busy ? 'disabled' : ''}>Close, no change</button></div>
  </div>`;
}
function renderRecounts() {
  const el = $('recountBody');
  if (!el) return;
  if (RC_NEW) { el.innerHTML = rcNewHtml(); return; }
  if (RC_ERR && !RC) { el.innerHTML = `<p class="rule-hint">${esc(RC_ERR)}. Tap Refresh.</p>`; return; }
  if (!RC) { el.innerHTML = '<p class="rule-hint">Loading…</p>'; return; }
  const check = RC.filter((r) => r.status === 'Counted' || r.status === 'Failed' || r.status === 'Approving');
  const wait = RC.filter((r) => r.status === 'To count');
  const done = RC.filter((r) => r.status === 'Approved' || r.status === 'Closed').slice(0, 5);
  let h = '<p class="rule-hint">Staff can\'t recount on their own. Choose the sizes here; the shop counts only those, and Loyverse changes only when you approve.</p>'
    + '<button type="button" class="ghost-btn" data-rc-start>Start a recount</button>';
  if (check.length) h += `<span class="label comm-list-label">Counted: check and approve</span>` + check.map((r) => (r.status === 'Approving'
    ? `<div class="rc-item"><b>${esc(r.shop)}</b> <span class="sub-inline">${esc(r.result)}. If it stays like this, check ${esc(r.shop)} in Loyverse.</span></div>`
    : rcCountedHtml(r))).join('');
  if (wait.length) h += `<span class="label comm-list-label">Waiting for the shop to count</span><ul class="rows">` + wait.map((r) => `<li><div class="row"><span class="name">${esc(r.shop)} · ${esc(rcCodes(r.items))} · ${r.items.length} size${r.items.length === 1 ? '' : 's'}<span class="sub">Asked ${esc(rcDay(r.asked))}${r.result ? ' · ' + esc(r.result) : ''}</span></span><button type="button" class="link-btn" data-rc-close="${rcAttr(r.id)}">Cancel</button></div></li>`).join('') + '</ul>';
  if (done.length) h += `<span class="label comm-list-label">Last recounts</span><ul class="rows">` + done.map((r) => `<li><div class="row"><span class="name">${esc(r.shop)} · ${esc(rcCodes(r.items))} · ${r.items.length} size${r.items.length === 1 ? '' : 's'}<span class="sub">${esc(r.result || r.status)}</span></span></div></li>`).join('') + '</ul>';
  el.innerHTML = h;
}
async function rcDo(id, action, extra) {
  RC_BUSY = id; renderRecounts();
  try {
    const d = await rcCall({ action, id, ...(extra || {}) });
    if (action === 'approve') showToast(d.warning ? d.warning : `Loyverse changed: +${d.up} / −${d.down} pcs`, d.warning ? 'error' : 'success');
    else showToast(extra && extra.again ? 'The shop will count it again' : 'Closed, nothing changed', 'success');
    if (action === 'approve') loadShops(true);
  } catch (e) {
    showToast(e.message, 'error');
  }
  RC_BUSY = '';
  await loadRecounts();
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('#recountBody button');
  if (!b || b.disabled) return;
  const ds = b.dataset;
  if ('rcStart' in ds) return rcStart();
  if ('rcCancel' in ds) { RC_NEW = null; return renderRecounts(); }
  if (ds.rcShop) { if (ds.rcShop !== RC_NEW.shop) { RC_NEW.shop = ds.rcShop; RC_NEW.lines = []; RC_NEW.listMsg = ''; } return renderRecounts(); }
  if ('rcBelow' in ds) { rcAddLines(rcBelowZero(RC_NEW.shop)); return renderRecounts(); }
  if ('rcList' in ds) {
    const p = rcParseList(RC_NEW.list, RC_NEW.shop), before = RC_NEW.lines.length;
    rcAddLines(p.lines);
    const added = RC_NEW.lines.length - before;
    RC_NEW.listMsg = (RC_NEW.full ? `<b>Full: at most ${RC_PICK_MAX} sizes at once, the rest was NOT added.</b> ` : '') + `${added} size${added === 1 ? '' : 's'} added.` + (p.missing.length ? ` Not found at ${esc(RC_NEW.shop)}: <b>${esc(p.missing.join(', '))}</b>` : '');
    return renderRecounts();
  }
  if (ds.rcColour) {
    const c = RC_PICKS[Number(ds.rcColour)], d = SHOPS[rcShopKey(RC_NEW.shop)];
    const sizes = c && d.sized[c.pid] && d.sized[c.pid]['Color ' + c.col];
    if (sizes) rcAddLines(Object.keys(sizes).sort(sizeSort).map((sz) => ({ pid: c.pid, col: c.col, sz })));
    return renderRecounts();
  }
  if (ds.rcPick) {
    const l = RC_PICKS[Number(ds.rcPick)];
    if (!l) return;
    const k = rcKey(l), i = RC_NEW.lines.findIndex((x) => rcKey(x) === k);
    if (i >= 0) RC_NEW.lines.splice(i, 1); else rcAddLines([l]);
    return renderRecounts();
  }
  if (ds.rcAll) {
    const d = SHOPS[rcShopKey(RC_NEW.shop)], list = [];
    Object.keys(d.sized[ds.rcAll] || {}).forEach((ck) => Object.keys(d.sized[ds.rcAll][ck]).sort(sizeSort).forEach((sz) => list.push({ pid: ds.rcAll, col: ck.replace(/^Color\s*/i, ''), sz })));
    rcAddLines(list);
    return renderRecounts();
  }
  if (ds.rcDelGroup != null) { RC_NEW.lines = RC_NEW.lines.filter((l) => (l.name || `${l.pid}-${l.col}`) !== ds.rcDelGroup); return renderRecounts(); }
  if ('rcSend' in ds) {
    RC_BUSY = 'start'; renderRecounts();
    // A long list goes as several recounts, one after another. Each has its own id, so a retry of one
    // that already arrived adds nothing. If one fails, the lists already sent are taken off the picker
    // and it gets a new id, so tapping Send again sends only the rest.
    const parts = rcSplit(RC_NEW.lines, RC_MAX);
    let sent = 0, sentLines = 0;
    try {
      for (let i = 0; i < parts.length; i++) {
        await rcCall({ action: 'start', id: parts.length > 1 ? `${RC_NEW.id}-${i + 1}` : RC_NEW.id, shop: RC_NEW.shop, lines: parts[i], note: RC_NEW.note });
        sent++; sentLines += parts[i].length;
      }
      showToast(`${RC_NEW.shop} will see ${sentLines} size${sentLines === 1 ? '' : 's'} to count` + (parts.length > 1 ? ` in ${parts.length} lists` : ''), 'success');
      RC_NEW = null;
    } catch (err) {
      if (sent) {
        const done = new Set(parts.slice(0, sent).flat().map(rcKey));
        RC_NEW.lines = RC_NEW.lines.filter((l) => !done.has(rcKey(l)));
        RC_NEW.id = 'SR-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
        showToast(`${sent} of ${parts.length} lists sent. The rest could not be sent: ${err.message}. Tap Send again for the rest.`, 'error');
      } else showToast(err.message, 'error');
    }
    RC_BUSY = '';
    return loadRecounts();
  }
  if (ds.rcApprove) {
    const r = (RC || []).find((x) => x.id === ds.rcApprove);
    if (!r) return;
    let up = 0, down = 0;
    r.items.forEach((l) => { const df = l.now - l.was; if (df > 0) up += df; else down -= df; });
    if (!confirm(`Change ${r.shop} in Loyverse by the counted difference?\n\n+${up} / −${down} pcs\n\nOK = change Loyverse, Cancel = not yet.`)) return;
    return rcDo(r.id, 'approve');
  }
  if (ds.rcAgain) return rcDo(ds.rcAgain, 'close', { again: true });
  if (ds.rcClose) {
    if (!confirm('Close this recount? Nothing changes in Loyverse.')) return;
    return rcDo(ds.rcClose, 'close', { again: false });
  }
});
document.addEventListener('input', (e) => {
  if (!RC_NEW) return;
  if (e.target.id === 'rcNote') RC_NEW.note = e.target.value;
  if (e.target.id === 'rcList') RC_NEW.list = e.target.value;
  if (e.target.id === 'rcSearch') { RC_NEW.q = e.target.value; $('rcResults').innerHTML = rcSearchHtml(); }
});


// go
localStorage.removeItem('appPin');   // the old finance PIN is not used any more
if (!ownerToken()) showOwnerGate();
else renewOwnerToken().finally(loadDashboard);
