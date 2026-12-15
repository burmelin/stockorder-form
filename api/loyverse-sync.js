// GET|POST /api/loyverse-sync — pulls receipts and shifts from Loyverse and writes them into
// Master Entry: one Retail Sale per shop per day (cash payments -> Cash In, others -> Bank In;
// at a shop with a neighbour-card account such as Nana, non-cash payments become a Credit
// Sale to that account), plus one row per drawer pay-out/pay-in (collection, salary,
// expense, neighbour payment), classified from the note staff typed in Loyverse, plus at
// Bicasso one "Card Fee" row per day: the bank's estimated fee on card sales as Bank Out, so
// Bank shows what the bank actually pays in (see planFees), plus an Adjustment for each
// shift whose closing count or starting cash didn't match (see planCounts), so each Finance
// drawer equals what staff counted.
//
//   ?date=YYYY-MM-DD   last day to sync (default: today, in LOYVERSE_TIMEZONE)
//   ?days=N            how many days back from `date` (default 2 = yesterday + today, max 31;
//                      the daily job looks back 7 days, so a night it failed is caught up)
//   ?dryRun=1          report what would be written without touching the sheet
// Saving only reaches back SAVE_BACK_DAYS (7, the daily job's window): older pay-out notes
// were edited by hand and would no longer be recognised. A dry run can look further back.
//
// Safe to run any number of times: rows are tagged "Loyverse" in Entered By and are
// updated in place on the next run, never duplicated. A Loyverse row someone corrected
// by hand in the sheet is kept as it is (see planSync / planMovements). Vercel Cron calls it daily
// (see vercel.json) with "Authorization: Bearer $CRON_SECRET".
const { askScript, takeImportLock, releaseImportLock, verifyWritten, appendMasterRows, logSync, SHEET_ID, MOCK, MOCK_CUSTOMER_SHOPS, getSheetsClient, currentPin, checkPin, readMasterEntry, sheetFullError, customerShopMap } = require('./_google');
const { TAG, ID_COL, DELETED_TAB, deletedKeys, dropDeleted, TIMEZONE, lvGetAll, localDate, addDays, mapStores, mapDevices, shopResolver, neighbourAccounts, dailyTotals, planSync, planMovements, planFees, planCounts } = require('./_loyverse');
const { DEPOSITS_TAB, depositsFromRows, learnedRate } = require('./_cardfees');
const { syncWebsite } = require('./_stripe');

const MOCK_SHOPS = ['Palladium', 'Bicasso 1', 'Bicasso 2', 'Nana', 'Burmelin'];
const SAVE_BACK_DAYS = 7;

async function authorized(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization === `Bearer ${secret}`) return true;
  if (!MOCK && !secret && /vercel-cron/i.test(req.headers['user-agent'] || '')) {
    res.status(401).json({ error: 'Set CRON_SECRET in Vercel so the daily sync can run without the owner login' });
    return false;
  }
  return checkPin(req, res);
}

module.exports = async function handler(req, res) {
  if (!(await authorized(req, res))) return;
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });
  if (!process.env.LOYVERSE_TOKEN) {
    return res.status(400).json({ error: 'Loyverse is not connected — add LOYVERSE_TOKEN in Vercel → Settings → Environment Variables' });
  }

  const q = { ...(req.query || {}), ...(req.body || {}) };
  const today = localDate(Date.now());
  const to = String(q.date || today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  const isCron = /vercel-cron/i.test(req.headers['user-agent'] || '');
  const days = Math.min(Math.max(parseInt(q.days, 10) || (isCron ? 7 : 2), 1), 31);
  const from = addDays(to, -(days - 1));
  const dryRun = q.dryRun === true || q.dryRun === '1' || q.dryRun === 'true';

  const earliest = addDays(today, -SAVE_BACK_DAYS);
  if (!dryRun && from < earliest) {
    const dm = (iso) => `${+iso.slice(8, 10)}/${+iso.slice(5, 7)}`;
    return res.status(400).json({ error: `Loyverse can save only the last ${SAVE_BACK_DAYS} days (from ${dm(earliest)}). For older days use Check only, and type any fix by hand.` });
  }

  const dates = new Set();
  for (let d = from; d <= to; d = addDays(d, 1)) dates.add(d);

  // One import at a time (see takeImportLock). A test run (dryRun) writes nothing, so it
  // doesn't wait. The 6 AM job waits up to 25 seconds for a Refresh to finish; a Refresh
  // or Check Loyverse that finds another import running stops and says so.
  let lock = null;
  if (!MOCK && !dryRun) {
    try {
      lock = await takeImportLock(getSheetsClient(), isCron ? 'Daily 6 AM import' : 'Refresh / Check Loyverse', { waitMs: isCron ? 25000 : 0 });
    } catch (err) {
      return res.status(500).json({ error: 'Could not start the import: ' + err.message });
    }
    if (lock.busy) {
      if (isCron) await logSync(getSheetsClient(), { ok: false, dates: from === to ? from : `${from} to ${to}`, message: `skipped: another import was running (${lock.who}); tap Refresh to catch up` });
      return res.status(409).json({ busy: true, error: `Another Loyverse import is running right now (${lock.who || 'started a moment ago'}). Wait a minute, then try again.` });
    }
  }

  // Lets the next import run before answering (after the answer, Vercel may stop this run).
  const send = async (code, body) => {
    if (lock && !lock.busy) { await releaseImportLock(getSheetsClient(), lock); lock = null; }
    return res.status(code).json(body);
  };

  try {
    let sheets = null, existing = [], nextRow = 2, lastRow = Infinity, sheetShops = MOCK_SHOPS, accounts = neighbourAccounts(MOCK_CUSTOMER_SHOPS);
    let feeRate = learnedRate({}).rate;
    let deleted = new Set();
    if (!MOCK) {
      sheets = getSheetsClient();
      const [master, lists, deposits, gone] = await Promise.all([
        readMasterEntry(sheets),
        sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'Lists'!D2:F30" }),
        // the fee rate the Bicasso card sales screen uses; no tab yet means the default rate
        sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${DEPOSITS_TAB}'!A1:D400` }).catch(() => null),
        // Loyverse rows deleted in Finance (no tab yet = none deleted)
        sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${DELETED_TAB}'!A2:B` }).catch(() => null),
      ]);
      if (gone) deleted = deletedKeys(gone.data.values);
      if (deposits) feeRate = learnedRate(depositsFromRows(deposits.data.values)).rate;
      existing = master.rows;
      nextRow = master.nextRow;
      lastRow = master.lastRow;
      const listRows = lists.data.values || [];
      sheetShops = listRows.map((r) => String(r[0] || '').trim()).filter(Boolean);
      accounts = neighbourAccounts(customerShopMap(listRows.map((r) => [r[1], r[2]])));
    }

    // Website orders paid with Stripe (see _stripe.js): their own rows, shop Website. A Stripe
    // problem is reported but never stops the Loyverse import.
    let website = { ok: true, off: true };
    if (!MOCK) {
      try {
        website = await syncWebsite({ sheets, sheetId: SHEET_ID, existing, deleted, dryRun, appendMasterRows, verifyWritten, today });
        // A Refresh by the owner takes new website orders off Palladium stock now (otherwise
        // the Stock sheet's hourly job does it). A failure here is only reported.
        const token = String(req.headers['x-owner-token'] || '').trim();
        if (!dryRun && website.lines && token) {
          website.stock = await askScript('websiteStockOff', { token }).catch((err) => ({ success: false, error: err.message }));
        }
      } catch (err) {
        console.error(err);
        website = { ok: false, error: 'Website (Stripe) import failed: ' + err.message };
      }
    }

    // Receipts are filtered by created_at on the API side; widen the window by a day on
    // each side so timezone offsets and receipts synced late from an offline till are
    // caught, then bucket precisely by the receipt's local sale date.
    // Shifts carry the drawer's pay-ins/pay-outs; same widened window (a shift opened the
    // evening before can hold pay-outs made after midnight).
    const window = { created_at_min: `${addDays(from, -1)}T00:00:00.000Z`, created_at_max: `${addDays(to, 3)}T00:00:00.000Z` };
    const [stores, devices, receipts, shifts] = await Promise.all([
      lvGetAll('/stores', 'stores'),
      lvGetAll('/pos_devices', 'pos_devices'),
      lvGetAll('/receipts', 'receipts', window),
      // two weeks further back, so each shift's starting cash can be checked against the
      // last closing count on its POS (planCounts)
      lvGetAll('/shifts', 'shifts', { ...window, created_at_min: `${addDays(from, -15)}T00:00:00.000Z` }),
    ]);

    // Bicasso 1 and 2 share one Loyverse store: the till ("POS device") says which shop
    // a receipt or shift belongs to (see mapDevices).
    const { map: storeShop, unmatched } = mapStores(stores, sheetShops);
    const { map: deviceShop, missing } = mapDevices(devices, sheetShops);
    const shopOf = shopResolver(storeShop, deviceShop);
    const { totals, warnings, cardRefunds } = dailyTotals(receipts, shopOf, dates, accounts);
    const moves = planMovements(shifts, shopOf, dates, accounts, cardRefunds, existing);
    warnings.push(...moves.warnings);
    for (const name of missing) warnings.push(`No till called "${name}" in Loyverse — its sales would count for the store's own shop. Check the till's name in Back Office → POS devices`);
    const storeName = new Map(stores.map((st) => [st.id, st.name]));
    const tills = devices.map((d) => ({ name: d.name, store: storeName.get(d.store_id) || '', shop: shopOf(d) || '' }));
    const plan = dropDeleted([...planSync(totals, existing, addDays(today, -1)), ...moves.actions, ...planCounts(shifts, shopOf, dates, existing), ...planFees(totals, existing, feeRate)], deleted);
    // Loyverse rows written before the mark existed get it now (column O only, nothing else);
    // so do older rows a Finance edit gave a stand-in mark ("L|day|shop|note")
    const needsMark = (r, id) => (r.enteredBy === TAG && !r.lvId) || (r.lvId.startsWith('L|') && r.lvId !== id);
    const byRow = new Map(existing.map((r) => [r.row, r]));
    const marks = plan.filter((p) => p.lvId && p.row && (p.action === 'unchanged' || p.action === 'skip')
      && byRow.get(p.row) && needsMark(byRow.get(p.row), p.lvId));

    // Receipts from stores we couldn't map, so the user knows money is being left out.
    const unmatchedCounts = unmatched.map((u) => {
      const st = stores.find((s) => s.name === u.store);
      const n = receipts.filter((r) => st && r.store_id === st.id && !r.cancelled_at && dates.has(localDate(r.receipt_date || r.created_at))).length;
      return { ...u, receipts: n };
    });

    const toAdd = plan.filter((p) => p.action === 'add');
    const toUpdate = plan.filter((p) => p.action === 'update');
    const result = {
      ok: true, dryRun, mock: MOCK, timezone: TIMEZONE, from, to, feeRate,
      results: plan, unmatchedStores: unmatchedCounts, tills, warnings,
      added: dryRun ? 0 : toAdd.length, updated: dryRun ? 0 : toUpdate.length,
      website,
    };
    const datesText = from === to ? from : `${from} to ${to}`;
    // Only what really needs a look: rows kept on purpose (typed or corrected by hand) are
    // normal and not counted (audit problem 13); flagged rows (a big pay-out booked as
    // Other Expense, a pay-in with no known reason) are (problem 12).
    const toCheck = plan.filter((p) => p.action === 'skip' && !p.kept).length;
    const flagged = plan.filter((p) => p.action === 'add' && p.review).length;
    const summary = [
      toCheck ? `${toCheck} left for you to check` : '',
      flagged ? `${flagged} new row${flagged === 1 ? '' : 's'} to look at` : '',
      warnings.length ? `${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : '',
      website.added ? `website +${website.added}` : '',
      website.ok ? '' : website.error,
    ].filter(Boolean).join(', ');
    if (dryRun || MOCK) return send(200, result);
    if (!toAdd.length && !toUpdate.length && !marks.length) {
      await logSync(sheets, { ok: true, dates: datesText, message: summary || 'nothing new' });
      return send(200, result);
    }

    const credit = (p) => p.kind === 'credit';
    const withId = (row, p) => [...row, null, null, p.lvId || '']; // M, N untouched, O = Loyverse ID
    const movementRow = (p) => [
      `${+p.date.slice(5, 7)}/${+p.date.slice(8, 10)}/${p.date.slice(0, 4)}`, // A Date (M/D/YYYY)
      p.shop, p.customer || '', p.category, null,                           // B Shop, C Customer, D Category, E (formula)
      p.cashIn || '', p.bankIn || '', p.cashOut || '', p.bankOut || '', '', // F Cash In, G Bank In, H Cash Out, I Bank Out, J
      TAG, p.note,                                                          // K Entered By, L Notes
    ];
    const rowFor = (p) => withId(p.kind === 'movement' ? movementRow(p) : [
      `${+p.date.slice(5, 7)}/${+p.date.slice(8, 10)}/${p.date.slice(0, 4)}`, // A Date (M/D/YYYY)
      p.shop,                                                               // B Shop
      credit(p) ? p.account : '',                                           // C Credit Customer
      credit(p) ? 'Credit Sale' : 'Retail Sale',                            // D Category
      null,                                                                 // E Type (formula — untouched)
      p.cash || '',                                                         // F Cash In
      p.bank || '',                                                         // G Bank In
      '', '',                                                               // H Cash Out, I Bank Out
      p.credit || '',                                                       // J Credit Sale Amount
      TAG,                                                                  // K Entered By
      (credit(p) ? "Loyverse · card sales on neighbour's machine"           // L Notes
        : `Loyverse · ${p.receipts} receipt${p.receipts === 1 ? '' : 's'}${p.refunds ? ` · ${p.refunds} refund${p.refunds === 1 ? '' : 's'}` : ''}`)
        + ` ${p.stamp}`,                                                    // amounts written, to spot hand corrections later
    ], p);

    const endRow = nextRow + toAdd.length - 1;
    if (toAdd.length && endRow > lastRow) return send(500, { error: sheetFullError(lastRow) });

    // Rows already in the sheet are updated where they are (with their Loyverse ID marks);
    // new rows are appended, so Google picks their place and a staff save at the same
    // moment can't land on the same row.
    const data = toUpdate.map((p) => ({ range: `'Master Entry'!A${p.row}:O${p.row}`, values: [rowFor(p)] }));
    for (const p of marks) data.push({ range: `'Master Entry'!${ID_COL}${p.row}`, values: [[p.lvId]] });
    data.push({ range: `'Master Entry'!${ID_COL}1`, values: [['Loyverse ID']] });
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { valueInputOption: 'USER_ENTERED', data },
    });
    if (toAdd.length) {
      const { startRow } = await appendMasterRows(sheets, toAdd.map(rowFor));
      toAdd.forEach((p, i) => { p.row = startRow + i; });
      const lost = await verifyWritten(sheets, startRow, toAdd.map(rowFor));
      if (lost) throw new Error(lost + ' (the next import adds them again)');
    }

    await logSync(sheets, { ok: true, dates: datesText, added: toAdd.length, updated: toUpdate.length, message: summary });
    console.log(`loyverse-sync ${from}..${to}: added ${toAdd.length}, updated ${toUpdate.length}, skipped ${plan.filter((p) => p.action === 'skip').length}`);
    return send(200, result);
  } catch (err) {
    console.error(err);
    if (!MOCK && !dryRun) {
      try { await logSync(getSheetsClient(), { ok: false, dates: from === to ? from : `${from} to ${to}`, message: err.message }); } catch (e) { /* the key itself is broken */ }
    }
    return send(500, { error: 'Loyverse sync failed: ' + err.message });
  } finally {
    if (lock && !lock.busy) await releaseImportLock(getSheetsClient(), lock);
  }
};
