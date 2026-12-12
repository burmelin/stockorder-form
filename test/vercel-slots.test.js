// Audit #25 (12 Dec 2026): Vercel's Hobby plan runs at most 12 server functions (files in api/
// that don't start with "_"). A 13th makes the whole deploy fail, so this test stops it first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('api/ has at most 12 Vercel functions, and the old card-receipts address still works', () => {
  const fns = fs.readdirSync(path.join(__dirname, '../api')).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  assert.ok(fns.length <= 12, `${fns.length} functions: ${fns.join(', ')}`);
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '../vercel.json'), 'utf8'));
  assert.ok((vercel.rewrites || []).some((r) => r.source === '/api/card-receipts' && r.destination.startsWith('/api/bank-deposits?receipts=1')));
});
