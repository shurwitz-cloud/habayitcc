export const METHODS = ['Zelle', 'Cash', 'Check'] as const;
export const CATEGORIES = ['Donation', 'Shabbat Kiddush', 'High Holiday honors donation'] as const;

export const EMPTY_ENTRY = {
  firstName: '', lastName: '', email: '', secondName: '', amount: '', day: '',
  method: '', category: '', memo: '', originalPayerNotes: '', generateReceipt: false, sendEmail: false,
};
export type EntryForm = typeof EMPTY_ENTRY;
export type Entry = Omit<EntryForm, 'method' | 'category'> & {
  method: (typeof METHODS)[number]; category: (typeof CATEGORIES)[number];
};

export function parseEntry(raw: unknown): Entry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  function text(key: string, limit: number) {
    const input = value[key];
    if (typeof input !== 'string' || input.length > limit || /[\u0000-\u001f\u007f<>]/u.test(input)) return null;
    return input.trim();
  }
  const firstName = text('firstName', 80);
  const lastName = text('lastName', 80);
  const email = text('email', 254)?.toLowerCase();
  const secondName = text('secondName', 160);
  const amount = text('amount', 11);
  const day = text('day', 10);
  const memo = text('memo', 200);
  const originalPayerNotes = text('originalPayerNotes', 400);
  const method = METHODS.find((item) => item === value.method);
  const category = CATEGORIES.find((item) => item === value.category);
  if (!firstName || !lastName || !email || secondName == null || !amount || !day || !memo ||
      originalPayerNotes == null || !method || !category) return null;
  if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ||
      !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(paymentTime(day));
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;
  return {
    firstName, lastName, email, secondName, amount: Number(amount).toFixed(2), day, method, category, memo,
    originalPayerNotes, generateReceipt: value.generateReceipt === true, sendEmail: value.sendEmail === true,
  };
}

// Noon UTC stays on the entered Eastern calendar day year-round.
export function paymentTime(day: string) { return `${day}T12:00:00.000Z`; }
export function receiptName(entry: Entry) {
  return `${entry.firstName} ${entry.lastName}${entry.secondName ? ` & ${entry.secondName}` : ''}`;
}
