// Shop stock from Loyverse, in the staff app's shape. Since 18 Nov 2026 Loyverse is the only stock
// record for the shops: Bicasso 1 + Bicasso 2 share the store "Burmelin" (one stock number, a till
// each), Nana is the store "BICASSO 3 Nana". Palladium (the warehouse) keeps its own stock in the
// Stock sheet. Everything here is pure (no network) so it can be tested.
//
// A Loyverse item is turned into Palladium's product / colour / size like this:
//   "4002 Cotton Shirt", options Colour 1 + Size M     -> 4002, colour 1, size M
//   "T9027-43 Pant", option Size 50 (one item a colour) -> T9027, colour 43, size 50
//   anything else (one stock number for the item)     -> a "total only" line
//   "... (Nana old stock)"                             -> a "total only" line, marked old
// The item NAME and its options decide, never the SKU: split items' SKUs run the parts together
// (FL1167129 could be colour 1 size 29 or colour 12 size 9).
const { localDate, localTime, mapDevices, isQr } = require('./_loyverse');

// Old product numbers -> the number Palladium uses (owner, 16-18 Nov 2026).
// LOYVERSE_CODE_MAP (JSON, {"OLD":"NEW"}) adds to or replaces these.
const CODE_MAP = { S152: 'B152', F9027: 'T9027', FD9039: 'T9039' };

function codeMap() {
  const out = { ...CODE_MAP };
  if (process.env.LOYVERSE_CODE_MAP) {
    let extra;
    try { extra = JSON.parse(process.env.LOYVERSE_CODE_MAP); } catch (e) { throw new Error('LOYVERSE_CODE_MAP is not valid JSON'); }
    for (const [k, v] of Object.entries(extra)) out[String(k).trim().toUpperCase()] = String(v).trim().toUpperCase();
  }
  return out;
}

const clean = (v) => String(v == null ? '' : v).trim();

// One Loyverse item + one of its variants -> { kind, pid, col, sz, name }
//   kind 'sized' (has colour and size), 'total' (one number), 'old' (Nana old stock), 'other' (no product code)
function parseVariant(item, variant, map = codeMap()) {
  const name = clean(item.item_name);
  const first = name.split(/\s+/)[0].toUpperCase();
  const hasCode = /\d/.test(first);
  const opts = [1, 2, 3].map((i) => ({ name: clean(item[`option${i}_name`]).toLowerCase(), value: clean(variant && variant[`option${i}_value`]) }));
  const colour = opts.find((o) => /colou?r/.test(o.name) && o.value);
  const size = opts.find((o) => /size/.test(o.name) && o.value);
  const mapped = (code) => map[code] || code;

  if (/\(nana old stock\)/i.test(name)) return { kind: 'old', pid: hasCode ? mapped(first) : name, name };
  if (!hasCode) return { kind: 'other', pid: name, name };
  // oldCode: the item is still named with an old product number (FD9039 for T9039), so a
  // delivery should go to the item with the new number when there is one (audit #14)
  if (colour && size) return { kind: 'sized', pid: mapped(first), col: colour.value, sz: size.value, name, ...(map[first] ? { oldCode: true } : {}) };
  const split = /^(.*\d.*?)-(\d+#?)$/.exec(first);   // T9027-43, B01-2, F1165-3#
  if (split && size && !colour) return { kind: 'sized', pid: mapped(split[1]), col: split[2], sz: size.value, name, ...(map[split[1]] ? { oldCode: true } : {}) };
  return { kind: 'total', pid: mapped(split ? split[1] : first), name };
}

// variant_id -> parsed variant, for every variant of every item
function variantIndex(items, map = codeMap()) {
  const idx = new Map();
  for (const item of items || []) {
    if (item.deleted_at) continue;
    for (const v of item.variants || []) idx.set(v.variant_id, parseVariant(item, v, map));
  }
  return idx;
}

// levels: GET /inventory rows for ONE store ({ variant_id, in_stock }).
// Returns { sized: { pid: { 'Color c': { size: qty } } }, totals: [{ pid, name, kind, qty }] }.
// "sized" has the same shape the app already uses for a shop's stock sheet.
function buildStock(idx, levels) {
  const sized = {};
  const totals = new Map();   // name -> line
  for (const lv of levels || []) {
    const p = idx.get(lv.variant_id);
    if (!p) continue;
    const qty = Math.round(Number(lv.in_stock) || 0);
    if (p.kind === 'sized') {
      const ck = 'Color ' + p.col;
      sized[p.pid] = sized[p.pid] || {};
      sized[p.pid][ck] = sized[p.pid][ck] || {};
      sized[p.pid][ck][p.sz] = (sized[p.pid][ck][p.sz] || 0) + qty;
    } else {
      const line = totals.get(p.name) || { pid: p.pid, name: p.name, kind: p.kind, qty: 0 };
      line.qty += qty;
      totals.set(p.name, line);
    }
  }
  const list = [...totals.values()].filter((l) => l.qty !== 0).sort((a, b) => a.pid.localeCompare(b.pid));
  return { sized, totals: list };
}

const num = (v) => Number(v) || 0;
const round2 = (n) => Math.round(n * 100) / 100;
// How a receipt was paid: payment type CASH is cash, a "QR" / PromptPay / "SCAN" type is QR, else card
const payKind = (p) => (p.type === 'CASH' ? 'Cash' : isQr(p.name || p.type) ? 'QR' : 'Card');
function payLabel(payments) {
  const kinds = [...new Set((payments || []).filter((p) => num(p.money_amount)).map(payKind))];
  return kinds.length === 1 ? kinds[0] : kinds.length ? 'Mixed' : '';
}

// Receipts -> one line per item sold (refunds negative), newest first.
// shopOf(receipt) names the shop (Bicasso 1 / Bicasso 2 / Bicasso Nana).
function salesLines(receipts, idx, shopOf, tz) {
  const map = codeMap();
  const out = [];
  for (const r of receipts || []) {
    if (r.cancelled_at) continue;
    const sign = r.receipt_type === 'REFUND' ? -1 : 1;
    const at = r.receipt_date || r.created_at;
    const pay = payLabel(r.payments);
    for (const li of r.line_items || []) {
      const p = idx.get(li.variant_id) || parseVariant({ item_name: li.item_name }, null, map);
      const qty = sign * (Number(li.quantity) || 0);
      if (!qty) continue;
      out.push({
        day: localDate(at, tz), time: localTime(at, tz), at, shop: shopOf(r) || '',
        pid: p.pid, col: p.col || '', sz: p.sz || '', kind: p.kind, name: p.name || clean(li.item_name),
        variant: clean(li.variant_name), qty, receipt: clean(r.receipt_number),
        amount: round2(sign * num(li.total_money)),   // after discounts, in baht
        pay,                                         // 'Cash' | 'Card' | 'QR' | 'Mixed' (the receipt's)
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}


// Receipts -> money taken per day and shop, split Cash / Card / QR (same rules as the Finance
// import: payment type CASH is cash, a "QR" / PromptPay / "SCAN" type is QR, anything else card).
// Refunds take off, cancelled receipts are left out. If the payments add up to more than the
// receipt (cash handed over before change), the extra comes off the cash.
// Returns [{ day, shop, cash, card, qr, total, receipts, refunds }], oldest day first.
function salesMoney(receipts, shopOf, tz) {
  const out = new Map();
  for (const r of receipts || []) {
    if (r.cancelled_at) continue;
    const sign = r.receipt_type === 'REFUND' ? -1 : 1;
    let cash = 0, card = 0, qr = 0;
    for (const p of r.payments || []) {
      const amt = num(p.money_amount), k = payKind(p);
      if (k === 'Cash') cash += amt; else if (k === 'QR') qr += amt; else card += amt;
    }
    const excess = cash + card + qr - (num(r.total_money) + num(r.tip));
    if (excess > 0.005 && cash > 0) cash -= Math.min(excess, cash);
    const day = localDate(r.receipt_date || r.created_at, tz);
    const shop = shopOf(r) || '';
    const k = day + '|' + shop;
    const t = out.get(k) || { day, shop, cash: 0, card: 0, qr: 0, total: 0, receipts: 0, refunds: 0 };
    t.cash += sign * cash; t.card += sign * card; t.qr += sign * qr;
    t.total += sign * (cash + card + qr);
    if (sign < 0) t.refunds++; else t.receipts++;
    out.set(k, t);
  }
  return [...out.values()]
    .map((t) => ({ ...t, cash: round2(t.cash), card: round2(t.card), qr: round2(t.qr), total: round2(t.total) }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.shop.localeCompare(b.shop)));
}

// A Burmelin delivery from Palladium -> the new Loyverse stock levels.
// lines: [{ pid, col, sz, qty, label }] (Palladium's product / colour / size), levels: GET /inventory
// rows for the store. Each line is matched to the Loyverse variant with that product, colour and
// size (the same reading as the stock screens); a line with no such variant is listed in missing
// so it can be added by hand. Returns { updates: [{ variant_id, store_id, stock_after }], pcs, missing }.
// Loyverse sets a stock level (it doesn't add), so stock_after = what Loyverse has now + the delivery.
function planReceive(idx, levels, lines, storeId) {
  const find = variantFinder(idx);
  const have = new Map();
  for (const lv of levels || []) if (!storeId || lv.store_id === storeId) have.set(lv.variant_id, Number(lv.in_stock) || 0);
  const add = new Map(), missing = [];
  let pcs = 0;
  for (const l of lines || []) {
    const qty = parseInt(l.qty, 10) || 0;
    if (qty <= 0) continue;
    const vid = find(l, have, 'new');   // new pieces go on the item with the current number
    if (!vid) { missing.push(`${l.label || `${l.pid} · Colour ${l.col} · Size ${l.sz}`} ×${qty}`); continue; }
    add.set(vid, (add.get(vid) || 0) + qty);
    pcs += qty;
  }
  const updates = [...add].map(([variant_id, qty]) => ({ variant_id, store_id: storeId, stock_after: (have.get(variant_id) || 0) + qty }));
  return { updates, pcs, missing };
}

// Product / colour / size -> the Loyverse variant, read the same way as the stock screens.
// Returns find(line, have, prefer): have = Map of variant_id -> stock in the store. When two items
// read the same (an old code like FD9039 and its new code T9039):
//   prefer 'new'   (a delivery from Palladium): the item with the current number, so new stock never
//                   lands on the old-code item that is being sold out
//   prefer 'stock' (default, the sending shop of a transfer): the item that has pieces in the shop,
//                   then the current number
function variantFinder(idx) {
  const norm = (v) => String(v == null ? '' : v).trim().toUpperCase();
  const loose = (v) => norm(v).replace(/#$/, '');
  const exact = new Map(), rough = new Map();
  for (const [vid, p] of idx) {
    if (p.kind !== 'sized') continue;
    for (const [m, key] of [[exact, `${norm(p.pid)}|${norm(p.col)}|${norm(p.sz)}`], [rough, `${norm(p.pid)}|${loose(p.col)}|${norm(p.sz)}`]]) {
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(vid);
    }
  }
  const isOld = (v) => !!(idx.get(v) || {}).oldCode;
  return function find(l, have, prefer = 'stock') {
    const pick = (list) => {
      if (!list || !list.length) return undefined;
      const holds = (v) => !!have && (have.get(v) || 0) > 0;
      const order = list.slice().sort((a, b) => prefer === 'new'
        ? (isOld(a) - isOld(b)) || (holds(b) - holds(a))
        : (holds(b) - holds(a)) || (isOld(a) - isOld(b)));
      return order[0];
    };
    return pick(exact.get(`${norm(l.pid)}|${norm(l.col)}|${norm(l.sz)}`)) || pick(rough.get(`${norm(l.pid)}|${loose(l.col)}|${norm(l.sz)}`));
  };
}

// A move between the two shops (Burmelin <-> Nana, 4 Dec 2026) -> new Loyverse stock levels for both.
// lines: [{ pid, col, sz, qty }] for items with sizes, or [{ name, qty }] for a "total only" item
// (one stock number, matched by its Loyverse name). fromLevels / toLevels: GET /inventory rows.
// All or nothing: if any line is not in Loyverse, or the sending shop has fewer pieces than it
// sends, nothing is planned and problems says why (the pieces are in a bag: half a move is worse
// than none). Returns { updates, pcs, problems }; updates take off at fromId and add at toId.
function planTransfer(idx, fromLevels, toLevels, lines, fromId, toId) {
  const find = variantFinder(idx);
  const stockIn = (levels, id) => {
    const m = new Map();
    for (const lv of levels || []) if (lv.store_id === id) m.set(lv.variant_id, Number(lv.in_stock) || 0);
    return m;
  };
  const from = stockIn(fromLevels, fromId), to = stockIn(toLevels, toId);
  const byName = new Map();   // total-only items: name -> [variant ids]
  for (const [vid, p] of idx) {
    if (p.kind !== 'total' && p.kind !== 'old') continue;
    const k = clean(p.name).toUpperCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(vid);
  }
  const move = new Map(), label = new Map(), problems = [];
  let pcs = 0;
  for (const l of lines || []) {
    const qty = parseInt(l.qty, 10) || 0;
    if (qty <= 0) continue;
    const sized = clean(l.pid) && clean(l.sz);
    const text = sized ? `${clean(l.pid)} · Colour ${clean(l.col)} · Size ${clean(l.sz)}` : clean(l.name);
    let vid;
    if (sized) vid = find(l, from);
    else {
      const list = byName.get(clean(l.name).toUpperCase()) || [];
      if (list.length > 1) { problems.push(`${text}: has sizes in Loyverse, move it by hand`); continue; }
      vid = list[0];
    }
    if (!vid) { problems.push(`${text || 'An item'}: not found in Loyverse`); continue; }
    move.set(vid, (move.get(vid) || 0) + qty);
    label.set(vid, text);
    pcs += qty;
  }
  for (const [vid, qty] of move) {
    const has = from.get(vid) || 0;
    if (has < qty) problems.push(`${label.get(vid)}: Loyverse shows only ${Math.max(0, has)}, you are sending ${qty}`);
  }
  if (problems.length) return { updates: [], pcs: 0, problems };
  const updates = [];
  for (const [vid, qty] of move) {
    updates.push({ variant_id: vid, store_id: fromId, stock_after: (from.get(vid) || 0) - qty });
    updates.push({ variant_id: vid, store_id: toId, stock_after: (to.get(vid) || 0) + qty });
  }
  return { updates, pcs, problems };
}

// A shop recount the owner asked for (20 Dec 2026). lines: [{ pid, col, sz }] or [{ name }].
// For each line: the Loyverse variant to change and what the shop's screen shows for it ("was": the
// stock of every item that reads as that size added up, e.g. old code FD9039 + T9039, as My Store
// shows them as one). levels: GET /inventory rows; storeId: the shop's store.
// Returns [{ vid, was, have, problem }] in the same order as lines.
function recountMatch(idx, levels, lines, storeId) {
  const have = new Map();
  for (const lv of levels || []) if (!storeId || lv.store_id === storeId) have.set(lv.variant_id, Number(lv.in_stock) || 0);
  const find = variantFinder(idx);
  const norm = (v) => clean(v).toUpperCase();
  const loose = (v) => norm(v).replace(/#$/, '');
  const exact = new Map(), rough = new Map(), byName = new Map();
  for (const [vid, p] of idx) {
    if (p.kind === 'sized') {
      for (const [m, key] of [[exact, `${norm(p.pid)}|${norm(p.col)}|${norm(p.sz)}`], [rough, `${norm(p.pid)}|${loose(p.col)}|${norm(p.sz)}`]]) {
        if (!m.has(key)) m.set(key, []);
        m.get(key).push(vid);
      }
    } else if (p.kind === 'total' || p.kind === 'old') {
      const k = norm(p.name);
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(vid);
    }
  }
  return (lines || []).map((l) => {
    const text = l.name ? clean(l.name) : `${clean(l.pid)} · Colour ${clean(l.col)} · Size ${clean(l.sz)}`;
    let vids, vid;
    if (l.name) {
      vids = byName.get(norm(l.name)) || [];
      if (vids.length > 1) return { was: 0, problem: `${text}: has sizes in Loyverse, change it by hand` };
      vid = vids[0];
    } else {
      vids = exact.get(`${norm(l.pid)}|${norm(l.col)}|${norm(l.sz)}`) || rough.get(`${norm(l.pid)}|${loose(l.col)}|${norm(l.sz)}`) || [];
      vid = find(l, have);
    }
    if (!vid) return { was: 0, problem: `${text}: not found in Loyverse` };
    const was = vids.reduce((s, v) => s + Math.round(have.get(v) || 0), 0);
    return { vid, was, have: Math.round(have.get(vid) || 0) };
  });
}

// Approving a counted recount -> new Loyverse stock levels. lines carry { was, now } from the
// count. Loyverse changes by the DIFFERENCE (now − was), on top of what it shows today, so a sale
// or delivery between the count and the approval is not lost. All or nothing: a line that can't
// be found stops the whole recount. Returns { updates, up, down, sizes, problems }.
function planRecount(idx, levels, lines, storeId) {
  const match = recountMatch(idx, levels, lines, storeId);
  const add = new Map(), problems = [], cur = new Map();
  let up = 0, down = 0, sizes = 0;
  (lines || []).forEach((l, i) => {
    const now = Number(l.now), was = Number(l.was);
    if (!Number.isInteger(now) || !Number.isInteger(was)) { problems.push(`${l.name || `${l.pid} · Colour ${l.col} · Size ${l.sz}`}: no count`); return; }
    const diff = now - was;
    if (!diff) return;
    const m = match[i];
    if (m.problem) { problems.push(m.problem); return; }
    add.set(m.vid, (add.get(m.vid) || 0) + diff);
    cur.set(m.vid, m.have);
    sizes += 1;
    if (diff > 0) up += diff; else down -= diff;
  });
  if (problems.length) return { updates: [], up: 0, down: 0, sizes: 0, problems };
  const updates = [...add].filter(([, d]) => d).map(([variant_id, d]) => ({ variant_id, store_id: storeId, stock_after: cur.get(variant_id) + d }));
  return { updates, up, down, sizes, problems };
}

// The two shop stores and which staff-app shop each till belongs to.
const STORES = { burmelin: 'Burmelin', nana: 'BICASSO 3 Nana' };
const STORE_SHOP = { burmelin: 'Bicasso 1', nana: 'Bicasso Nana' };   // a till not named below
function storeIds(stores) {
  const names = { ...STORES };
  if (process.env.LOYVERSE_STAFF_STORES) {
    try { Object.assign(names, JSON.parse(process.env.LOYVERSE_STAFF_STORES)); } catch (e) { throw new Error('LOYVERSE_STAFF_STORES is not valid JSON'); }
  }
  const out = {};
  for (const [key, name] of Object.entries(names)) {
    const st = (stores || []).find((s) => clean(s.name).toLowerCase() === clean(name).toLowerCase());
    if (st) out[key] = st.id;
  }
  return out;
}
// Till -> shop: "B2 POS" is Bicasso 2 (same rule as Finance, see mapDevices); others stay with the store
function tillShops(devices) {
  return mapDevices(devices, ['Bicasso 1', 'Bicasso 2', 'Bicasso Nana']).map;
}

module.exports = { CODE_MAP, codeMap, parseVariant, variantIndex, buildStock, salesLines, salesMoney, planReceive, planTransfer, recountMatch, planRecount, variantFinder, STORES, STORE_SHOP, storeIds, tillShops };
