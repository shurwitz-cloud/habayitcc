'use server';

import { createHash } from 'node:crypto';
import { requireCapability } from '@/lib/admin/auth';
import { formatReceiptDate } from '@/lib/donations/receipt-date';
import { verifyReceiptSearchParams } from '@/lib/donations/receipt-url';
import { getFromEmail } from '@/lib/email/client';
import { buildAbsoluteReceiptUrl, sendDonationReceiptEmailFromRecord } from '@/lib/email/donation-receipt';
import { createAdminClient, isServiceRoleConfigured } from '@/lib/supabase/server';
import { parseEntry, paymentTime, receiptName, type Entry } from './fields';

type DB = ReturnType<typeof createAdminClient>;
const AUDIT = 'standalone_donation';
const MAIL = 'standalone_donation_email';
const LIMIT = 250;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Deterministic per payer email, date and cents. The donations primary key stops
// simultaneous submissions from this page even if both read checks were clear.
function entryId(scope: string, parts: string[]) {
  const hex = createHash('sha256').update(JSON.stringify([scope, ...parts])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function ids(entry: Entry) {
  const donation = entryId(AUDIT, [entry.email, entry.day, entry.amount]);
  return { donation, audit: entryId('audit', [donation]), mail: entryId('mail', [donation]) };
}
function sameName(left: string, right: string) {
  return left.trim().normalize('NFC').toLowerCase() === right.trim().normalize('NFC').toLowerCase();
}
function onDay(raw: string | null, day: string) {
  if (!raw) return false;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) && formatReceiptDate(date) === formatReceiptDate(new Date(paymentTime(day)));
}
function storedMemo(entry: Entry) { return `${entry.memo} · via ${entry.method}`; }
function campaign(entry: Entry) { return entry.category === 'Donation' ? null : entry.category; }
function key(entry: Entry) { return `manual:manual-one_time-${entry.method.toLowerCase()}-${ids(entry).donation}`; }

async function contactFor(db: DB, entry: Entry) {
  // ILIKE is case-insensitive, and underscore in a real address is literal.
  const { data, error } = await db.from('contacts').select('id,first_name,last_name,email')
    .ilike('email', entry.email.replace(/_/g, '\\_')).limit(2);
  if (error || !Array.isArray(data)) return { state: 'unavailable' } as const;
  if (data.length > 1 || data.some((row) => row.email?.toLowerCase() !== entry.email ||
    !sameName(row.first_name, entry.firstName) || !sameName(row.last_name, entry.lastName))) {
    return { state: 'contact_mismatch' } as const;
  }
  return { state: 'clear', id: data[0]?.id ?? null } as const;
}

async function check(db: DB, entry: Entry) {
  const [contact, gifts] = await Promise.all([
    contactFor(db, entry),
    db.from('donations').select('id,created_at,status').ilike('email', entry.email.replace(/_/g, '\\_'))
      .eq('amount', Number(entry.amount)).limit(LIMIT + 1),
  ]);
  if (contact.state !== 'clear') return contact;
  if (gifts.error || !gifts.data || gifts.data.length > LIMIT) return { state: 'unavailable' } as const;
  if (gifts.data.some((gift) => gift.id === ids(entry).donation || onDay(gift.created_at, entry.day))) {
    return { state: 'possible_duplicate' } as const;
  }
  if (gifts.data.length > 0) {
    const ledger = await db.from('payments').select('paid_at,created_at').eq('source_type', 'donation')
      .in('source_id', gifts.data.map((gift) => gift.id)).eq('amount', Number(entry.amount)).limit(LIMIT + 1);
    if (ledger.error || !ledger.data || ledger.data.length > LIMIT) return { state: 'unavailable' } as const;
    if (ledger.data.some((payment) => onDay(payment.paid_at ?? payment.created_at, entry.day))) {
      return { state: 'possible_duplicate' } as const;
    }
  }
  return { state: 'clear', existingContact: !!contact.id, contactId: contact.id } as const;
}

async function verified(db: DB, id: string) {
  const audit = await db.from('form_submissions').select('source_id,email,payload')
    .eq('source_id', id).eq('form_type', AUDIT).limit(2);
  if (audit.error || audit.data?.length !== 1) return null;
  const record = audit.data[0];
  const entry = parseEntry(record.payload);
  const contactId = record.payload?.contactId as unknown;
  if (!entry || ids(entry).donation !== id || record.email !== entry.email || typeof contactId !== 'string') return null;
  const [contact, gift, ledger] = await Promise.all([
    contactFor(db, entry),
    db.from('donations').select('first_name,last_name,email,amount,memo,campaign,created_at,status,donation_type,stripe_payment_intent_id')
      .eq('id', id).maybeSingle(),
    db.from('payments').select('amount,payment_method,paid_at,status,stripe_payment_intent_id')
      .eq('source_type', 'donation').eq('source_id', id).limit(2),
  ]);
  const g = gift.data;
  const p = ledger.data?.[0];
  if (contact.state !== 'clear' || contact.id !== contactId || gift.error || ledger.error || !g || !p || ledger.data?.length !== 1 ||
      g.first_name !== entry.firstName || g.last_name !== entry.lastName || g.email !== entry.email ||
      Number(g.amount) !== Number(entry.amount) || Number(p.amount) !== Number(entry.amount) ||
      g.memo !== storedMemo(entry) || g.campaign !== campaign(entry) || !onDay(g.created_at, entry.day) || !onDay(p.paid_at, entry.day) ||
      g.status !== 'succeeded' || p.status !== 'succeeded' || g.donation_type !== 'One-Time' ||
      p.payment_method !== entry.method || g.stripe_payment_intent_id !== key(entry) || p.stripe_payment_intent_id !== key(entry)) return null;
  return entry;
}

function signedReceipt(entry: Entry) {
  const href = buildAbsoluteReceiptUrl({ name: receiptName(entry), amount: Number(entry.amount),
    date: new Date(paymentTime(entry.day)), memo: entry.memo, method: entry.method });
  const url = new URL(href);
  const params = Object.fromEntries(url.searchParams.entries());
  return url.pathname === '/receipt' && verifyReceiptSearchParams(params) ? href : null;
}

export async function previewOneTimeDonation(raw: unknown) {
  if (!(await requireCapability('crm_finance'))) return { state: 'denied' } as const;
  const entry = parseEntry(raw);
  if (!entry) return { state: 'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state: 'unavailable' } as const;
  try {
    const result = await check(createAdminClient(), entry);
    // Never expose contact IDs or prior donors' data to the form.
    return result.state === 'clear' ? { state: 'clear', entry, existingContact: result.existingContact } as const : { state: result.state } as const;
  } catch { return { state: 'unavailable' } as const; }
}

export async function saveOneTimeDonation(raw: unknown, confirm: boolean) {
  if (!(await requireCapability('crm_finance'))) return { state: 'denied' } as const;
  const entry = parseEntry(raw);
  if (!entry || confirm !== true) return { state: 'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state: 'unavailable' } as const;
  if (entry.generateReceipt && !(process.env.RECEIPT_SIGNING_SECRET?.trim() || process.env.ADMIN_SECRET?.trim())) {
    return { state: 'unavailable' } as const;
  }
  const id = ids(entry);
  try {
    const db = createAdminClient();
    const preflight = await check(db, entry);
    if (preflight.state !== 'clear') return { state: preflight.state } as const;
    const amount = Number(entry.amount);
    const paidAt = paymentTime(entry.day);
    const intent = key(entry);
    // No billing provider, old CRM snapshot, mail, sheet sync, or unrelated records.
    const gift = await db.from('donations').insert({ id: id.donation, first_name: entry.firstName,
      last_name: entry.lastName, email: entry.email, amount, memo: storedMemo(entry), campaign: campaign(entry),
      created_at: paidAt, status: 'succeeded', donation_type: 'One-Time', stripe_payment_intent_id: intent });
    if (gift.error) return { state: gift.error.code === '23505' ? 'possible_duplicate' : 'unverified' } as const;
    const payment = await db.from('payments').insert({ source_type: 'donation', source_id: id.donation,
      amount, payment_method: entry.method, paid_at: paidAt, status: 'succeeded', stripe_payment_intent_id: intent });
    if (payment.error) return { state: 'unverified' } as const;
    let contactId = preflight.contactId;
    if (!contactId) {
      const current = await contactFor(db, entry);
      if (current.state !== 'clear') return { state: 'unverified' } as const;
      contactId = current.id;
      if (!contactId) {
        const contact = await db.from('contacts').insert({ id: entryId('contact', [entry.email]),
          first_name: entry.firstName, last_name: entry.lastName, email: entry.email,
          interest: 'Donor', is_resolved: true }).select('id').single();
        if (contact.error && contact.error.code !== '23505') return { state: 'unverified' } as const;
        const reloaded = await contactFor(db, entry);
        if (reloaded.state !== 'clear' || !reloaded.id) return { state: 'unverified' } as const;
        contactId = reloaded.id;
      }
    }
    // Payer notes and optional second receipt name are private audit metadata.
    const audit = await db.from('form_submissions').insert({ id: id.audit, form_type: AUDIT,
      source_id: id.donation, email: entry.email, payload: { ...entry, contactId } });
    if (audit.error) return { state: 'unverified' } as const;
    const saved = await verified(db, id.donation);
    if (!saved) return { state: 'unverified' } as const;
    let receipt: string | null = null;
    if (saved.generateReceipt) {
      try { receipt = signedReceipt(saved); } catch { /* The verified gift stays saved. */ }
    }
    return { state: 'saved', id: id.donation, receipt,
      canSend: saved.sendEmail && (!saved.generateReceipt || !!receipt) } as const;
  } catch { return { state: 'unverified' } as const; }
}

export async function sendOneTimeDonationEmail(id: string, confirm: boolean, receiptReviewed: boolean) {
  if (!(await requireCapability('crm_finance'))) return { state: 'denied' } as const;
  if (typeof id !== 'string' || !uuid.test(id) || confirm !== true) return { state: 'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state: 'unavailable' } as const;
  try {
    const db = createAdminClient();
    const entry = await verified(db, id);
    if (!entry || !entry.sendEmail || (entry.generateReceipt && (receiptReviewed !== true || !signedReceipt(entry)))) {
      return { state: 'email_blocked' } as const;
    }
    const from = getFromEmail().trim().toLowerCase();
    if (from !== 'info@habayitcc.org') return { state: 'email_blocked' } as const;
    // Claim once before contacting the mail provider. An uncertain provider
    // response leaves the claim in place; investigate rather than retry.
    const mailId = ids(entry).mail;
    const claim = await db.from('form_submissions').insert({ id: mailId, form_type: MAIL,
      source_id: id, email: entry.email, payload: { state: 'attempted' } });
    if (claim.error) return { state: claim.error.code === '23505' ? 'email_already_attempted' : 'email_unconfirmed' } as const;
    const accepted = await sendDonationReceiptEmailFromRecord({ email: entry.email,
      firstName: entry.firstName, lastName: entry.lastName, receiptName: receiptName(entry),
      amountDollars: Number(entry.amount), paidAt: paymentTime(entry.day), donationType: 'One-Time',
      memo: entry.memo, method: entry.method, includeReceiptLink: entry.generateReceipt });
    if (!accepted) return { state: 'email_unconfirmed' } as const;
    const logged = await db.from('form_submissions').update({ payload: { state: 'accepted' } }).eq('id', mailId).eq('form_type', MAIL);
    return { state: 'email_accepted', logged: !logged.error } as const;
  } catch { return { state: 'email_unconfirmed' } as const; }
}
