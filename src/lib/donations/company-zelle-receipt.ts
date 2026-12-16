/** The manual form appends these markers after the user-entered memo. */
const MANUAL_ZELLE_MEMO = /(?:^| · )via Zelle(?: · Spouse: [^\r\n]+)?$/;

export interface CompanyZelleReceiptDonation {
  status: string | null;
  donation_type: string | null;
  stripe_payment_intent_id: string | null;
  company?: string | null;
  email: string | null;
  memo: string | null;
  campaign: string | null;
  dedication_name: string | null;
  dedication_type: string | null;
  amount: number | string;
}

/** Deliberately limited to the existing one-time manual company Zelle flow. */
export function canPreviewCompanyZelleReceipt(d: CompanyZelleReceiptDonation): boolean {
  return Boolean(
    d.status === 'succeeded' &&
    d.donation_type === 'One-Time' &&
    d.stripe_payment_intent_id?.startsWith('manual:manual-one_time-zelle-') &&
    d.company?.trim() &&
    d.email?.trim().includes('@') &&
    !d.dedication_name &&
    !d.dedication_type &&
    MANUAL_ZELLE_MEMO.test(d.memo ?? '')
  );
}

export function companyZelleReceiptParams(
  d: CompanyZelleReceiptDonation,
  payment: { paid_at: string | null; payment_method: string | null; amount: number | string }
) {
  if (!canPreviewCompanyZelleReceipt(d) || !payment.paid_at) return null;
  // Legacy manual payments may leave payment_method empty. Only use the
  // fallback when both the stored payment key and memo confirm Zelle.
  const method = payment.payment_method?.trim();
  if (method && method.toLowerCase() !== 'zelle') return null;
  const amount = Number(d.amount);
  const date = new Date(payment.paid_at);
  if (!Number.isFinite(amount) || amount <= 0 || amount !== Number(payment.amount) ||
      !Number.isFinite(date.getTime())) return null;

  return {
    name: d.company!.trim(),
    amount,
    date,
    campaign: d.campaign,
    memo: (d.memo ?? '').replace(MANUAL_ZELLE_MEMO, '').trim(),
    method: 'Zelle',
  };
}
