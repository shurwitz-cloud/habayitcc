import { NextRequest, NextResponse } from 'next/server';
import { requireCapabilityApi } from '@/lib/admin/guard';
import { buildReceiptUrl } from '@/lib/donations/receipt-url';
import {
  canPreviewCompanyZelleReceipt,
  companyZelleReceiptParams,
} from '@/lib/donations/company-zelle-receipt';
import { createAdminClient, isServiceRoleConfigured } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

function problem(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: PRIVATE_HEADERS });
}

/** Read-only. No calls to entry persistence, email templates, or mail transport. */
export async function GET(req: NextRequest) {
  const denied = await requireCapabilityApi('crm_finance');
  if (denied) {
    for (const [name, value] of Object.entries(PRIVATE_HEADERS)) denied.headers.set(name, value);
    return denied;
  }

  const donationId = req.nextUrl.searchParams.get('id') ?? '';
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(donationId)) {
    return problem('Invalid donation ID.', 400);
  }
  if (!isServiceRoleConfigured()) return problem('Receipt preview is unavailable.', 503);

  const db = createAdminClient();
  const { data: donation, error: donationError } = await db.from('donations')
    .select('status, donation_type, stripe_payment_intent_id, company, email, memo, campaign, dedication_name, dedication_type, amount')
    .eq('id', donationId)
    .maybeSingle();
  if (donationError) return problem('Could not read the saved donation.', 503);
  if (!donation || !canPreviewCompanyZelleReceipt(donation)) {
    return problem('No preview is available for this donation.', 404);
  }

  const { data: payment, error: paymentError } = await db.from('payments')
    .select('paid_at, payment_method, amount')
    .eq('source_type', 'donation')
    .eq('source_id', donationId)
    .eq('stripe_payment_intent_id', donation.stripe_payment_intent_id)
    .eq('status', 'succeeded')
    .maybeSingle();
  if (paymentError) return problem('Could not verify a single matching payment.', 503);
  const params = payment && companyZelleReceiptParams(donation, payment);
  if (!params) return problem('The saved payment does not support a verified receipt preview.', 409);

  const location = buildReceiptUrl(params);
  if (!new URLSearchParams(location.split('?')[1]).has('sig')) {
    return problem('A signed receipt is unavailable.', 503);
  }
  return new Response(null, { status: 303, headers: { ...PRIVATE_HEADERS, Location: location } });
}
