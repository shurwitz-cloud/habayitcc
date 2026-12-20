/** Local-only fixture: restricted in-memory tables, real receipt signing, no network. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '../src');
const route = path.join(root, 'app/admin/donation-finance-entry');
const payer = {
  firstName: 'Pat', lastName: 'Fixture', email: 'pat_fixture@example.test', secondName: 'Sam Fixture',
  amount: '250', day: '2026-12-20', method: 'Zelle', category: 'Shabbat Kiddush',
  memo: 'Kiddush receipt memo', originalPayerNotes: 'Private payer detail', generateReceipt: true, sendEmail: true,
};
const defaultContact = { id: 'existing-contact', first_name: 'Pat', last_name: 'Fixture', email: payer.email };

function fixture(opts = {}) {
  const trace = [];
  const mail = [];
  const data = {
    contacts: opts.contacts ?? [{ ...defaultContact }],
    donations: opts.donations ?? [], payments: opts.payments ?? [], form_submissions: [],
  };
  const mockDb = { from(table) {
    assert.ok(Object.hasOwn(data, table), `Unexpected table: ${table}`);
    let operation = 'select';
    let payload;
    let projection = '';
    let max = Number.POSITIVE_INFINITY;
    let readback = 'many';
    const filters = [];
    const query = {
      select(columns) { assert.ok(!columns.includes('*')); projection = columns; return this; },
      eq(col, value) { filters.push((row) => row[col] === value || (typeof value === 'number' && Number(row[col]) === value)); return this; },
      ilike(col, value) {
        assert.equal(value.includes('%'), false);
        assert.equal(value.replaceAll('\\_', '').includes('_'), false);
        const exact = value.replaceAll('\\_', '_').toLowerCase();
        filters.push((row) => row[col]?.toLowerCase() === exact);
        return this;
      },
      in(col, values) { filters.push((row) => values.includes(row[col])); return this; },
      limit(limit) { max = limit; return this; },
      insert(input) { operation = 'insert'; payload = input; return this; },
      update(input) { operation = 'update'; payload = input; return this; },
      maybeSingle() { readback = 'maybe'; return this; },
      single() { readback = 'single'; return this; },
      then(resolve, reject) { return Promise.resolve().then(execute).then(resolve, reject); },
    };
    function execute() {
      trace.push({ table, operation });
      const rows = data[table];
      if (opts.fail?.({ operation, table, data })) return { data: null, error: { code: 'fixture' } };
      const result = (row) => Object.fromEntries(projection.split(',').filter(Boolean).map((k) => [k, row[k]]));
      if (operation === 'insert') {
        if (payload.id && rows.some((row) => row.id === payload.id)) return { error: { code: '23505' }, data: null };
        const row = { id: `${table}-fixture-${rows.length + 1}`, ...payload };
        rows.push(row);
        return { data: readback === 'single' ? result(row) : null, error: null };
      }
      const filtered = rows.filter((row) => filters.every((fn) => fn(row))).slice(0, max);
      if (operation === 'update') { filtered.forEach((row) => Object.assign(row, payload)); return { data: null, error: null }; }
      if (readback === 'maybe' && filtered.length > 1) return { data: null, error: { code: 'duplicate' } };
      return { data: readback === 'many' ? filtered.map(result) : filtered[0] ? result(filtered[0]) : null, error: null };
    }
    return query;
  } };
  const modules = new Map();
  function load(base) {
    const file = fs.existsSync(`${base}.ts`) ? `${base}.ts` : `${base}.tsx`;
    if (modules.has(file)) return modules.get(file).exports;
    assert.match(file, /\/(admin\/donation-finance-entry|lib\/(donations|programs)|app\/receipt|components\/receipt)\//);
    const mod = { exports: {} };
    modules.set(file, mod);
    function imports(name) {
      if (name === 'server-only' || name.endsWith('.css')) return {};
      if (name === 'next/image') return { default: ({ priority, src, ...props }) =>
        React.createElement('img', { ...props, src: `file://${path.resolve(root, '../public')}${src}` }) };
      if (name === 'next/link') return { default: 'a' };
      if (name === '@/lib/donations/receipt-correction') return { isReceiptSuperseded: async () => false, resolveReceiptCorrection: async () => null };
      if (name === '@/lib/donations/resolve-chai-receipt-date') return { resolveChaiPartnerReceiptPaidAt: async () => null };
      if (name === '@/app/receipt/ReceiptPrintButton') return { ReceiptPrintButton: () => React.createElement('button', null, 'Print / Save as PDF') };
      if (['crypto', 'node:crypto', 'react', 'react/jsx-runtime'].includes(name)) return require(name);
      if (name === '@/lib/admin/auth') return {
        getAdminRole: async () => opts.signedOut ? null : opts.denied ? 'teacher' : 'admin',
        requireCapability: async (capability) => { assert.equal(capability, 'crm_finance'); return !opts.denied; },
      };
      if (name === '@/lib/supabase/server') return {
        createAdminClient: () => { assert.ok(!opts.denyDb, 'Page render or deny reached database'); return mockDb; },
        isServiceRoleConfigured: () => !opts.dbUnavailable,
      };
      if (name === '@/lib/email/client') return { getFromEmail: () => opts.from ?? 'info@habayitcc.org' };
      if (name === '@/lib/email/donation-receipt') return {
        buildAbsoluteReceiptUrl: (params) => `https://preview.example.test${load(path.join(root, 'lib/donations/receipt-url')).buildReceiptUrl(params)}`,
        sendDonationReceiptEmailFromRecord: async (payload) => { mail.push(payload); return !opts.providerUncertain; },
      };
      if (name === '@/components/admin/AdminLoginForm') return {
        AdminLoginForm: (props) => React.createElement('h1', null, props.title),
      };
      if (name.startsWith('@/')) return load(path.join(root, name.slice(2)));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name));
      assert.fail(`Unexpected dependency: ${name}`);
    }
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: file,
    });
    new Function('require', 'module', 'exports', outputText)(imports, mod, mod.exports);
    return mod.exports;
  }
  return { actions: load(path.join(route, 'actions')), load, data, mail, trace };
}
process.env.RECEIPT_SIGNING_SECRET = 'standalone-fixture-local-non-production-secret';
const writes = (trace) => trace.filter((item) => item.operation !== 'select');

test('page loads without a database, old CRM snapshot, mail, or redirect', async () => {
  for (const options of [{}, { signedOut: true }, { denied: true }]) {
    const f = fixture({ ...options, denyDb: true });
    const page = f.load(path.join(route, 'page'));
    const html = renderToStaticMarkup(await page.default());
    assert.equal(page.metadata.robots.index, false);
    assert.equal(page.metadata.referrer, 'no-referrer');
    assert.doesNotMatch(html, /href="\/admin\/crm/);
    assert.match(html, options.signedOut ? /Finance sign in/ : options.denied ? /permission is required/ : /Check and preview/);
    assert.doesNotMatch(html, /checked=""/);
    assert.deepEqual(f.trace, []);
    assert.deepEqual(f.mail, []);
  }
});

test('finance authorization and explicit save confirmation enforced on the server', async () => {
  const f = fixture({ denied: true, denyDb: true });
  assert.equal((await f.actions.previewOneTimeDonation(payer)).state, 'denied');
  assert.equal((await f.actions.saveOneTimeDonation(payer, true)).state, 'denied');
  assert.equal((await f.actions.sendOneTimeDonationEmail('invalid', true, true)).state, 'denied');
  const good = fixture({ denyDb: true });
  assert.equal((await good.actions.saveOneTimeDonation(payer, false)).state, 'invalid');
  assert.deepEqual(f.trace, []);
});

test('server rejects malformed, injection-shaped, or non-donation form values', async () => {
  const f = fixture({ denyDb: true });
  for (const patch of [{ day: '2026-02-29' }, { amount: '250.001' }, { amount: '0' }, { amount: '-250' },
    { email: 'other@example.test,pat@example.test' }, { email: 'pat%example@example.test' },
    { firstName: '<b>Pat</b>' }, { method: 'Credit Card' }, { category: 'Chai Partner' }]) {
    assert.equal((await f.actions.previewOneTimeDonation({ ...payer, ...patch })).state, 'invalid');
  }
});

test('preview is read-only, names and checks exact payer, fails closed on conflict or lookup failure', async () => {
  const f = fixture();
  const result = await f.actions.previewOneTimeDonation({ ...payer, email: ` ${payer.email.toUpperCase()} ` });
  assert.equal(result.state, 'clear');
  assert.equal(result.existingContact, true);
  assert.equal(result.entry.email, payer.email);
  assert.equal(result.entry.amount, '250.00');
  assert.deepEqual(writes(f.trace), []);
  assert.deepEqual(f.mail, []);
  assert.deepEqual(Object.keys(result).sort(), ['entry', 'existingContact', 'state']);
  const bad = fixture({ contacts: [{ ...defaultContact, last_name: 'Someone Else' }] });
  assert.equal((await bad.actions.saveOneTimeDonation(payer, true)).state, 'contact_mismatch');
  assert.deepEqual(writes(bad.trace), []);
  const duplicateContact = fixture({ contacts: [defaultContact, defaultContact] });
  assert.equal((await duplicateContact.actions.previewOneTimeDonation(payer)).state, 'contact_mismatch');
  const broken = fixture({ fail: ({ table }) => table === 'donations' });
  assert.equal((await broken.actions.saveOneTimeDonation(payer, true)).state, 'unavailable');
  assert.deepEqual(writes(broken.trace), []);
});

test('already recorded matches include legacy donation date or its actual Eastern ledger date', async () => {
  const seed = { id: 'older-record', email: payer.email, amount: 250, created_at: '2026-12-21T02:00:00Z' };
  const f = fixture({ donations: [seed] });
  assert.equal((await f.actions.previewOneTimeDonation(payer)).state, 'possible_duplicate');
  const ledger = { source_id: seed.id, source_type: 'donation', amount: 250, paid_at: '2026-12-20T13:18:00Z' };
  const priorGift = { ...seed, created_at: '2026-11-20T02:00:00Z' };
  const l = fixture({ donations: [priorGift], payments: [ledger] });
  assert.equal((await l.actions.saveOneTimeDonation(payer, true)).state, 'possible_duplicate');
  assert.deepEqual(writes(l.trace), []);
  const notMatch = fixture({ donations: [priorGift], payments: [{ ...ledger, paid_at: '2026-11-20T13:18:00Z' }] });
  assert.equal((await notMatch.actions.previewOneTimeDonation(payer)).state, 'clear');
});

test('save verifies records before releasing a signed receipt; private notes and category do not appear in it', async () => {
  const f = fixture();
  const saved = await f.actions.saveOneTimeDonation({ ...payer, spouseEmail: 'other@example.test', kind: 'chai_partner' }, true);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.canSend, true);
  const url = new URL(saved.receipt);
  assert.equal(url.pathname, '/receipt');
  const params = Object.fromEntries(url.searchParams);
  assert.equal(f.load(path.join(root, 'lib/donations/receipt-url')).verifyReceiptSearchParams(params), true);
  assert.deepEqual({ ...params, sig: true }, { name: 'Pat Fixture & Sam Fixture', amount: '250.00', date: '12/20/2026',
    method: 'Zelle', memo: 'Kiddush receipt memo', sig: true });
  assert.equal(f.data.donations[0].campaign, 'Shabbat Kiddush');
  assert.equal(f.data.donations[0].donation_type, 'One-Time');
  assert.equal(f.data.payments[0].source_id, f.data.donations[0].id);
  assert.equal(f.data.payments[0].payment_method, 'Zelle');
  assert.equal(f.data.form_submissions[0].payload.originalPayerNotes, 'Private payer detail');
  assert.equal(f.data.form_submissions[0].payload.contactId, 'existing-contact');
  assert.deepEqual(writes(f.trace).map((item) => item.table), ['donations', 'payments', 'form_submissions']);
  assert.deepEqual(f.mail, []);
});

test('both output choices default off, and a new contact is created only on an explicit save', async () => {
  const f = fixture({ contacts: [] });
  const input = { ...payer, method: 'Cash', category: 'Donation', generateReceipt: undefined, sendEmail: 'true' };
  assert.equal((await f.actions.previewOneTimeDonation(input)).existingContact, false);
  assert.equal(f.data.contacts.length, 0);
  const saved = await f.actions.saveOneTimeDonation(input, true);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.receipt, null);
  assert.equal(saved.canSend, false);
  assert.equal(f.data.contacts.length, 1);
  assert.equal(f.data.contacts[0].email, payer.email);
  assert.equal(f.data.payments[0].payment_method, 'Cash');
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, true, true)).state, 'email_blocked');
  assert.deepEqual(f.mail, []);
});

test('a partial write never returns a receipt, does not send, and is caught on a second try', async () => {
  const f = fixture({ fail: ({ operation, table }) => operation === 'insert' && table === 'payments' });
  const result = await f.actions.saveOneTimeDonation(payer, true);
  assert.deepEqual(result, { state: 'unverified' });
  assert.equal(f.data.donations.length, 1);
  assert.equal((await f.actions.sendOneTimeDonationEmail(f.data.donations[0].id, true, true)).state, 'email_blocked');
  assert.equal((await f.actions.saveOneTimeDonation(payer, true)).state, 'possible_duplicate');
  assert.equal(f.data.donations.length, 1);
  assert.deepEqual(f.mail, []);
});

test('concurrent saves on this page only create one gift and one ledger payment', async () => {
  const f = fixture();
  const results = await Promise.all([f.actions.saveOneTimeDonation(payer, true), f.actions.saveOneTimeDonation(payer, true)]);
  assert.deepEqual(results.map((r) => r.state).sort(), ['possible_duplicate', 'saved']);
  assert.equal(f.data.donations.length, 1);
  assert.equal(f.data.payments.length, 1);
  assert.equal(f.data.form_submissions.length, 1);
});

test('email requires explicit send and receipt review, uses the saved details and payer only, and is claimed at most once', async () => {
  const f = fixture();
  const saved = await f.actions.saveOneTimeDonation(payer, true);
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, false, true)).state, 'invalid');
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, true, false)).state, 'email_blocked');
  assert.deepEqual(f.mail, []);
  const results = await Promise.all([f.actions.sendOneTimeDonationEmail(saved.id, true, true), f.actions.sendOneTimeDonationEmail(saved.id, true, true)]);
  assert.deepEqual(results.map((r) => r.state).sort(), ['email_accepted', 'email_already_attempted']);
  assert.deepEqual(f.mail, [{ email: payer.email, firstName: payer.firstName, lastName: payer.lastName,
    receiptName: 'Pat Fixture & Sam Fixture', amountDollars: 250, paidAt: '2026-12-20T12:00:00.000Z',
    donationType: 'One-Time', memo: payer.memo, method: 'Zelle', includeReceiptLink: true }]);
  assert.equal(f.data.form_submissions.find((item) => item.form_type === 'standalone_donation_email').payload.state, 'accepted');
});

test('email and receipt choices are independent; an uncertain provider response is never retried', async () => {
  const f = fixture({ providerUncertain: true });
  const saved = await f.actions.saveOneTimeDonation({ ...payer, method: 'Check', generateReceipt: false }, true);
  assert.equal(saved.receipt, null);
  assert.equal(saved.canSend, true);
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, true, false)).state, 'email_unconfirmed');
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, true, false)).state, 'email_already_attempted');
  assert.equal(f.mail.length, 1);
  assert.equal(f.mail[0].includeReceiptLink, false);
  assert.equal(f.mail[0].method, 'Check');
});

test('record drift or a different configured sender blocks email', async () => {
  const f = fixture();
  const saved = await f.actions.saveOneTimeDonation(payer, true);
  f.data.payments[0].paid_at = '2026-12-19T18:00:00Z';
  assert.equal((await f.actions.sendOneTimeDonationEmail(saved.id, true, true)).state, 'email_blocked');
  const another = fixture({ from: 'other@example.test' });
  const other = await another.actions.saveOneTimeDonation(payer, true);
  assert.equal((await another.actions.sendOneTimeDonationEmail(other.id, true, true)).state, 'email_blocked');
  assert.deepEqual([...f.mail, ...another.mail], []);
});


test('the actual receipt page renders the verified values and no private payer notes', async () => {
  const f = fixture();
  const saved = await f.actions.saveOneTimeDonation(payer, true);
  const params = Object.fromEntries(new URL(saved.receipt).searchParams);
  const page = f.load(path.join(root, 'app/receipt/page')).default;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve(params) }));
  assert.match(html, /Pat Fixture &amp; Sam Fixture/);
  assert.match(html, /12\/20\/2026/);
  assert.match(html, /\$250\.00/);
  assert.match(html, /Kiddush receipt memo/);
  assert.match(html, />Zelle</);
  assert.doesNotMatch(html, /Private payer detail|pat_fixture@example\.test|Shabbat Kiddush/);
  if (process.env.STANDALONE_DONATION_RECEIPT_HTML) {
    const css = fs.readFileSync(path.join(root, 'app/receipt/receipt.css'), 'utf8');
    fs.writeFileSync(process.env.STANDALONE_DONATION_RECEIPT_HTML,
      `<!doctype html><html lang="en"><meta charset="utf-8"><title>One-time donation receipt fixture</title><style>${css}</style>${html}</html>`);
  }
});

test('a failed post-save readback suppresses a receipt and freezes the entry instead of silently retrying', async () => {
  const f = fixture({ fail: ({ operation, table, data }) => operation === 'select' && table === 'payments' && data.payments.length > 0 });
  assert.deepEqual(await f.actions.saveOneTimeDonation(payer, true), { state: 'unverified' });
  assert.equal(f.data.payments.length, 1);
  assert.equal(f.data.form_submissions.length, 1);
  assert.equal((await f.actions.previewOneTimeDonation(payer)).state, 'possible_duplicate');
  assert.equal((await f.actions.sendOneTimeDonationEmail(f.data.donations[0].id, true, true)).state, 'email_blocked');
  assert.deepEqual(f.mail, []);
});
