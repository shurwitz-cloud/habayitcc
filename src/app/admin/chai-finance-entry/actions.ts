'use server';

import { requireCapability } from '@/lib/admin/auth';
import { formatReceiptDate } from '@/lib/donations/receipt-date';
import { createAdminClient } from '@/lib/supabase/server';

export async function inspectChaiTenMonthPayment(emailInput: string, day: string, code?: string) {
  if (!(await requireCapability('crm_finance'))) return { state: 'denied' } as const;
  const email = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
  if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return { state: 'invalid' } as const;
  }
  const target = new Date(`${day}T12:00:00.000Z`);
  if (!Number.isFinite(target.getTime()) || target.toISOString().slice(0,10) !== day) return { state: 'invalid' } as const;

  try {
    const db = createAdminClient();
    const mask = email.replace(/_/g, '\\_');
    const [partners, gifts] = await Promise.all([
      db.from('chai_partners').select('id, status, monthly_amount, access_code, stripe_subscription_id').ilike('email', mask).limit(2),
      db.from('donations').select('id, created_at, status').ilike('email', mask).eq('amount', 1500).limit(101),
    ]);
    if (partners.error || gifts.error || (gifts.data ?? []).length > 100) return { state: 'unavailable' } as const;
    const existing = partners.data ?? [];
    if (existing.length > 1) return { state: 'possible_duplicate' } as const;
    const giftIds = (gifts.data ?? []).map((g) => g.id);
    const dayLabel = formatReceiptDate(target);
    const onDay = (raw: string | null) => {
      const d = raw ? new Date(raw) : null;
      return Boolean(d && Number.isFinite(d.getTime()) && formatReceiptDate(d) === dayLabel);
    };
    if ((gifts.data ?? []).some((g) => g.status === 'succeeded' && onDay(g.created_at))) return { state: 'possible_duplicate' } as const;
    if (giftIds.length > 0) {
      const giftPayments = await db.from('payments').select('paid_at, created_at').eq('source_type', 'donation').in('source_id', giftIds).eq('amount', 1500).eq('status', 'succeeded').limit(101);
      if (giftPayments.error || (giftPayments.data ?? []).length > 100) return { state: 'unavailable' } as const;
      if ((giftPayments.data ?? []).some((p) => onDay(p.paid_at ?? p.created_at))) return { state: 'possible_duplicate' } as const;
    }
    const partner = existing[0];
    if (!partner) return { state: 'clear' } as const;
    const ledger = await db.from('payments').select('amount, payment_method, coverage_months, paid_at, status')
      .eq('source_type', 'chai_partner').eq('source_id', partner.id)
      .eq('stripe_payment_intent_id', `zeffy:manual-chai-zelle-1500-ten:${email}`).limit(2);
    if (ledger.error) return { state: 'unavailable' } as const;
    const payment = (ledger.data ?? [])[0];
    if ((ledger.data ?? []).length === 1 && payment && Number(payment.amount) === 1500 && payment.status === 'succeeded' &&
      payment.payment_method === 'Zelle' && payment.coverage_months === 10 && onDay(payment.paid_at) &&
      partner.status === 'active' && Number(partner.monthly_amount) === 150 && !partner.stripe_subscription_id && partner.access_code) {
      return { state: 'verified', codeMatches: typeof code === 'string' && code === partner.access_code } as const;
    }
    return { state: 'possible_duplicate' } as const;
  } catch {
    return { state: 'unavailable' } as const;
  }
}
