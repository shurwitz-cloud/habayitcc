'use server';
import { createHash } from 'node:crypto';
import { requireCapability } from '@/lib/admin/auth';
import { enrichPaymentsForCrm } from '@/lib/admin/crm/enrich-payments';
import { addCalendarMonths, paymentCoversThrough } from '@/lib/donations/payment-coverage';
import { verifyReceiptSearchParams } from '@/lib/donations/receipt-url';
import { getFromEmail } from '@/lib/email/client';
import { buildAbsoluteReceiptUrl, sendDonationReceiptEmailFromRecord } from '@/lib/email/donation-receipt';
import { createAdminClient, isServiceRoleConfigured } from '@/lib/supabase/server';
import type { FormSubmission, Payment } from '@/types/database';
import { readChaiEntry, easternDay, paymentCents, paymentTime, type ChaiEntry, type ChaiPlan } from './fields';

type DB = ReturnType<typeof createAdminClient>;
const CAP = 'crm_finance';
const AUDIT = 'standalone_chai_renewal';
const MAIL = 'standalone_chai_renewal_email';
const LIMIT = 250;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LEDGER = 'id,amount,paid_at,created_at,status,coverage_months,coverage_starts_at,stripe_payment_intent_id';
const PARTNER = 'id,first_name,last_name,email,monthly_amount,status,company,stripe_subscription_id';

function digest(...value: unknown[]) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function uuidFromHash(...parts: string[]) {
  const hex = digest(...parts);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
function recordId(partnerId: string, entry: ChaiEntry) { return uuidFromHash(AUDIT, partnerId, entry.day, entry.amount); }
function receiptOf(plan: ChaiPlan) {
  // Explicit memo and signed actual date avoid the legacy Chai campaign's
  // name/amount lookup, which can return the date of an older equal payment.
  const href = buildAbsoluteReceiptUrl({ name: plan.receiptName, amount: Number(plan.amount),
    date: new Date(paymentTime(plan.day)), memo: 'Chai Partner', method: plan.method });
  const url = new URL(href);
  return url.pathname === '/receipt' && verifyReceiptSearchParams(Object.fromEntries(url.searchParams)) ? href : null;
}

async function inspect(db: DB, entry: ChaiEntry) {
  const mask = entry.email.replace(/_/g,'\\_');
  const partners = await db.from('chai_partners').select(PARTNER).ilike('email',mask).limit(2);
  if (partners.error || !partners.data) return { state: 'unavailable' } as const;
  if (partners.data.length !== 1 || partners.data[0].status !== 'active' || partners.data[0].email.toLowerCase() !== entry.email) {
    return { state: 'partner_mismatch' } as const;
  }
  const partner = partners.data[0];
  if (!partner.first_name?.trim() || !partner.last_name?.trim() || /[<>\u0000-\u001f]/u.test(`${partner.first_name}${partner.last_name}${partner.company ?? ''}`)) {
    return { state: 'partner_mismatch' } as const;
  }
  const rateCents = paymentCents(partner.monthly_amount);
  if (!Number.isSafeInteger(rateCents) || rateCents <= 0) return { state: 'unavailable' } as const;
  const monthly = (rateCents / 100).toFixed(2);
  if (rateCents !== paymentCents(entry.expectedMonthly)) return { state: 'rate_mismatch', monthly } as const;
  const cents = paymentCents(entry.amount);
  const months = cents / rateCents;
  if (!Number.isInteger(months) || months < 1 || months > 36) return { state: 'non_whole', monthly } as const;
  const [ledger, forms, gifts] = await Promise.all([
    db.from('payments').select(LEDGER).eq('source_type','chai_partner').eq('source_id',partner.id).order('id').limit(LIMIT+1),
    db.from('form_submissions').select('form_type,payload').eq('source_id',partner.id).eq('form_type','chai_partner').order('created_at',{ascending:false}).limit(LIMIT+1),
    db.from('donations').select('id,created_at').ilike('email',mask).eq('amount',Number(entry.amount)).limit(LIMIT+1),
  ]);
  if ([ledger,forms,gifts].some((q)=>q.error || !q.data || q.data.length>LIMIT) || !ledger.data || !forms.data || !gifts.data) return { state: 'unavailable' } as const;
  const id = recordId(partner.id,entry);
  if (ledger.data.some((p)=>p.id===id || (paymentCents(p.amount)===cents && easternDay(p.paid_at ?? p.created_at)===entry.day)) ||
      gifts.data.some((g)=>easternDay(g.created_at)===entry.day)) return { state:'duplicate' } as const;
  if (gifts.data.length) {
    const paid = await db.from('payments').select('paid_at,created_at').eq('source_type','donation').in('source_id',gifts.data.map(g=>g.id))
      .eq('amount',Number(entry.amount)).limit(LIMIT+1);
    if (paid.error || !paid.data || paid.data.length>LIMIT) return { state:'unavailable' } as const;
    if (paid.data.some(p=>easternDay(p.paid_at ?? p.created_at)===entry.day)) return { state:'duplicate' } as const;
  }
  const completed = enrichPaymentsForCrm(ledger.data.filter(p=>p.status==='succeeded') as Payment[],forms.data as FormSubmission[]);
  const prior = completed.map(p=>easternDay(paymentCoversThrough(p)));
  if (prior.some(x=>!x)) return { state:'unavailable' } as const;
  const priorThrough = prior.filter((p): p is string=>!!p).sort().at(-1) ?? null;
  const starts = priorThrough && priorThrough > entry.day ? priorThrough : entry.day;
  const paidThrough = easternDay(addCalendarMonths(paymentTime(starts),months));
  if (!paidThrough) return { state:'unavailable' } as const;
  const plan: ChaiPlan = {
    firstName:partner.first_name,lastName:partner.last_name,email:entry.email,amount:entry.amount,monthly,day:entry.day,
    months,starts,priorThrough,paidThrough,method:entry.method,receiptName:partner.company?.trim() || `${partner.first_name} ${partner.last_name}`,
    generateReceipt:entry.generateReceipt,sendEmail:entry.sendEmail,
  };
  return { state:'clear', id, plan, partner, ledger:ledger.data,
    previewTag:digest(entry,plan,partner,ledger.data) } as const;
}

async function readSaved(db: DB, id: string) {
  const [audit,payment] = await Promise.all([
    db.from('form_submissions').select('source_id,email,payload').eq('form_type',AUDIT).eq('source_id',id).limit(2),
    db.from('payments').select(`${LEDGER},source_id,source_type,payment_method`).eq('id',id).maybeSingle(),
  ]);
  if (audit.error || payment.error || audit.data?.length !== 1 || !payment.data) return null;
  const a = audit.data[0];
  const data = a.payload as { form?: unknown; plan?: ChaiPlan; partnerId?: string; processor?: string | null };
  const entry = readChaiEntry(data?.form);
  const plan = data?.plan;
  const p = payment.data as Payment;
  if (!entry || !plan || !data.partnerId || recordId(data.partnerId,entry)!==id || p.source_id!==data.partnerId || p.source_type!=='chai_partner' ||
      a.email!==entry.email || plan.email!==entry.email || plan.day!==entry.day || plan.method!==entry.method || plan.amount!==entry.amount ||
      plan.generateReceipt!==entry.generateReceipt || plan.sendEmail!==entry.sendEmail ||
      p.status!=='succeeded' || p.stripe_payment_intent_id!==`manual-chai-renewal-${entry.method.toLowerCase()}-${id}` ||
      p.payment_method!==entry.method || paymentCents(p.amount)!==paymentCents(entry.amount) ||
      p.coverage_months!==plan.months || !p.paid_at || new Date(p.paid_at).toISOString()!==paymentTime(entry.day) ||
      !p.coverage_starts_at || new Date(p.coverage_starts_at).toISOString()!==paymentTime(plan.starts) ||
      easternDay(paymentCoversThrough(p))!==plan.paidThrough) return null;
  const companyOrPerson = (r: { company?: string | null; first_name:string; last_name:string }) => r.company?.trim() || `${r.first_name} ${r.last_name}`;
  const partner = await db.from('chai_partners').select(PARTNER).eq('id',data.partnerId).maybeSingle();
  const row = partner.data;
  if (partner.error || !row || row.status!=='active' || row.email.toLowerCase()!==entry.email ||
      row.first_name!==plan.firstName || row.last_name!==plan.lastName || companyOrPerson(row)!==plan.receiptName ||
      row.stripe_subscription_id!==data.processor || paymentCents(row.monthly_amount)!==paymentCents(plan.monthly)) return null;
  return plan;
}

export async function previewChaiPayment(raw: unknown) {
  if (!(await requireCapability(CAP))) return { state:'denied' } as const;
  const entry = readChaiEntry(raw);
  if (!entry) return { state:'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state:'unavailable' } as const;
  try {
    const result = await inspect(createAdminClient(),entry);
    return result.state==='clear' ? { state:'clear',plan:result.plan,previewTag:result.previewTag } as const : result;
  } catch { return { state:'unavailable' } as const; }
}

export async function saveChaiPayment(raw: unknown, previewTag: string, confirm: boolean) {
  if (!(await requireCapability(CAP))) return { state:'denied' } as const;
  const entry = readChaiEntry(raw);
  if (!entry || confirm!==true || typeof previewTag!=='string' || !/^[0-9a-f]{64}$/.test(previewTag)) return { state:'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state:'unavailable' } as const;
  if (entry.generateReceipt && !(process.env.RECEIPT_SIGNING_SECRET?.trim() || process.env.ADMIN_SECRET?.trim())) return { state:'unavailable' } as const;
  try {
    const db = createAdminClient();
    const result = await inspect(db,entry);
    if (result.state!=='clear') return result;
    if (result.previewTag!==previewTag) return { state:'stale' } as const;
    const { id, plan, partner, ledger } = result;
    const written = await db.rpc('record_standalone_chai_renewal',{
      p_id:id,p_partner_id:partner.id,p_email:entry.email,p_monthly:Number(plan.monthly),p_amount:Number(plan.amount),
      p_paid_at:paymentTime(entry.day),p_method:entry.method,p_months:plan.months,p_starts_at:paymentTime(plan.starts),
      p_expected_ledger:ledger,p_expected_partner:partner,p_audit:{ form:entry,plan,partnerId:partner.id,processor:partner.stripe_subscription_id },
    });
    if (written.error) return { state:'unverified' } as const;
    if (written.data==='stale') return { state:'stale' } as const;
    if (written.data==='duplicate') return { state:'duplicate' } as const;
    if (written.data==='invalid') return { state:'invalid' } as const;
    if (written.data!=='saved') return { state:'unverified' } as const;
    const saved = await readSaved(db,id);
    if (!saved) return { state:'unverified' } as const;
    let receipt: string | null = null;
    if (saved.generateReceipt) { try { receipt = receiptOf(saved); } catch { /* Never auto-email. */ } }
    return { state:'saved',id,plan:saved,receipt,canSend:saved.sendEmail&&(!saved.generateReceipt||!!receipt) } as const;
  } catch { return { state:'unverified' } as const; }
}

export async function sendChaiPaymentEmail(id: string, confirm: boolean, receiptReviewed: boolean) {
  if (!(await requireCapability(CAP))) return { state:'denied' } as const;
  if (typeof id!=='string' || !UUID.test(id) || confirm!==true) return { state:'invalid' } as const;
  if (!isServiceRoleConfigured()) return { state:'unavailable' } as const;
  try {
    const db = createAdminClient();
    const plan = await readSaved(db,id);
    if (!plan?.sendEmail || (plan.generateReceipt&&(receiptReviewed!==true||!receiptOf(plan))) ||
        getFromEmail().trim().toLowerCase()!=='info@habayitcc.org') return { state:'email_blocked' } as const;
    const mailId=uuidFromHash(MAIL,id);
    const claim=await db.from('form_submissions').insert({id:mailId,form_type:MAIL,source_id:id,email:plan.email,payload:{state:'attempted'}});
    if (claim.error) return { state:claim.error.code==='23505'?'email_already_attempted':'email_unconfirmed' } as const;
    const sent=await sendDonationReceiptEmailFromRecord({email:plan.email,firstName:plan.firstName,lastName:plan.lastName,
      receiptName:plan.receiptName,amountDollars:Number(plan.amount),paidAt:paymentTime(plan.day),method:plan.method,
      memo:'Chai Partner',donationType:'One-Time',includeReceiptLink:plan.generateReceipt});
    if (!sent) return {state:'email_unconfirmed'} as const;
    const logged=await db.from('form_submissions').update({payload:{state:'accepted'}}).eq('id',mailId).eq('form_type',MAIL);
    return {state:'email_accepted',logged:!logged.error} as const;
  } catch { return {state:'email_unconfirmed'} as const; }
}
