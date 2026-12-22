const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src');
const term = '2026-2027';
// Synthetic input; no content from a real family's email or calendar.
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAKAAoDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z', 'base64');

function fixture({ missing = false, incompatibleTerm = false, otherTerm = null, fileBytes = jpeg, mailError = false, storageThrows = false, parentEmails = ['parent@example.invalid'], alreadyAccepted = false } = {}) {
  const log = { mail: [], downloads: [], charges: [], writes: [], parentLookups: [] };
  const cache = new Map();
  const env = { RESEND_API_KEY: 'fixture', NEXT_PUBLIC_SITE_URL: 'https://fixture.invalid' };
  const registrations = [{ id: 'fixture-reg', term: incompatibleTerm ? null : term, status: alreadyAccepted ? 'accepted' : 'pending', tuition_total: 625, payment_plan: 'full', notes: '' }];
  if (otherTerm) registrations.push({ ...registrations[0], id: 'fixture-reg-2', term: otherTerm });
  function query(table) {
    let cols, event, value;
    const filter = {};
    const exec = () => {
      if (event) {
        log.writes.push({ table, event, value });
        if (table === 'program_registrations' && event === 'update') {
          const row = registrations.find((r) => r.id === filter.id);
          if (row) Object.assign(row, value);
        }
        return { data: null, error: null };
      }
      if (table === 'families') return { data: { stripe_customer_id: 'fixture-customer', stripe_payment_method_id: 'fixture-method', payment_method_preference: 'bank' } };
      if (table === 'parents') {
        log.parentLookups.push({ ...filter });
        const rows = [
          ...parentEmails.map((email) => ({ family_id: 'fixture-family', is_primary_contact: true, first_name: 'Sample', email })),
          { family_id: 'fixture-family', is_primary_contact: false, email: 'secondary@example.invalid' },
          { family_id: 'other-family', is_primary_contact: true, email: 'different-family@example.invalid' },
        ].filter((row) => Object.entries(filter).every(([key, value]) => row[key] === value));
        return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: rows.length ? 'multiple rows' : null };
      }
      if (table === 'programs') return { data: { id: 'fixture-program', name: filter.slug === 'achim' ? 'HaBayit Achim' : 'HaBayit Hebrew Adventure' } };
      if (table === 'program_registrations' && cols.includes('children(')) return { data: [{ children: { first_name: 'Sample', last_name: 'Child' } }] };
      if (table === 'program_registrations') return { data: registrations.filter((r) => r.status === filter.status) };
      throw new Error(`Unexpected fixture table ${table}`);
    };
    return {
      select(x) { cols = x; return this; },
      eq(k, v) { filter[k] = v; return this; },
      update(v) { event = 'update'; value = v; return this; },
      insert(v) { event = 'insert'; value = v; return this; },
      upsert(v) { event = 'upsert'; value = v; return this; },
      single: async () => exec(),
      maybeSingle: async () => exec(),
      then(resolve, reject) { return Promise.resolve().then(exec).then(resolve, reject); },
    };
  }
  const mocks = {
    '@/lib/supabase/server': { createAdminClient: () => ({
      from: query,
      storage: { from: (bucket) => ({ download: async (file) => {
        log.downloads.push([bucket, file]);
        if (storageThrows) throw new Error('fixture storage unavailable');
        return missing ? { data: null, error: 'missing' } : { data: new Blob([fileBytes]), error: null };
      } }) },
    }) },
    '@/lib/stripe/charge-tuition': { chargeSavedTuitionPayment: async (input) => {
      log.charges.push(input);
      return { ok: true, paymentIntent: { id: 'fixture-payment', latest_charge: 'fixture-charge', status: 'succeeded' } };
    } },
    '@/lib/events/hebrew-fair-codes': { issueFairAccessCodesAfterAccept: async () => [] },
    '@/lib/admin/auth': { requireCapability: async () => true },
    'next/cache': { revalidatePath() {} },
    resend: { Resend: class { emails = { send: async (payload) => {
      log.mail.push(payload);
      return { error: mailError ? 'fixture mail rejected' : null };
    } }; } },
  };
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} };
    cache.set(file, mod);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    new Function('require', 'module', 'exports', 'process', 'console', outputText)((request) => {
      if (Object.hasOwn(mocks, request)) return mocks[request];
      if (request.startsWith('@/')) return load(path.join(source, request.slice(2) + '.ts'));
      if (request.startsWith('.')) return load(path.resolve(path.dirname(file), request + '.ts'));
      throw new Error(`No fixture for ${request}`);
    }, mod, mod.exports, { env }, { log() {}, warn() {}, error() {} });
    return mod.exports;
  }
  const actions = load(path.join(source, 'app/admin/registrations/actions.ts'));
  return { actions, log, registrations };
}

const modes = {
  charged: (actions, slug) => actions.acceptAndChargeFamily('fixture-family', slug),
  noCharge: (actions, slug) => actions.acceptFamilyOnly('fixture-family', slug),
  offline: (actions, slug) => actions.acceptFamilyOffline('fixture-family', slug, { paymentMethod: 'Zelle' }),
};

for (const [mode, run] of Object.entries(modes)) {
  test(`${mode}: exact term calendar is a MIME attachment and there is one normal acceptance`, async () => {
    const { actions, log, registrations } = fixture();
    const result = await run(actions, 'hebrew-adventure');
    assert.equal(result.success, true);
    assert.equal(registrations[0].status, 'accepted');
    assert.deepEqual(log.downloads, [['hebrew-adventure-mail-assets', `${term}/hebrew-adventure-calendar.jpg`]]);
    assert.equal(log.mail.length, 1);
    assert.deepEqual(log.mail[0].attachments, [{ filename: `Hebrew Adventure Calendar ${term}.jpg`, content: jpeg.toString('base64'), contentType: 'image/jpeg' }]);
    assert.equal(log.mail[0].to, 'parent@example.invalid');
    assert.match(log.mail[0].html, /Please see the attached Hebrew Adventure calendar/);
    assert.doesNotMatch(log.mail[0].html, /access code/i);
    if (mode === 'noCharge' && process.env.WELCOME_FIXTURE_PREVIEW) {
      // Remove remote decorative image URL from the render-only fixture.
      writeFileSync(process.env.WELCOME_FIXTURE_PREVIEW, log.mail[0].html.replace(/<img\b[^>]*>/g, ''));
    }
  });

  test(`${mode}: missing calendar withholds mail, preserves the result, and does not repeat any effects`, async () => {
    const { actions, log, registrations } = fixture({ missing: true });
    const result = await run(actions, 'hebrew-adventure');
    assert.equal(result.success, true);
    assert.match(result.message, /not sent.*do not repeat acceptance or payment/i);
    assert.equal(registrations[0].status, 'accepted');
    assert.equal(log.mail.length, 0);
    const effects = { charges: mode === 'charged' ? 1 : 0, ledger: mode === 'noCharge' ? 0 : 1, status: 1, installments: mode === 'noCharge' ? 1 : 0 };
    const countEffects = () => ({ charges: log.charges.length, ledger: log.writes.filter((v) => v.table === 'payments').length, status: log.writes.filter((v) => v.table === 'program_registrations').length, installments: log.writes.filter((v) => v.table === 'tuition_installments').length });
    assert.deepEqual(countEffects(), effects);
    assert.equal((await run(actions, 'hebrew-adventure')).success, false);
    assert.deepEqual(countEffects(), effects);
    assert.equal(log.mail.length, 0);
  });
}

test('another program uses its original welcome with no calendar lookup or attachment', async () => {
  const { actions, log } = fixture({ missing: true });
  const result = await modes.noCharge(actions, 'achim');
  assert.equal(result.success, true);
  assert.doesNotMatch(result.message, /welcome email/i);
  assert.deepEqual(log.downloads, []);
  assert.equal(log.mail.length, 1);
  assert.equal(log.mail[0].attachments, undefined);
  assert.doesNotMatch(log.mail[0].html, /attached Hebrew Adventure calendar/i);
});

test('no calendar lookup for missing or mixed terms, and no delivery for invalid or unavailable image data', async () => {
  for (const config of [{ incompatibleTerm: true }, { otherTerm: '2027-2028' }, { fileBytes: Buffer.from('not a JPG') }, { fileBytes: Buffer.alloc(2 * 1024 * 1024 + 1) }, { storageThrows: true }]) {
    const { actions, log } = fixture(config);
    const result = await modes.noCharge(actions, 'hebrew-adventure');
    assert.equal(result.success, true);
    assert.match(result.message, /not sent/i);
    assert.equal(log.mail.length, 0);
    if (config.incompatibleTerm || config.otherTerm) assert.equal(log.downloads.length, 0);
  }
});

test('provider rejection is not reported as confirmed delivery or retried', async () => {
  const { actions, log } = fixture({ mailError: true });
  const result = await modes.charged(actions, 'hebrew-adventure');
  assert.equal(result.success, true);
  assert.match(result.message, /not confirmed/i);
  assert.equal(log.mail.length, 1);
  assert.equal(log.charges.length, 1);
});


for (const [mode, run] of Object.entries(modes)) {
  test(`${mode}: absent, ambiguous or unsafe recipient makes no calendar fetch or mail attempt`, async () => {
    for (const parentEmails of [[], [null], [''], ['  '], ['not-an-email'], ['parent@example.invalid,other@example.invalid'], ['parent@example.invalid;other@example.invalid'], ['Parent <parent@example.invalid>'], ['parent@example.invalid\r\nBcc: other@example.invalid'], ['first@example.invalid', 'second@example.invalid']]) {
      const { actions, log, registrations } = fixture({ parentEmails });
      const result = await run(actions, 'hebrew-adventure');
      assert.equal(result.success, true);
      assert.equal(registrations[0].status, 'accepted');
      assert.equal(log.mail.length, 0, 'must not call the provider when no single safe recipient is available');
      assert.equal(log.downloads.length, 0);
      assert.match(result.message, /not sent.*primary.*email.*do not repeat/i);
    }
  });

  test(`${mode}: welcome goes only to the accepted family's primary address`, async () => {
    const { actions, log } = fixture({ parentEmails: ['parent+child@example.invalid'] });
    const result = await run(actions, 'hebrew-adventure');
    assert.equal(result.success, true);
    assert.deepEqual(log.parentLookups, [{ family_id: 'fixture-family', is_primary_contact: true }]);
    assert.equal(log.mail.length, 1);
    assert.equal(log.mail[0].to, 'parent+child@example.invalid');
    assert.equal(log.mail[0].cc, undefined);
    assert.equal(log.mail[0].bcc, undefined);
    assert.equal(log.mail[0].attachments.length, 1);
  });

  test(`${mode}: already-accepted family is never mailed, even when requested again`, async () => {
    const { actions, log } = fixture({ alreadyAccepted: true });
    assert.deepEqual(log, { mail: [], downloads: [], charges: [], writes: [], parentLookups: [] });
    const result = await run(actions, 'hebrew-adventure');
    assert.equal(result.success, false);
    assert.equal(log.mail.length, 0);
    assert.equal(log.downloads.length, 0);
    assert.equal(log.charges.length, 0);
    assert.equal(log.writes.length, 0);
  });
}
