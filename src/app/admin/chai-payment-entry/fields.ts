import { METHODS, paymentTime } from '../donation-finance-entry/fields';
import { formatReceiptDate } from '@/lib/donations/receipt-date';
export { METHODS, paymentTime };

export const EMPTY = {
  email: '', amount: '', expectedMonthly: '', day: '', method: '', originalPayerNotes: '',
  generateReceipt: false, sendEmail: false,
};
export type ChaiForm = typeof EMPTY;
export type ChaiEntry = Omit<ChaiForm, 'method'> & { method: (typeof METHODS)[number] };
export type ChaiPlan = {
  firstName: string; lastName: string; email: string; amount: string; monthly: string; day: string;
  months: number; starts: string; priorThrough: string | null; paidThrough: string;
  method: ChaiEntry['method']; receiptName: string; generateReceipt: boolean; sendEmail: boolean;
};

function money(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value.trim()) || Number(value) <= 0) return null;
  return Number(value).toFixed(2);
}
export function readChaiEntry(raw: unknown): ChaiEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const email = typeof v.email === 'string' ? v.email.trim().toLowerCase() : '';
  const amount = money(v.amount);
  const expectedMonthly = money(v.expectedMonthly);
  const day = typeof v.day === 'string' ? v.day.trim() : '';
  const method = METHODS.find((m) => m === v.method);
  const notes = typeof v.originalPayerNotes === 'string' ? v.originalPayerNotes : '';
  if (email.length > 254 || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ||
      !amount || !expectedMonthly || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !method || notes.length > 400 || /[\u0000-\u001f\u007f<>]/u.test(notes)) return null;
  const date = new Date(paymentTime(day));
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== day) return null;
  return { email, amount, expectedMonthly, day, method, originalPayerNotes: notes.trim(),
    generateReceipt: v.generateReceipt === true, sendEmail: v.sendEmail === true };
}
export function easternDay(value: string | Date) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const [month, day, year] = formatReceiptDate(date).split('/');
  return `${year}-${month}-${day}`;
}
export function paymentCents(value: number | string) { return Math.round(Number(value) * 100); }
