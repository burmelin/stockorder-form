/* Daily statement: opening balance, every shop's drawer cash and bank, sales, expenses
   and the closing balance for the dates picked. Pure functions (no page access), so the
   same code runs in the browser and in a quick Node check.

   Balances follow the Dashboard exactly (api/dashboard.js):
   - a shop's drawer = its Cash In − Cash Out; a Collection (to Palladium) also adds the
     collected cash to Palladium's drawer;
   - total cash = all Cash In − all Cash Out except collections (they only move cash);
   - bank is ONE shared account (KBank) = all Bank In − all Bank Out. Per shop we can only show
     the bank money that came in or went out through that shop, not a separate balance;
   - except the Website shop: Stripe pays its money into its own bank account, so its rows
     are Website Bank, a balance of their own, and never part of Bank.
   Opening = every row before the first day; closing = opening + the period's rows. */
(function (root) {
  const COLLECTION = 'Collection (to Palladium)';
  const SALES = ['Retail Sale', 'Scan / QR Payment'];
  const TO_BANK = ['Cash to Bank Deposit', 'Collection to Bank'];
  const CARD_FEE = 'Card Fee';   // the bank's estimated fee on card sales (Bank Out), see api/_loyverse.js planFees
  const FALLBACK_EXPENSES = ['Supplier Pay', 'Salary', 'Wages', 'Commission', 'Rent', 'Gov Tax', 'Home Expenses', 'Other Expense',
    'Electricity'];
  const HOME = 'Home Expenses';  // shown as one line per shop per day, its notes joined
  const FLOAT = 'Drawer Float';  // Office Cash -> Palladium drawer (two rows), money moved, not earned
  // Sheet shop names kept from before 15 Nov 2026 (see api/_google.js): "Palladium" is the
  // owner's Office Cash, "Warehouse" is the Palladium manager's drawer. Screens show labels.
  const OFFICE = 'Palladium';
  const WEBSITE = 'Website';     // burmelin.com, paid with Stripe (api/_stripe.js)
  // Cash count gaps the daily import books (api/_loyverse.js planCounts) as Adjustment rows:
  // "Cash count short ฿50 …", "Cash count over ฿20 …" and "Starting cash ฿X is ฿Y less/more …".
  // Money really lost or found in a drawer, so profit counts them (audit #19, 12 Dec 2026).
  const COUNT_GAP = /^(cash count (over|short)|starting cash )/i;
  const isCountGap = (t) => t.category === 'Adjustment' && COUNT_GAP.test(String(t.notes || '').trim());
  const LABELS = { Palladium: 'Office', Warehouse: 'Palladium' };
  const label = (shop) => LABELS[shop] || shop;
  const CAT_LABELS = { 'Collection (to Palladium)': 'Collection (to Office)' };
  const catLabel = (c) => CAT_LABELS[c] || c;
  // Columns appear in this order when present; any other shop in the Lists tab follows
  const SHOP_ORDER = ['Bicasso 1', 'Bicasso 2', 'Nana', 'Website', 'Warehouse', 'Palladium'];

  const zero = () => ({
    cash: 0, cashSales: 0, payIn: 0, collIn: 0, otherIn: 0,
    expCash: 0, expBank: 0, collOut: 0, toBank: 0, otherOut: 0,
    bankSales: 0, bankOtherIn: 0, bankOut: 0, cardFee: 0, credit: 0,
    short: 0,   // cash count short − over in the period (part of otherOut / otherIn too)
  });

  function build(tx, lists, from, to) {
    const listed = (lists && lists.shops) || [];
    const shops = SHOP_ORDER.filter((s) => listed.includes(s)).concat(listed.filter((s) => !SHOP_ORDER.includes(s)));
    const expenseCats = new Set(((lists && lists.categories) || []).filter((c) => c.type === 'Expense').map((c) => c.name));
    if (!expenseCats.size) FALLBACK_EXPENSES.forEach((c) => expenseCats.add(c));
    expenseCats.add(CARD_FEE);   // written by the import even if the Lists tab doesn't name it
    const customers = new Set((lists && lists.customers) || []);
    const hasPalladium = shops.includes('Palladium');

    const open = { cash: 0, bank: 0, web: 0, credit: 0, shop: Object.fromEntries(shops.map((s) => [s, 0])) };
    const per = Object.fromEntries(shops.map((s) => [s, zero()]));
    const other = zero();          // rows whose shop isn't in the Lists tab (normally none)
    const days = new Map();        // date -> { shop: sales }
    const expenses = [];           // expense and adjustment rows that took money out
    const moves = [];              // collections, deposits, ATM: money moved, not spent
    const incomes = [];            // money in that isn't a sale: customer payments, adjustments, bank received
    let periodCash = 0, periodBank = 0, periodWeb = 0, periodCredit = 0;

    const sorted = tx.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row));
    for (const t of sorted) {
      if (to && t.date > to) continue;
      const cashDelta = t.cashIn - (t.category === COLLECTION ? 0 : t.cashOut);
      const web = t.shop === WEBSITE;
      const bankDelta = web ? 0 : t.bankIn - t.bankOut;
      const webDelta = web ? t.bankIn - t.bankOut : 0;
      let creditDelta = 0;
      if (customers.has(t.customer)) {
        if (t.category === 'Credit Sale') creditDelta = t.creditAmount;
        else if (t.category === 'Customer Payment') creditDelta = -(t.cashIn + t.bankIn);
      }

      if (from && t.date < from) {
        open.cash += cashDelta; open.bank += bankDelta; open.web += webDelta; open.credit += creditDelta;
        if (t.shop in open.shop) {
          open.shop[t.shop] += t.cashIn - t.cashOut;
          if (t.category === COLLECTION && t.shop !== 'Palladium' && hasPalladium) open.shop.Palladium += t.cashOut;
        }
        continue;
      }

      periodCash += cashDelta; periodBank += bankDelta; periodWeb += webDelta; periodCredit += creditDelta;
      const p = per[t.shop] || other;
      const cat = t.category;
      const isOpeningCredit = cat === 'Credit Sale' && /opening/i.test(t.notes || '');

      // cash in
      if (SALES.includes(cat)) p.cashSales += t.cashIn;
      else if (cat === 'Customer Payment') p.payIn += t.cashIn;
      else p.otherIn += t.cashIn;
      // cash out
      if (cat === COLLECTION) {
        p.collOut += t.cashOut;
        if (t.shop !== 'Palladium' && hasPalladium) per.Palladium.collIn += t.cashOut;
      } else if (expenseCats.has(cat)) p.expCash += t.cashOut;
      else if (TO_BANK.includes(cat)) p.toBank += t.cashOut;
      else p.otherOut += t.cashOut;
      // bank and credit
      if (SALES.includes(cat)) p.bankSales += t.bankIn; else p.bankOtherIn += t.bankIn;
      if (cat === CARD_FEE) p.cardFee += t.bankOut; else p.bankOut += t.bankOut;
      if (cat !== CARD_FEE && expenseCats.has(cat)) p.expBank += t.bankOut;
      if (cat === 'Credit Sale' && !isOpeningCredit) p.credit += t.creditAmount;
      if (isCountGap(t)) p.short += t.cashOut - t.cashIn;

      // daily sales (cash + card/QR + credit)
      const sale = (SALES.includes(cat) ? t.cashIn + t.bankIn : 0) + (cat === 'Credit Sale' && !isOpeningCredit ? t.creditAmount : 0);
      if (sale) {
        const d = days.get(t.date) || {};
        d[t.shop] = (d[t.shop] || 0) + sale;
        days.set(t.date, d);
      }

      // the lists
      const line = { date: t.date, shop: t.shop, category: cat, customer: t.customer, notes: t.notes || '' };
      if (t.cashOut || t.bankOut) {
        const item = { ...line, cash: t.cashOut, bank: t.bankOut };
        const same = cat === HOME && expenses.find((e) => e.category === HOME && e.date === t.date && e.shop === t.shop);
        if (same) {
          same.cash += t.cashOut; same.bank += t.bankOut;
          same.parts.push(item);
          same.notes = same.parts.map((x) => `${x.notes || 'home'} ${Math.round(x.cash + x.bank).toLocaleString('en-US')}`).join(' · ');
        } else if (expenseCats.has(cat)) expenses.push(cat === HOME ? { ...item, parts: [item] } : item);
        else moves.push(item);
      }
      if ((t.cashIn || t.bankIn) && !SALES.includes(cat)) {
        // the other half of a deposit / ATM is already in "moves"
        if (!TO_BANK.includes(cat) && cat !== 'Bank to Cash (ATM)' && cat !== FLOAT) incomes.push({ ...line, cash: t.cashIn, bank: t.bankIn });
      }
    }

    // each drawer's closing cash
    for (const s of shops) {
      const p = per[s];
      p.open = open.shop[s];
      p.cash = p.open + p.cashSales + p.payIn + p.collIn + p.otherIn - p.expCash - p.collOut - p.toBank - p.otherOut;
    }
    const otherUsed = Object.values(other).some((v) => v);

    const sum = (key) => shops.reduce((n, s) => n + per[s][key], 0) + (otherUsed ? other[key] : 0);
    const totals = {};
    Object.keys(zero()).forEach((k) => { totals[k] = sum(k); });

    const close = { cash: open.cash + periodCash, bank: open.bank + periodBank, web: open.web + periodWeb, credit: open.credit + periodCredit };
    const hasWeb = shops.includes(WEBSITE) || !!Math.round(open.web) || !!Math.round(periodWeb);
    const salesCash = totals.cashSales, salesBank = totals.bankSales, salesCredit = totals.credit;
    // Profit (sales − costs) per shop; Office's own costs (house, rent, salaries paid from
    // home…) come off the shops' total to give the company's profit.
    // Costs include the drawer's cash count short (less any over), shown as its own figure.
    const profitOf = (p) => {
      const sales = p.cashSales + p.bankSales + p.credit;
      const costs = p.expCash + p.expBank + p.cardFee + p.short;
      return { sales, costs, short: p.short, profit: sales - costs };
    };
    const profit = { shops: shops.filter((s) => s !== OFFICE).map((s) => ({ shop: s, ...profitOf(per[s]) })) };
    profit.shopsTotal = profit.shops.reduce((n, r) => n + r.profit, 0);
    profit.office = shops.includes(OFFICE) ? profitOf(per[OFFICE]) : { sales: 0, costs: 0, short: 0, profit: 0 };
    profit.company = profit.shopsTotal + profit.office.profit;
    profit.short = profit.shops.reduce((n, r) => n + r.short, 0) + profit.office.short;
    const expByCat = {};
    for (const e of expenses) expByCat[e.category] = (expByCat[e.category] || 0) + e.cash + e.bank;

    return {
      from, to, shops, per, profit, other: otherUsed ? other : null, totals,
      hasWeb,
      open: { cash: open.cash, bank: open.bank, web: open.web, total: open.cash + open.bank + open.web, credit: open.credit, shop: open.shop },
      close: { cash: close.cash, bank: close.bank, web: close.web, total: close.cash + close.bank + close.web, credit: close.credit },
      sales: { cash: salesCash, bank: salesBank, credit: salesCredit, total: salesCash + salesBank + salesCredit },
      expenseTotal: { cash: expenses.reduce((n, e) => n + e.cash, 0), bank: expenses.reduce((n, e) => n + e.bank, 0) },
      expByCat,
      cardFee: totals.cardFee - (per[WEBSITE] ? per[WEBSITE].cardFee : 0),   // KBank's estimated card fees in the period (already taken off Bank)
      webFee: per[WEBSITE] ? per[WEBSITE].cardFee : 0,                        // Stripe's real fees (already taken off Website Bank)
      days: [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, byShop]) => ({ date, byShop, total: Object.values(byShop).reduce((n, v) => n + v, 0) })),
      expenses, moves, incomes,
    };
  }

  // Bank page (Home → Bank): every row that moved bank money, oldest first, each with the
  // bank balance after it. Same sum as the Dashboard's Bank (all Bank In − all Bank Out),
  // so the last row's balance = the Bank figure on Home. website = true gives the Website
  // Bank page instead (only the Website shop's rows); Bank leaves them out.
  function bankRows(tx, website) {
    let run = 0;
    return tx.filter((t) => (t.bankIn || t.bankOut) && (t.shop === WEBSITE) === !!website)
      .slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row))
      .map((t) => { run += (t.bankIn || 0) - (t.bankOut || 0); return { ...t, _run: run }; });
  }


  // ---- the statement as a page (HTML) ----
  // Used by the Finance Statement page (finance/app.js) AND the 7 AM email (apps-script, which
  // gets a copy of this file on deploy), so the email always looks like the printed statement.
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function longDate(iso, withDay) {
    const [y, m, d] = iso.split('-').map(Number);
    const day = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${withDay ? day + ' ' : ''}${d} ${MONTH_NAMES[m - 1]} ${y}`;
  }
  const shortDate = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTH_NAMES[m - 1]}`; };
  const n0 = (v) => { const r = Math.round(v); return r === 0 ? '–' : (r < 0 ? '−' : '') + Math.abs(r).toLocaleString('en-US'); };
  const baht = (v) => { const r = Math.round(v); return (r < 0 ? '−฿' : '฿') + Math.abs(r).toLocaleString('en-US'); };
  const utcOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const daysBetween = (a, b) => Math.round((utcOf(b) - utcOf(a)) / 86400000) + 1;
  // "14 Dec 2026, 07:05", Bangkok time, wherever the code runs (phone, Apps Script)
  const BKK_MS = 7 * 3600000;
  function madeText(d) {
    const t = new Date(d.getTime() + BKK_MS);
    const p = (n) => String(n).padStart(2, '0');
    return `${t.getUTCDate()} ${MONTH_NAMES[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
  }
  // Bangkok's date (YYYY-MM-DD) for a moment, and the day before a date
  const bkkDate = (d) => new Date(d.getTime() + BKK_MS).toISOString().slice(0, 10);
  const dayBefore = (iso) => new Date(utcOf(iso) - 86400000).toISOString().slice(0, 10);

  function html(s) {
    const one = s.from === s.to;
    const nDays = daysBetween(s.from, s.to);
    const period = one ? longDate(s.from, true) : `${longDate(s.from, true)} – ${longDate(s.to, true)} · ${nDays} days`;
    const cols = s.shops.concat(s.other ? ['Other'] : []);
    const colOf = (name) => (name === 'Other' ? s.other : s.per[name]);
    const head = `<tr><th></th>${cols.map((c) => `<th class="num">${esc(label(c))}</th>`).join('')}<th class="num tot">Total</th></tr>`;
    // one line of the shop table; skipped when every shop has nothing (unless keep)
    const line = (label, key, sign, cls = '', keep = false) => {
      const vals = cols.map((c) => colOf(c)[key] || 0);
      const total = key === 'open' ? s.shops.reduce((n, c) => n + s.open.shop[c], 0) : (s.totals[key] != null ? s.totals[key] : vals.reduce((a, b) => a + b, 0));
      if (!keep && !vals.some((v) => Math.round(v)) && !Math.round(total)) return '';
      const fmtv = (v) => (sign && Math.round(v) ? sign + ' ' : '') + n0(v);
      return `<tr class="${cls}"><td>${label}</td>${vals.map((v) => `<td class="num">${fmtv(v)}</td>`).join('')}<td class="num tot">${fmtv(total)}</td></tr>`;
    };
    const shopSales = (c) => { const p = colOf(c); return p.cashSales + p.bankSales + p.credit; };
    const shopTable = `
      <table class="st-shops">
        <thead>${head}</thead>
        <tbody>
          <tr class="sect"><td colspan="${cols.length + 2}">Drawer cash (counter)</td></tr>
          ${line('Opening cash', 'open', '', 'strong', true)}
          ${line('Cash sales', 'cashSales', '+', '', true)}
          ${line('Customer payments (cash)', 'payIn', '+')}
          ${line('Collected from shops', 'collIn', '+')}
          ${line('Other cash in', 'otherIn', '+')}
          ${line('Expenses paid from drawer', 'expCash', '−', '', true)}
          ${line('Collection sent to Office', 'collOut', '−')}
          ${line('Deposited to bank', 'toBank', '−')}
          ${line('Adjustments / other out', 'otherOut', '−')}
          ${line('Closing cash', 'cash', '', 'strong rule', true)}
          <tr class="sect"><td colspan="${cols.length + 2}">Bank (card / QR / transfer)</td></tr>
          ${line('Card / QR sales', 'bankSales', '+', '', true)}
          ${line('Card fee', 'cardFee', '−')}
          ${line('Other money into bank', 'bankOtherIn', '+')}
          ${line('Paid from bank', 'bankOut', '−')}
          <tr class="sect"><td colspan="${cols.length + 2}">Sales</td></tr>
          ${line('Credit sales', 'credit', '')}
          <tr class="strong rule"><td>Total sales</td>${cols.map((c) => `<td class="num">${n0(shopSales(c))}</td>`).join('')}<td class="num tot">${n0(s.sales.total)}</td></tr>
        </tbody>
      </table>`;

    const daily = one || !s.days.length ? '' : `
      <h3>Daily sales <span>cash + card/QR + credit</span></h3>
      <table class="st-days">
        <thead><tr><th>Date</th>${s.shops.map((c) => `<th class="num">${esc(label(c))}</th>`).join('')}<th class="num tot">Total</th></tr></thead>
        <tbody>${s.days.map((d) => `<tr><td>${WEEKDAYS[new Date(utcOf(d.date)).getUTCDay()]} ${shortDate(d.date)}</td>${s.shops.map((c) => `<td class="num">${n0(d.byShop[c] || 0)}</td>`).join('')}<td class="num tot">${n0(d.total)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td>${s.shops.map((c) => `<td class="num">${n0(shopSales(c))}</td>`).join('')}<td class="num tot">${n0(s.sales.total)}</td></tr></tfoot>
      </table>`;

    const listTable = (rows, title, sub, empty) => {
      const cash = rows.reduce((n, r) => n + r.cash, 0), bank = rows.reduce((n, r) => n + r.bank, 0);
      if (!rows.length) return empty ? `<h3>${title}</h3><p class="st-none">${empty}</p>` : '';
      return `
      <h3>${title} <span>${sub}</span></h3>
      <table class="st-list">
        <thead><tr>${one ? '' : '<th>Date</th>'}<th>Shop</th><th>What</th><th class="num">Cash</th><th class="num">Bank</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>${one ? '' : `<td class="nowrap">${shortDate(r.date)}</td>`}<td class="nowrap">${esc(label(r.shop))}</td>
          <td><b>${esc(catLabel(r.category))}</b>${r.customer ? ' · ' + esc(r.customer) : ''}${r.notes ? `<br><span class="note">${esc(r.notes)}</span>` : ''}</td>
          <td class="num">${n0(r.cash)}</td><td class="num">${n0(r.bank)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="${one ? 2 : 3}">Total · ${rows.length} item${rows.length === 1 ? '' : 's'}</td><td class="num">${n0(cash)}</td><td class="num">${n0(bank)}</td></tr></tfoot>
      </table>`;
    };
    // Profit: each shop, then Office's own costs (house, rent, salaries paid from home…) come off
    const pf = s.profit;
    const sgn = (v) => (Math.round(v) < 0 ? '− ' + n0(-v) : n0(v));
    const profitTable = `
      <h3>Profit <span>sales − costs</span></h3>
      <table class="st-list st-profit">
        <thead><tr><th></th><th class="num">Sales</th><th class="num">Costs</th><th class="num">Profit</th></tr></thead>
        <tbody>${pf.shops.map((r) => `<tr><td>${esc(label(r.shop))}</td><td class="num">${n0(r.sales)}</td><td class="num">${n0(r.costs)}</td><td class="num">${sgn(r.profit)}</td></tr>`).join('')}
          <tr class="strong"><td>Shops</td><td></td><td></td><td class="num">${sgn(pf.shopsTotal)}</td></tr>
          <tr><td>Office (head office)${pf.office.sales ? '<br><span class="note">incl. wholesale credit sales</span>' : ''}</td><td class="num">${n0(pf.office.sales)}</td><td class="num">${n0(pf.office.costs)}</td><td class="num">${sgn(pf.office.profit)}</td></tr></tbody>
        <tfoot><tr><td>Company profit</td><td></td><td></td><td class="num">${sgn(pf.company)}</td></tr></tfoot>
      </table>
      ${Math.round(pf.short) ? `<p class="st-cats">Costs include cash count ${pf.short > 0 ? 'short' : 'over'} <b>${baht(Math.abs(pf.short))}</b> (${pf.shops.concat([{ shop: OFFICE, short: pf.office.short }]).filter((r) => Math.round(r.short)).map((r) => `${esc(label(r.shop))} ${r.short > 0 ? 'short' : 'over'} ${n0(Math.abs(r.short))}`).join(' · ')})</p>` : ''}`;
    const byCat = Object.entries(s.expByCat).sort((a, b) => b[1] - a[1]);
    const catLine = byCat.length > 1 ? `<p class="st-cats">${byCat.map(([c, v]) => `${esc(c)} <b>${baht(v)}</b>`).join(' · ')}</p>` : '';

    const expTotal = s.expenseTotal.cash + s.expenseTotal.bank;
    return `
      <header class="st-head">
        <div><div class="st-brand">Burmelin</div><h2>${one ? 'Daily statement' : 'Statement'}</h2><div class="st-period">${period}</div></div>
        <div class="st-made">Made ${madeText(s.madeAt || new Date())}<br>Amounts in Thai baht</div>
      </header>

      <table class="st-summary">
        <thead><tr><th></th><th class="num">Opening</th><th class="num">Change</th><th class="num">Closing</th></tr></thead>
        <tbody>
          <tr><td>Cash in all drawers</td><td class="num">${baht(s.open.cash)}</td><td class="num">${n0(s.close.cash - s.open.cash)}</td><td class="num">${baht(s.close.cash)}</td></tr>
          <tr><td>Bank (KBank, shared by the shops)${s.cardFee ? `<br><span class="note">after card fee ${baht(s.cardFee)} (estimate)</span>` : ''}</td><td class="num">${baht(s.open.bank)}</td><td class="num">${n0(s.close.bank - s.open.bank)}</td><td class="num">${baht(s.close.bank)}</td></tr>
          ${s.hasWeb ? `<tr><td>Website Bank (Stripe)${s.webFee ? `<br><span class="note">after Stripe fee ${baht(s.webFee)}</span>` : ''}</td><td class="num">${baht(s.open.web || 0)}</td><td class="num">${n0((s.close.web || 0) - (s.open.web || 0))}</td><td class="num">${baht(s.close.web || 0)}</td></tr>` : ''}
          <tr class="strong"><td>Total cash + bank${s.hasWeb ? 's' : ''}</td><td class="num">${baht(s.open.total)}</td><td class="num">${n0(s.close.total - s.open.total)}</td><td class="num">${baht(s.close.total)}</td></tr>
          <tr class="muted"><td>Credit customers owe</td><td class="num">${baht(s.open.credit)}</td><td class="num">${n0(s.close.credit - s.open.credit)}</td><td class="num">${baht(s.close.credit)}</td></tr>
        </tbody>
      </table>

      <div class="st-kpis">
        <div><span>Sales</span><b>${baht(s.sales.total)}</b><small>cash ${n0(s.sales.cash)} · bank ${n0(s.sales.bank)}${s.sales.credit ? ' · credit ' + n0(s.sales.credit) : ''}</small></div>
        <div><span>Expenses</span><b>${baht(expTotal)}</b><small>cash ${n0(s.expenseTotal.cash)} · bank ${n0(s.expenseTotal.bank)}</small></div>
      </div>

      ${profitTable}
      <h3>By shop</h3>
      <div class="st-wide">${shopTable}</div>
      ${daily}
      ${listTable(s.expenses, 'Expenses and pay-outs', 'salary, rent, stock, small costs', 'No expenses in these dates.')}
      ${catLine}
      ${listTable(s.moves, 'Collections, deposits and adjustments', 'money moved, not spent')}
      ${listTable(s.incomes, 'Other money in', 'customer payments, adjustments')}
      <p class="st-foot">Opening = everything recorded before ${longDate(s.from)}. Closing = opening + this period. Drawer and bank figures match the Finance dashboard. Card sales count in full as sales; the bank's card fee (QR has none) is an estimate until the bank's statement is checked, booked each day as a Card Fee expense, so Bank shows what the bank pays in. The bank is one account shared by all shops, so per shop it shows only what came in or went out through that shop.${s.hasWeb ? " Website sales are paid by Stripe into the website's own bank account (Website Bank), after Stripe's real fee." : ''}</p>`;
  }

  const api = { build, bankRows, html, longDate, bkkDate, dayBefore, label, catLabel, OFFICE, WEBSITE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Statement = api;
})(typeof window !== 'undefined' ? window : globalThis);
