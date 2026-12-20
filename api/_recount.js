// POST /api/shop-stock { recount: { action, ... } } (shop-stock.js passes it here; not its own Vercel
// function, because the Hobby plan allows only 12) — the shop recount the owner asks for (20 Dec 2026).
// The recounts live in the Stock sheet's "Shop Recounts" tab (Apps Script, see Code.gs).
//
// Owner (x-owner-token):
//   list                          the last recounts, every shop
//   start { id, shop, lines, note }  ask Burmelin or Nana to count these sizes
//   close { id, again }           close with no change, or ask the shop to count again
//   approve { id }                change Loyverse by the difference the shop found:
//       1. Apps Script claims it (Counted -> Approving), so it can never be applied twice
//       2. read the shop's stock now; each size moves by (counted − what Loyverse showed at the
//          count), on top of today's number, so a sale or delivery since the count is kept
//       3. tell Apps Script: Approved · N sizes · +up / −down pcs, or Failed: <reason>
// Shop login (x-staff-token, Burmelin or Nana):
//   submit { id, counts: [n, …], by }  the shelf count, one number per line in the recount's order.
//       Loyverse's number at this moment is saved beside each count ("was"); the staff never see it.
const { lvGetAll, lvPost } = require('./_loyverse');
const { loginOfToken, isOwnerRequest, askScript } = require('./_google');
const { variantIndex, recountMatch, planRecount, storeIds } = require('./_shopstock');

const token = () => process.env.LOYVERSE_STAFF_TOKEN || process.env.LOYVERSE_TOKEN || '';
const STORE_OF_LOGIN = { 'Bicasso 1': 'burmelin', 'Bicasso 2': 'burmelin', 'Bicasso Nana': 'nana' };
const KEY_OF_SHOP = { Burmelin: 'burmelin', Nana: 'nana' };
const NAME = { burmelin: 'Burmelin', nana: 'Nana' };

async function readShop(key) {
  const t = token();
  const [stores, items] = await Promise.all([lvGetAll('/stores', 'stores', {}, t), lvGetAll('/items', 'items', {}, t)]);
  const id = storeIds(stores)[key];
  if (!id) throw new Error('Loyverse has no store for ' + NAME[key]);
  const levels = await lvGetAll('/inventory', 'inventory_levels', { store_ids: id }, t);
  return { idx: variantIndex(items), levels: levels.filter((l) => l.store_id === id), storeId: id, t };
}

async function script(res, action, payload) {
  let r;
  try { r = await askScript(action, payload); } catch (err) {
    res.status(502).json({ error: 'Could not reach the stock sheet: ' + err.message });
    return null;
  }
  if (!r || r.success !== true) {
    res.status(r && r.needLogin ? 401 : 409).json({ ...(r || {}), error: (r && r.error) || 'Could not save' });
    return null;
  }
  return r;
}

async function submit(req, res, r) {
  const staffToken = String(req.headers['x-staff-token'] || '').trim();
  const login = await loginOfToken(staffToken);
  if (!login) return res.status(401).json({ error: 'Please log out and log in again.', needLogin: true });
  const key = STORE_OF_LOGIN[login];
  if (!key) return res.status(403).json({ error: 'Only the Burmelin and Nana logins send a recount.' });
  const counts = Array.isArray(r.counts) ? r.counts.map((n) => (n === '' || n == null ? NaN : Number(n))) : [];
  if (!counts.length || counts.some((n) => !Number.isInteger(n) || n < 0 || n > 9999)) {
    return res.status(400).json({ error: 'Type a whole number (0 or more) for every size.' });
  }
  const list = await script(res, 'recountList', { token: staffToken });
  if (!list) return;
  const rc = (list.recounts || []).find((x) => x.id === String(r.id || ''));
  if (!rc) return res.status(409).json({ error: 'This recount is closed or not for your shop.' });
  if (rc.status === 'Counted') return res.json({ success: true, already: true, status: 'Counted' });
  if (rc.items.length !== counts.length) return res.status(409).json({ error: 'The list changed. Close the app and open it again.' });
  if (!token()) return res.status(500).json({ error: 'The Loyverse token is not set up yet (Vercel setting LOYVERSE_STAFF_TOKEN).' });
  let shop;
  try { shop = await readShop(key); } catch (err) {
    console.error(err);
    return res.status(502).json({ error: 'Could not read Loyverse: ' + err.message });
  }
  const match = recountMatch(shop.idx, shop.levels, rc.items, shop.storeId);
  const lines = rc.items.map((l, i) => ({ ...(l.name ? { name: l.name } : { pid: l.pid, col: l.col, sz: l.sz }), was: match[i].was, now: counts[i], ...(match[i].problem ? { missing: true } : {}) }));
  const saved = await script(res, 'recountSubmit', { token: staffToken, recountId: rc.id, lines, countedBy: String(r.by || '') });
  if (!saved) return;
  return res.json({ success: true, status: saved.status, already: !!saved.already });
}

async function approve(req, res, ownerToken, id) {
  if (!token()) return res.status(500).json({ error: 'The Loyverse token is not set up yet (Vercel setting LOYVERSE_STAFF_TOKEN).' });
  let claim;
  try { claim = await askScript('ownerRecountClaim', { token: ownerToken, recountId: id }); } catch (err) {
    return res.status(502).json({ error: 'Could not reach the stock sheet: ' + err.message });
  }
  if (!claim || claim.success !== true) {
    return res.status(409).json({ error: (claim && claim.error) || 'Could not start', already: !!(claim && claim.already), busy: !!(claim && claim.busy) });
  }
  let result;
  try {
    const key = KEY_OF_SHOP[claim.shop];
    if (!key) throw new Error('Unknown shop ' + claim.shop);
    const shop = await readShop(key);
    const plan = planRecount(shop.idx, shop.levels, claim.lines || [], shop.storeId);
    if (plan.problems.length) throw new Error(plan.problems.slice(0, 5).join('; ') + (plan.problems.length > 5 ? ` (+${plan.problems.length - 5} more)` : ''));
    // Loyverse takes up to 100 stock levels a request (a big recount is sent in parts)
    for (let i = 0; i < plan.updates.length; i += 100) await lvPost('/inventory', { inventory_levels: plan.updates.slice(i, i + 100) }, shop.t);
    result = { ok: true, up: plan.up, down: plan.down, sizes: plan.sizes };
  } catch (err) {
    console.error(err);
    result = { ok: false, error: err.message };
  }
  let saved = null;
  try { saved = await askScript('ownerRecountResult', { token: ownerToken, recountId: id, result }); } catch (err) { console.error(err); }
  const text = saved && saved.success ? saved.result : null;
  if (!result.ok) return res.status(502).json({ error: 'Loyverse not changed: ' + result.error });
  return res.json({
    success: true, ...result, result: text || 'Approved',
    warning: text ? '' : 'Loyverse was changed, but the recount could not be marked. Please do not approve it again.',
  });
}

module.exports = async function recount(req, res, body) {
  const r = (body && body.recount) || {};
  if (r.action === 'submit') return submit(req, res, r);
  if (!(await isOwnerRequest(req))) return res.status(401).json({ error: 'Office login required', needOwner: true });
  const ownerToken = String(req.headers['x-owner-token'] || '').trim();
  const id = String(r.id || '').trim();
  if (r.action === 'list') {
    const out = await script(res, 'recountList', { token: ownerToken });
    if (out) res.json(out);
    return;
  }
  if (r.action === 'start') {
    const out = await script(res, 'ownerRecountStart', { token: ownerToken, recountId: id, shop: r.shop, lines: r.lines, note: r.note });
    if (out) res.json(out);
    return;
  }
  if (r.action === 'close') {
    const out = await script(res, 'ownerRecountClose', { token: ownerToken, recountId: id, again: !!r.again });
    if (out) res.json(out);
    return;
  }
  if (r.action === 'approve') return approve(req, res, ownerToken, id);
  return res.status(400).json({ error: 'Unknown recount action' });
};
