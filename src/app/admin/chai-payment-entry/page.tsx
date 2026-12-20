import { AdminLoginForm } from '@/components/admin/AdminLoginForm';
import { getAdminRole, requireCapability } from '@/lib/admin/auth';
import { ChaiPaymentForm } from './ChaiPaymentForm';

export const dynamic = 'force-dynamic';
export const metadata = { title:'Existing Chai Partner payment',robots:{index:false,follow:false},referrer:'no-referrer' };

export default async function Page() {
  if (!(await getAdminRole())) return <main className="p-8"><AdminLoginForm title="Finance sign in" description="Sign in to record a payment for an existing Chai Partner." /></main>;
  if (!(await requireCapability('crm_finance'))) return <main className="p-8">Finance administrator permission is required.</main>;
  return <main className="mx-auto max-w-2xl space-y-4 p-8">
    <h1 className="text-2xl font-bold">Existing Chai Partner payment</h1>
    <p>Record money already received. This page extends coverage in HaBayit only. It never changes the partner's rate, subscription, or payment schedule.</p>
    <ChaiPaymentForm />
    <p><a className="underline" href="/admin/donation-finance-entry">Record a one-time donation instead</a></p>
  </main>;
}
