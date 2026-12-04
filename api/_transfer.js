// POST /api/shop-stock { transfer: { id, lines } } (shop-stock.js passes it here; not its own Vercel
// function, because the Hobby plan allows only 12) — moves pieces between the two shops in Loyverse
// (4 Dec 2026): a Burmelin login (Bicasso 1 or 2) sends to Nana, the Nana login sends to Burmelin.
// The pieces come off the sending shop and go onto the other one, in ONE Loyverse request, so it is
// all or nothing.
//
// Steps, so a move is never made twice (same idea as Palladium's deliveries, see _receive.js):
//   1. Apps Script "claims" the move by its id (made on the phone) in the Shop Transfers tab:
//      new -> Moving <time>. A move already done or being made is refused; a failed one can retry
//      (with the lines saved the first time, not new ones).
//   2. Read both shops' stock for those pieces from Loyverse and set: sender − pieces, other + pieces.
//      Nothing is written if a piece is not in Loyverse, or the sender has fewer than it sends.
//   3. Tell Apps Script how it went: Moved <time> · N pcs, or Failed: <reason>.
// If step 3 can't be reached the move stays "Moving", and the app asks to check Loyverse by hand.
//
// Open to the shop logins only (x-staff-token). Token: LOYVERSE_STAFF_TOKEN, else LOYVERSE_TOKEN.
const { lvGetAll, lvPost } = require('./_loyverse');
const { loginOfToken, askScript } = require('./_google');
const { variantIndex, planTransfer, storeIds } = require('./_shopstock');

const token = () => process.env.LOYVERSE_STAFF_TOKEN || process.env.LOYVERSE_TOKEN || '';
const STORE_OF_LOGIN = { 'Bicasso 1': 'burmelin', 'Bicasso 2': 'burmelin', 'Bicasso Nana': 'nana' };
const NAME = { burmelin: 'Burmelin', nana: 'Nana' };
const MAX_LINES = 50;   // 2 stock levels a line: one Loyverse request takes up to 100

async function moveInLoyverse(lines, from, to) {
  const t = token();
  const [stores, items] = await Promise.all([
    lvGetAll('/stores', 'stores', {}, t),
    lvGetAll('/items', 'items', {}, t),
  ]);
  const ids = storeIds(stores);
  if (!ids[from]) throw new Error('Loyverse has no store for ' + NAME[from]);
  if (!ids[to]) throw new Error('Loyverse has no store for ' + NAME[to]);
  const [fromLevels, toLevels] = await Promise.all([
    lvGetAll('/inventory', 'inventory_levels', { store_ids: ids[from] }, t),
    lvGetAll('/inventory', 'inventory_levels', { store_ids: ids[to] }, t),
  ]);
  const plan = planTransfer(variantIndex(items), fromLevels, toLevels, lines, ids[from], ids[to]);
  if (plan.problems.length) {
    const err = new Error(plan.problems.slice(0, 5).join('; ') + (plan.problems.length > 5 ? ` (+${plan.problems.length - 5} more)` : ''));
    err.problems = plan.problems;
    throw err;
  }
  if (!plan.updates.length) throw new Error('Nothing to move');
  if (plan.updates.length > 2 * MAX_LINES) throw new Error(`Too many sizes in one move (at most ${MAX_LINES})`);
  await lvPost('/inventory', { inventory_levels: plan.updates }, t);
  return { pcs: plan.pcs };
}

module.exports = async function transfer(req, res, body) {
  const staffToken = String(req.headers['x-staff-token'] || '').trim();
  const login = await loginOfToken(staffToken);
  if (!login) return res.status(401).json({ error: 'Please log out and log in again.', needLogin: true });
  const from = STORE_OF_LOGIN[login];
  if (!from) return res.status(403).json({ error: 'Only the Burmelin and Nana logins move stock between the shops.' });
  const to = from === 'nana' ? 'burmelin' : 'nana';
  if (!token()) return res.status(500).json({ error: 'The Loyverse token is not set up yet (Vercel setting LOYVERSE_STAFF_TOKEN).' });
  const t = (body && body.transfer) || {};
  const id = String(t.id || '').trim();
  if (!/^[A-Za-z0-9-]{6,40}$/.test(id)) return res.status(400).json({ error: 'The move has no id. Close the app and open it again.' });
  const lines = Array.isArray(t.lines) ? t.lines : [];
  if (lines.length > MAX_LINES) return res.status(400).json({ error: `At most ${MAX_LINES} sizes in one move. Please send the rest as a second move.` });

  let claim;
  try { claim = await askScript('transferClaim', { token: staffToken, transferId: id, lines }); } catch (err) {
    return res.status(502).json({ error: 'Could not reach the stock sheet: ' + err.message });
  }
  if (!claim || claim.success !== true) {
    return res.status(409).json({ error: (claim && claim.error) || 'Could not start', already: !!(claim && claim.already), busy: !!(claim && claim.busy), status: claim && claim.status });
  }

  let result;
  try {
    const done = await moveInLoyverse(claim.lines || [], from, to);
    result = { ok: true, pcs: done.pcs };
  } catch (err) {
    if (!err.problems) console.error(err);
    result = { ok: false, error: err.message };
  }
  let saved = null;
  try { saved = await askScript('transferResult', { token: staffToken, transferId: id, result }); } catch (err) { console.error(err); }
  const status = saved && saved.success ? saved.status : null;
  if (!result.ok) return res.status(502).json({ error: 'Not moved: ' + result.error, status: status || ('Failed: ' + result.error) });
  return res.json({
    success: true, pcs: result.pcs, from, to,
    status: status || 'Moving',
    warning: status ? '' : 'Moved in Loyverse, but the move could not be marked. Please do not send it again.',
  });
};

module.exports.MAX_LINES = MAX_LINES;
