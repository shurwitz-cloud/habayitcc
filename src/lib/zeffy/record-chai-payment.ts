import { logFormSubmission } from '@/lib/admin/form-log';
import { createAdminClient } from '@/lib/supabase/server';
import { chaiPartnerRow } from '@/lib/google/sheets';
import { sendChaiPartnerWelcomeEmail } from '@/lib/email/chai-partner-welcome';
import {
  buildChaiPartnerReceiptUrl,
  sendDonationReceiptEmailFromRecord,
} from '@/lib/email/donation-receipt';
import { formatCoupleNames } from '@/lib/donations/couple-names';
import type { ParsedZeffyPayment } from './types';
import { ensureCrmContact } from '@/lib/admin/ensure-contact';

function generateAccessCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `HABAYIT-${code}`;
}

function zeffyPaymentKey(paymentId: string): string {
  return `zeffy:${paymentId}`;
}

/** Memo / note keywords that mean the entered amount is the full prepaid gift. */
export function isChaiPaidUpfrontNote(text?: string | null): boolean {
  const t = (text || '').toLowerCase();
  return (
    /\bprepaid\b/.test(t) ||
    /\bupfront\b/.test(t) ||
    /\bpaid\s+up\s*front\b/.test(t) ||
    /\bfull\s+year\b/.test(t) ||
    /\bannual\b/.test(t) ||
    /\bpaid\s+in\s+full\b/.test(t)
  );
}

export function chaiMonthlyFromUpfront(paidAmount: number): number {
  return Math.round((paidAmount / 12) * 100) / 100;
}

export type RecordZeffyOptions = {
  /**
   * Welcome / receipt emails. Default **false** (safe).
   * Live webhook opts in only when shouldSendZeffyWelcomeEmail() is true.
   * Imports must never pass true.
   */
  sendEmails?: boolean;
  /** When sendEmails is true, include tax-receipt button. Default true. */
  includeReceiptLink?: boolean;
  /** Override payment timestamp (e.g. manual late entry). */
  paidAt?: string;
  /** Receipt / ledger method label (Zelle, Zeffy, Cash App, …). */
  paymentMethod?: string;
  spouseFirstName?: string | null;
  spouseLastName?: string | null;
  spouseEmail?: string | null;
  spousePhone?: string | null;
  /**
   * Copy the spouse on the welcome/receipt email. Default true preserves
   * existing callers (public signup). Manual entry passes the admin's
   * explicit "also email spouse" choice; linking a spouse alone never
   * adds them as a recipient.
   */
  emailSpouse?: boolean;
  /**
   * Amount paid is the full prepaid gift (email/receipt show this).
   * CRM `monthly_amount` uses monthlyAmount or paid÷12.
   */
  paidUpfront?: boolean;
  /** Effective monthly rate when paidUpfront (default paid÷12). */
  monthlyAmount?: number;
  /** How many Chai months this payment covers (default 1; 12 when paidUpfront). */
  coverageMonths?: number;
  /** Optional override for tax receipt “Name” line (e.g. business name). */
  receiptName?: string | null;
  /** Company/organization as donor of record; stored on the partner at first entry. */
  company?: string | null;
  /** Existing contact explicitly picked as the payer; wins over email dedupe */
  contactId?: string | null;
  /** Optional admin note (e.g. memo "prepaid"). */
  note?: string | null;
  /** Standalone finance entry: never change an existing partner or omit stored coverage. */
  newPartnerWithExplicitCoverageOnly?: boolean;
};

/**
 * Upsert Chai Partner + payment ledger from a verified Zeffy payment.
 * Idempotent on Zeffy payment id (stored in stripe_payment_intent_id as zeffy:<id>).
 */
export async function recordZeffyChaiPartnerPayment(
  parsed: ParsedZeffyPayment,
  options: RecordZeffyOptions = {}
): Promise<{ ok: boolean; partnerId?: string; accessCode?: string; duplicate?: boolean; receiptName?: string; blocked?: 'existing_partner' | 'coverage_unavailable' }> {
  // Default OFF — never email unless caller explicitly opts in.
  const sendEmails = options.sendEmails === true;
  const includeReceiptLink = options.includeReceiptLink !== false;
  const paidAt = options.paidAt ?? new Date().toISOString();
  const paymentMethodLabel = options.paymentMethod?.trim() || 'Credit Card';
  const spouseFirstName = options.spouseFirstName?.trim() || '';
  const spouseLastName = options.spouseLastName?.trim() || '';
  const spouseEmail = options.spouseEmail?.trim().toLowerCase() || '';
  const spousePhone = options.spousePhone?.trim() || '';
  const emailSpouse = options.emailSpouse !== false;
  const noteText = (options.note ?? '').trim();
  const receiptNameOverride = (options.receiptName ?? '').trim();
  const companyOption = (options.company ?? '').trim() || null;
  const paidUpfront =
    options.paidUpfront === true || isChaiPaidUpfrontNote(noteText);
  const paidAmount = parsed.amountDollars;
  const coverageMonthsRaw = Number(options.coverageMonths);
  const coverageMonths = paidUpfront
    ? 12
    : Number.isFinite(coverageMonthsRaw) && coverageMonthsRaw >= 1
      ? Math.floor(coverageMonthsRaw)
      : 1;
  // Existing partners keep their CRM monthly rate; new multi-month cash/Zelle
  // entries derive monthly as amount ÷ months covered.
  const monthlyAmount = paidUpfront
    ? Number.isFinite(options.monthlyAmount) && Number(options.monthlyAmount) > 0
      ? Number(options.monthlyAmount)
      : chaiMonthlyFromUpfront(paidAmount)
    : Number.isFinite(options.monthlyAmount) && Number(options.monthlyAmount) > 0
      ? Number(options.monthlyAmount)
      : coverageMonths > 1
        ? Math.round((paidAmount / coverageMonths) * 100) / 100
        : paidAmount;
  const coupleNames = formatCoupleNames({
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    spouseFirstName,
    spouseLastName,
  });
  let receiptDisplayName = receiptNameOverride || coupleNames.receiptName;
  const supabase = createAdminClient();
  const paymentKey = zeffyPaymentKey(parsed.paymentId);

  const { data: existingPayment, error: existingPaymentError } = await supabase
    .from('payments')
    .select('id, source_id')
    .eq('stripe_payment_intent_id', paymentKey)
    .maybeSingle();

  if (existingPaymentError && options.newPartnerWithExplicitCoverageOnly) return { ok: false };
  if (existingPayment) {
    return { ok: true, partnerId: existingPayment.source_id, duplicate: true, receiptName: receiptDisplayName };
  }

  const { data: existingPartner, error: existingPartnerError } = await supabase
    .from('chai_partners')
    .select('id, access_code, first_name, last_name, email, monthly_amount, company')
    .eq('email', parsed.email)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (options.newPartnerWithExplicitCoverageOnly) {
    if (existingPartnerError) return { ok: false };
    if (existingPartner) return { ok: false, blocked: 'existing_partner' };
    const { error: coverageError } = await supabase
      .from('payments').select('payment_method, coverage_months').limit(0);
    if (coverageError) return { ok: false, blocked: 'coverage_unavailable' };
  }

  // Renewal receipts keep the partner's stored company as donor of record
  // (partnership started as a company stays a company unless changed later).
  if (!receiptNameOverride) {
    const partnerCompany = (existingPartner?.company ?? '').trim() || companyOption;
    if (partnerCompany) receiptDisplayName = partnerCompany;
  }
  // An explicitly entered company on a later payment is a deliberate change:
  // update the stored donor-of-record so later renewals keep it. Never done
  // silently - only when a company was actually entered for this payment.
  if (
    existingPartner?.id &&
    companyOption &&
    companyOption !== (existingPartner.company ?? '').trim()
  ) {
    const { error: companyError } = await supabase
      .from('chai_partners')
      .update({ company: companyOption })
      .eq('id', existingPartner.id);
    if (companyError) console.error('[recordZeffyChaiPartnerPayment] company update', companyError.message);
  }
  let partnerId = existingPartner?.id;
  let accessCode = existingPartner?.access_code ?? undefined;
  const isNewPartner = !partnerId;

  if (!partnerId) {
    accessCode = generateAccessCode();
    const { data: partner, error: partnerError } = await supabase
      .from('chai_partners')
      .insert({
        first_name: parsed.firstName || 'Member',
        last_name: parsed.lastName || '',
        email: parsed.email,
        company: companyOption,
        phone: parsed.phone || null,
        street_address: parsed.street || null,
        city: parsed.city || null,
        state: parsed.state || null,
        zip: parsed.zip || null,
        monthly_amount: monthlyAmount,
        stripe_customer_id: null,
        stripe_subscription_id: null,
        access_code: accessCode,
        status: 'active',
      })
      .select('id')
      .single();

    if (partnerError || !partner) {
      console.error('[zeffy] chai_partners insert error:', partnerError);
      return { ok: false };
    }
    partnerId = partner.id;
  } else {
    const namePatch: Record<string, unknown> = {
      status: 'active',
      ...(parsed.phone ? { phone: parsed.phone } : {}),
      ...(parsed.street ? { street_address: parsed.street } : {}),
      ...(parsed.city ? { city: parsed.city } : {}),
      ...(parsed.state ? { state: parsed.state } : {}),
      ...(parsed.zip ? { zip: parsed.zip } : {}),
      updated_at: new Date().toISOString(),
    };
    if (monthlyAmount > 0) {
      namePatch.monthly_amount = monthlyAmount;
    }
    // Upgrade placeholder / empty names when Zeffy finally sends a real name
    if (parsed.firstName) {
      const { data: cur } = await supabase
        .from('chai_partners')
        .select('first_name, last_name')
        .eq('id', partnerId)
        .maybeSingle();
      const badFirst = ['', 'friend', 'unknown', 'member'].includes(
        String(cur?.first_name || '').toLowerCase(),
      );
      const badLast = ['', 'partner', 'unknown'].includes(
        String(cur?.last_name || '').toLowerCase(),
      );
      if (badFirst) namePatch.first_name = parsed.firstName;
      if (parsed.lastName && badLast) namePatch.last_name = parsed.lastName;
    }
    await supabase.from('chai_partners').update(namePatch).eq('id', partnerId);
  }

  const paymentRow: Record<string, unknown> = {
    source_type: 'chai_partner',
    source_id: partnerId,
    amount: paidAmount,
    stripe_payment_intent_id: paymentKey,
    stripe_charge_id: null,
    status: 'succeeded',
    paid_at: paidAt,
    payment_method: paymentMethodLabel,
    coverage_months: coverageMonths,
  };

  let { error: paymentError } = await supabase.from('payments').insert(paymentRow);
  if (
    paymentError &&
    !options.newPartnerWithExplicitCoverageOnly &&
    /payment_method|coverage_months|schema cache|column/i.test(paymentError.message)
  ) {
    delete paymentRow.payment_method;
    delete paymentRow.coverage_months;
    ({ error: paymentError } = await supabase.from('payments').insert(paymentRow));
  }

  if (paymentError) {
    console.error('[zeffy] payments insert error:', paymentError);
    return { ok: false };
  }

  const amountNote = paidUpfront
    ? `Paid upfront: $${paidAmount.toFixed(2)}\nCRM monthly: $${monthlyAmount.toFixed(2)}`
    : coverageMonths > 1
      ? `Amount: $${paidAmount.toFixed(2)} · covers ${coverageMonths} months`
      : `Amount: $${paidAmount.toFixed(2)}`;

  await ensureCrmContact({
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    email: parsed.email,
    contactId: options.contactId ?? null,
    phone: parsed.phone,
    interest: 'Chai Partner',
    note: `--- Synced from Zeffy Chai ---\n${amountNote}${
      noteText ? `\nMemo: ${noteText}` : ''
    }${coupleNames.hasSpouse ? `\nSpouse: ${coupleNames.receiptName}` : ''}`,
    createdAt: paidAt,
    isResolved: true,
  });

  if (spouseFirstName && spouseEmail.includes('@')) {
    await ensureCrmContact({
      firstName: spouseFirstName,
      lastName: spouseLastName || parsed.lastName,
      email: spouseEmail,
      phone: spousePhone || null,
      interest: 'Chai Partner',
      note: `--- Spouse of Chai Partner ---\nPartner: ${parsed.firstName} ${parsed.lastName} (${parsed.email})`,
      createdAt: paidAt,
      isResolved: true,
    });
  }

  void logFormSubmission({
    formType: 'chai_partner',
    email: parsed.email,
    sourceId: partnerId,
    payload: {
      provider: 'zeffy',
      type: isNewPartner ? 'signup' : 'renewal',
      zeffyPaymentId: parsed.paymentId,
      amountDollars: paidAmount,
      monthlyAmount,
      paidUpfront,
      coverageMonths,
      paymentMethod: paymentMethodLabel,
      campaignId: parsed.campaignId,
      campaignTitle: parsed.campaignTitle,
      accessCode,
      spouseFirstName: spouseFirstName || undefined,
      spouseLastName: spouseLastName || undefined,
      spouseEmail: spouseEmail || undefined,
    },
  });

  if (isNewPartner && accessCode) {
    await chaiPartnerRow({
      firstName: parsed.firstName,
      lastName: parsed.lastName,
      email: parsed.email,
      phone: parsed.phone,
      street: parsed.street,
      city: parsed.city,
      state: parsed.state,
      zip: parsed.zip,
      monthlyAmount,
      accessCode,
      subscriptionId: `zeffy:${parsed.paymentId}`,
      customerId: '',
    });

    if (sendEmails) {
      try {
        await sendChaiPartnerWelcomeEmail({
          firstName: parsed.firstName,
          lastName: parsed.lastName,
          email: parsed.email,
          phone: parsed.phone,
          monthlyAmount,
          paidUpfront,
          paidAmount,
          accessCode,
          spouseFirstName,
          spouseLastName,
          spouseEmail: emailSpouse ? spouseEmail : undefined,
          receiptUrl: includeReceiptLink
            ? buildChaiPartnerReceiptUrl({
                firstName: parsed.firstName,
                lastName: parsed.lastName,
                amount: paidAmount,
                date: new Date(paidAt),
                method: paymentMethodLabel,
                name: receiptDisplayName,
              })
            : undefined,
        });
      } catch (err) {
        console.error('[zeffy] welcome email failed:', err);
      }
    }
  } else if (sendEmails) {
    try {
      // Payment amount on the receipt; monthly rate for copy (never "$600/month"
      // when they prepaid several months at $150/mo).
      const rateForEmail =
        monthlyAmount > 0
          ? monthlyAmount
          : Number(existingPartner?.monthly_amount) || paidAmount;
      await sendDonationReceiptEmailFromRecord({
        email: parsed.email,
        firstName: parsed.firstName || existingPartner?.first_name || '',
        lastName: parsed.lastName || existingPartner?.last_name || '',
        amountDollars: paidAmount,
        campaign: 'chai-partner',
        donationType: paidUpfront || coverageMonths > 1 ? 'One-Time' : 'Monthly',
        method: paymentMethodLabel,
        paidAt,
        includeReceiptLink,
        spouseFirstName,
        spouseLastName,
        spouseEmail: emailSpouse ? spouseEmail : undefined,
        monthlyAmount: rateForEmail,
        coverageMonths,
      });
    } catch (err) {
      console.error('[zeffy] renewal receipt failed:', err);
    }
  }

  return { ok: true, partnerId, accessCode, receiptName: receiptDisplayName };
}
