// Office → Stock → Shop recount (21 Dec 2026): the owner types only item codes ("F1165 T9039 T9027") and
// every colour and size Loyverse knows at the shop is added. A list over 250 sizes goes as several
// recounts, an item code kept together. Loads the picker functions from finance/app.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../finance/app.js'), 'utf8');
const grab = (re) => { const m = re.exec(app); assert.ok(m, 'missing in app.js: ' + re); return m[0]; };
const src = [
  grab(/const RC_MAX = [^\n]*\n/), grab(/const RC_PICK_MAX = [^\n]*\n/), grab(/const RC_OLD_CODE = [^\n]*\n/),
  grab(/const rcCodeOf = [^\n]*\n/), grab(/const rcShopKey = [^\n]*\n/),
  grab(/function rcParseList\([\s\S]*?\n}\n/), grab(/function rcSplit\([\s\S]*?\n}\n/),
  grab(/const rcCodes = [^\n]*\n/), grab(/const sizeSort = [^\n]*\n/),
].join('\n') + '\nthis.out = { rcParseList, rcSplit, rcCodes, RC_MAX };';

function load(shops) {
  const ctx = { SHOPS: shops };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.out;
}
// colours x sizes, every size with 1 piece
const sizes = (list) => Object.fromEntries(list.map((s) => [s, 1]));
const colours = (n, sz) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['Color ' + (i + 1), sizes(sz)]));
const TEN = ['28', '29', '30', '31', '32', '33', '34', '36', '38', '40'];
const SHOPS = {
  burmelin: {
    sized: { F1165: colours(13, TEN), T9039: colours(4, ['S', 'M', 'L', 'XL']), T9027: colours(28, TEN) },
    totals: [{ pid: 'BZ001', name: 'BZ001 Blazer', qty: 2 }],
  },
};

test('item codes alone: every colour and size at the shop', () => {
  const { rcParseList } = load(SHOPS);
  const p = rcParseList('F1165 T9039\nt9027', 'Burmelin');
  assert.equal(p.missing.length, 0);
  assert.equal(p.lines.length, 130 + 16 + 280);
  assert.deepEqual(JSON.parse(JSON.stringify(p.lines[0])), { pid: 'F1165', col: '1', sz: '28' });
});

test('old code FD9039 is read as T9039; one colour and unknown codes still work', () => {
  const { rcParseList } = load(SHOPS);
  const p = rcParseList('FD9039, F1165-3, FD9039-2, X999', 'Burmelin');
  assert.equal(p.lines.filter((l) => l.pid === 'T9039').length, 16 + 4);
  assert.equal(p.lines.filter((l) => l.pid === 'F1165').length, 10);
  assert.ok(p.lines.filter((l) => l.pid === 'F1165').every((l) => l.col === '3'));
  assert.deepEqual([...p.missing], ['X999']);
});

test('a long list is split into recounts of at most 250, an item code kept together', () => {
  const { rcParseList, rcSplit, rcCodes, RC_MAX } = load(SHOPS);
  const lines = rcParseList('F1165 T9039 T9027 BZ001', 'Burmelin').lines;
  const parts = rcSplit(lines, RC_MAX);
  assert.ok(parts.every((p) => p.length <= RC_MAX));
  assert.equal(parts.flat().length, lines.length, 'nothing lost');
  assert.equal(new Set(parts.flat().map((l) => l.pid + l.col + l.sz + (l.name || ''))).size, lines.length, 'nothing twice');
  // F1165 (130) + T9039 (16) fit together; T9027 (280) is too big alone, so it is split by colour
  assert.equal(rcCodes(parts[0]), 'F1165, T9039');
  assert.equal(rcCodes(parts[1]), 'T9027');
  assert.equal(rcCodes(parts[2]), 'T9027, BZ001 Blazer');
  // no colour of T9027 is cut in two
  const colsOf = (p) => new Set(p.filter((l) => l.pid === 'T9027').map((l) => l.col));
  assert.equal([...colsOf(parts[1])].filter((c) => colsOf(parts[2]).has(c)).length, 0);
});

test('a short list stays one recount', () => {
  const { rcParseList, rcSplit, RC_MAX } = load(SHOPS);
  assert.equal(rcSplit(rcParseList('F1165 T9039', 'Burmelin').lines, RC_MAX).length, 1);
  assert.equal(rcSplit([], RC_MAX).length, 0);
});

test('split note names the colours of an item cut in two', () => {
  const ctx = { SHOPS };
  vm.createContext(ctx);
  vm.runInContext(src.replace('this.out', grab(/function rcPartLabel\([\s\S]*?\n}\n/) + '\nthis.out') + '\nthis.out.rcPartLabel = rcPartLabel;', ctx);
  const { rcParseList, rcSplit, rcPartLabel } = ctx.out;
  const lines = rcParseList('F1165 T9039 T9027', 'Burmelin').lines;
  const parts = rcSplit(lines, 250);
  assert.deepEqual([...parts.map((p) => rcPartLabel(p, lines))], ['F1165, T9039', 'T9027 colours 1–25', 'T9027 colours 26–28']);
});
