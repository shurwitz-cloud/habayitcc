/** Isolated route test. The only database operations available are SELECTs. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { NextResponse } = require('next/server');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '../src');
const id = '12345678-1234-4567-89ab-123456789abc';
const key = 'manual:manual-one_time-zelle-fixture-27000-1000';
const donation = {
  status: 'succeeded', donation_type: 'One-Time', stripe_payment_intent_id: key,
  email: 'donor@example.test', company: 'Fixture Consulting Inc', memo: 'High Holiday honors | Pat & Sam Fixture · via Zelle',
  campaign: null, dedication_name: null, dedication_type: null, amount: '270.00',
};
const payment = { paid_at: '2026-12-15T02:20:00Z', payment_method: null, amount: '270.00' };

function loadFixture({ denied = false, gift = donation, ledger = payment, ledgerError = null } = {}) {
  const reads = [];
  const loaded = new Map();
  const fakeDb = { from(table) {
    assert.ok(['donations', 'payments'].includes(table));
    const read = { table, filters: [] };
    reads.push(read);
    return { select(columns) {
      assert.ok(!columns.includes('*'));
      return this;
    }, eq(column, value) {
      read.filters.push([column, value]);
      return this;
    }, async maybeSingle() {
      return table === 'donations' ? { data: gift } : { data: ledger, error: ledgerError };
    } };
  } };
  const load = (base) => {
    const file = fs.existsSync(`${base}.ts`) ? `${base}.ts` : `${base}.tsx`;
    if (loaded.has(file)) return loaded.get(file).exports;
    const mod = { exports: {} };
    loaded.set(file, mod);
    const localRequire = (specifier) => {
      if (specifier === 'server-only' || specifier.endsWith('.css')) return {};
      if (specifier === 'react/jsx-runtime') return require('react/jsx-runtime');
      if (specifier === 'next/image') return { default: ({ priority, src, ...props }) =>
        React.createElement('img', { ...props, src: `file://${path.resolve(root, '../public')}${src}` }) };
      if (specifier === 'next/link') return { default: 'a' };
      if (specifier === '@/lib/donations/receipt-correction') return {
        isReceiptSuperseded: async () => false, resolveReceiptCorrection: async () => null,
      };
      if (specifier === '@/lib/donations/resolve-chai-receipt-date') return {
        resolveChaiPartnerReceiptPaidAt: async () => null,
      };
      if (specifier === '@/app/receipt/ReceiptPrintButton') return {
        ReceiptPrintButton: () => React.createElement('button', null, 'Print / Save as PDF'),
      };
      if (specifier === 'crypto') return require('node:crypto');
      if (specifier === 'next/server') return { NextResponse };
      if (specifier === '@/lib/admin/guard') return { requireCapabilityApi: async (capability) => {
        assert.equal(capability, 'crm_finance');
        return denied ? NextResponse.json({ error: 'Forbidden' }, { status: 403 }) : null;
      } };
      if (specifier === '@/lib/supabase/server') return {
        isServiceRoleConfigured: () => true,
        createAdminClient: () => fakeDb,
      };
      const resolved = specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) :
        path.resolve(path.dirname(file), specifier);
      assert.match(resolved, /\/(lib\/(donations|programs)|components\/receipt)\//, 'Unexpected dependency, including any mail transport');
      return load(resolved);
    };
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: file,
    });
    new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
    return mod.exports;
  };
  const route = load(path.join(root, 'app/api/admin/preview-company-zelle-receipt/route'));
  const signer = load(path.join(root, 'lib/donations/receipt-url'));
  return { route, signer, reads, load };
}

const request = (value = id) => ({ nextUrl: new URL(`http://localhost/?id=${value}`) });
process.env.RECEIPT_SIGNING_SECRET = 'local-test-fixture-only-no-production-secrets';

test('signed receipt uses stored company and memo, without creating or emailing anything', async () => {
  const { route, signer, reads } = loadFixture();
  assert.deepEqual(Object.keys(route).sort(), ['GET', 'dynamic']);
  const result = await route.GET(request());
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('referrer-policy'), 'no-referrer');
  const location = new URL(result.headers.get('location'), 'http://localhost');
  const params = Object.fromEntries(location.searchParams);
  assert.equal(location.pathname, '/receipt');
  assert.equal(params.name, donation.company);
  assert.equal(params.memo, 'High Holiday honors | Pat & Sam Fixture');
  assert.equal(params.date, '12/14/2026');
  assert.equal(params.amount, '270.00');
  assert.equal(params.method, 'Zelle');
  assert.equal(params.email, undefined);
  assert.ok(signer.verifyReceiptSearchParams(params));
  assert.equal(signer.verifyReceiptSearchParams({ ...params, amount: '271.00' }), false);
  assert.deepEqual(reads, [
    { table: 'donations', filters: [['id', id]] },
    { table: 'payments', filters: [['source_type', 'donation'], ['source_id', id],
      ['stripe_payment_intent_id', key], ['status', 'succeeded']] },
  ]);
});

test('unauthorized requests and invalid IDs never access the database', async () => {
  const forbidden = loadFixture({ denied: true });
  assert.equal((await forbidden.route.GET(request())).status, 403);
  assert.deepEqual(forbidden.reads, []);
  const malformed = loadFixture();
  assert.equal((await malformed.route.GET(request('not-an-id'))).status, 400);
  assert.deepEqual(malformed.reads, []);
});

test('fails closed for missing, ambiguous, refunded or inconsistent records', async () => {
  for (const [state, status] of [
    [{ gift: null }, 404],
    [{ gift: { ...donation, status: 'refunded' } }, 404],
    [{ gift: { ...donation, company: null } }, 404],
    [{ gift: { ...donation, email: null } }, 404],
    [{ gift: { ...donation, memo: 'Missing method marker' } }, 404],
    [{ ledgerError: { code: 'multiple' } }, 503],
    [{ ledger: null }, 409],
    [{ ledger: { ...payment, amount: '280.00' } }, 409],
    [{ ledger: { ...payment, payment_method: 'Cash' } }, 409],
    [{ ledger: { ...payment, paid_at: 'not-a-date' } }, 409],
  ]) {
    const result = await loadFixture(state).route.GET(request());
    assert.equal(result.status, status);
    assert.equal(result.headers.get('location'), null);
  }
});


test('renders the actual receipt and the CRM link for synthetic records only', async () => {
  const { route, load } = loadFixture();
  const response = await route.GET(request());
  const params = Object.fromEntries(new URL(response.headers.get('location'), 'http://localhost').searchParams);
  const sourcePage = load(path.join(root, 'app/receipt/page')).default;
  const receipt = renderToStaticMarkup(await sourcePage({ searchParams: Promise.resolve(params) }));
  assert.match(receipt, /Dear Fixture Consulting Inc,/);
  assert.match(receipt, /High Holiday honors \| Pat &amp; Sam Fixture/);
  assert.match(receipt, /12\/14\/2026/);
  assert.match(receipt, /\$270\.00/);
  assert.doesNotMatch(receipt, /donor@example\.test/);
  const { CompanyZelleReceiptPreviewLink: Link } = load(path.join(root, 'components/admin/CompanyZelleReceiptPreviewLink'));
  const control = renderToStaticMarkup(React.createElement(Link, { donation: { ...donation, id } }));
  assert.match(control, /Preview tax receipt \(no email\)/);
  assert.match(control, new RegExp(id));
  assert.equal(renderToStaticMarkup(React.createElement(Link, { donation: { ...donation, company: null, id } })), '');
  if (process.env.RECEIPT_FIXTURE_HTML) {
    const css = fs.readFileSync(path.join(root, 'app/receipt/receipt.css'), 'utf8');
    fs.writeFileSync(process.env.RECEIPT_FIXTURE_HTML, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Company Zelle receipt fixture</title><style>${css}</style>${receipt}</html>`);
  }
});
