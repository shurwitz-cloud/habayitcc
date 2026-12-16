import {
  canPreviewCompanyZelleReceipt,
  type CompanyZelleReceiptDonation,
} from '@/lib/donations/company-zelle-receipt';

export function CompanyZelleReceiptPreviewLink({
  donation,
}: {
  donation: CompanyZelleReceiptDonation & { id: string };
}) {
  if (!canPreviewCompanyZelleReceipt(donation)) return null;
  return (
    <a
      href={`/api/admin/preview-company-zelle-receipt?id=${encodeURIComponent(donation.id)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-3 inline-block rounded border border-line px-3 py-2 text-sm font-semibold text-navy"
    >
      Preview tax receipt (no email)
    </a>
  );
}
