import { AdminLoginForm } from '@/components/admin/AdminLoginForm';
import { getAdminRole, requireCapability } from '@/lib/admin/auth';
import { OneTimeDonationForm } from './OneTimeDonationForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'One-time donation entry', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default async function Page() {
  if (!(await getAdminRole())) {
    return <main className="p-8"><AdminLoginForm title="Finance sign in" description="Sign in to record a one-time donation." /></main>;
  }
  if (!(await requireCapability('crm_finance'))) {
    return <main className="p-8">Finance administrator permission is required.</main>;
  }
  return <main className="mx-auto max-w-2xl space-y-4 p-8">
    <h1 className="text-2xl font-bold">One-time donation entry</h1>
    <p>Record a donation already received by Zelle, cash, or check. This page never charges the donor or opens the CRM. Nothing is recorded until you review and save.</p>
    <OneTimeDonationForm />
  </main>;
}
