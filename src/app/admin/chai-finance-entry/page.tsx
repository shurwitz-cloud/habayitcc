import { AdminLoginForm } from '@/components/admin/AdminLoginForm';
import { getAdminRole, requireCapability } from '@/lib/admin/auth';
import { ChaiFinanceTenMonthForm } from './ChaiFinanceTenMonthForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Chai finance entry', robots: { index: false, follow: false } };

export default async function Page() {
  if (!(await getAdminRole())) {
    return <main className="p-8"><AdminLoginForm title="Finance sign in" description="Sign in to the standalone Chai finance entry page." /></main>;
  }
  if (!(await requireCapability('crm_finance'))) {
    return <main className="p-8">Finance administrator permission is required.</main>;
  }
  return <main className="mx-auto max-w-2xl p-8">
    <h1 className="mb-3 text-2xl font-bold">Chai finance entry</h1>
    <p className="mb-5">Record a $1,500 Zelle gift covering ten months for a new Chai Partner. Nothing is recorded until you review and save. This page does not open the CRM or send any email.</p>
    <ChaiFinanceTenMonthForm />
  </main>;
}
