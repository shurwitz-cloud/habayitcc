'use client';

import { useRef, useState, type FormEvent } from 'react';
import { previewOneTimeDonation, saveOneTimeDonation, sendOneTimeDonationEmail } from './actions';
import { EMPTY_ENTRY, METHODS, CATEGORIES, receiptName, type Entry, type EntryForm } from './fields';

const STATUS: Record<string, string> = {
  denied: 'Finance administrator permission is required.',
  unavailable: 'Could not complete the checks. Nothing new should be submitted until this is checked.',
  invalid: 'Check the required fields, including the amount, email, and calendar date.',
  contact_mismatch: 'This email maps to a different name or more than one contact. No payment was saved.',
  possible_duplicate: 'A matching payment or donation may already be recorded. Do not submit a second entry.',
  unverified: 'The save may have partially completed and could not be verified. Do not save again, email, or issue a receipt.',
  email_blocked: 'The email is blocked. The latest verified record, receipt review, or sending address did not match the required checks.',
  email_already_attempted: 'An email send was already attempted. Check the mail provider before taking any further action.',
  email_unconfirmed: 'The email result could not be confirmed. Do not resend; check the mail provider first.',
};
const LABELS = [
  ['firstName', 'Payer first name', 'text', true, 80], ['lastName', 'Payer last name', 'text', true, 80],
  ['email', 'Payer email', 'email', true, 254], ['secondName', 'Optional second full name on receipt', 'text', false, 160],
  ['amount', 'Amount in USD', 'text', true, 11], ['day', 'Payment date (Eastern time)', 'date', true, 10],
  ['memo', 'Receipt memo', 'text', true, 200],
  ['originalPayerNotes', 'Original payer notes (private, not on the receipt)', 'text', false, 400],
] as const;
const fieldStyle = 'mt-1 block w-full rounded border border-line px-3 py-2';
const buttonStyle = 'rounded bg-navy px-4 py-2 text-white disabled:opacity-50';

export function OneTimeDonationForm() {
  const [input, setInput] = useState<EntryForm>(EMPTY_ENTRY);
  const [preview, setPreview] = useState<{ entry: Entry; existingContact: boolean } | null>(null);
  const [saved, setSaved] = useState<{ id: string; receipt: string | null; canSend: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const saveStarted = useRef(false);
  const sendStarted = useRef(false);

  function setField<K extends keyof EntryForm>(field: K, value: EntryForm[K]) {
    setInput((previous) => ({ ...previous, [field]: value }));
    setPreview(null);
    setNotice('');
  }
  async function check(event: FormEvent) {
    event.preventDefault();
    if (pending.current || saveStarted.current) return;
    setPreview(null);
    setNotice('');
    pending.current = true;
    setBusy(true);
    try {
      const result = await previewOneTimeDonation(input);
      if (result.state === 'clear' && 'entry' in result) setPreview(result);
      else setNotice(STATUS[result.state]);
    } catch { setNotice(STATUS.unavailable); }
    finally { pending.current = false; setBusy(false); }
  }
  async function save(entry: Entry) {
    if (pending.current || saveStarted.current) return;
    pending.current = true;
    saveStarted.current = true;
    setLocked(true);
    setBusy(true);
    setNotice('');
    try {
      const result = await saveOneTimeDonation(entry, true);
      if (result.state === 'saved') {
        setSaved(result);
        setNotice(entry.generateReceipt && !result.receipt
          ? 'Donation verified, but the receipt link is unavailable. Nothing was emailed. Do not save again.'
          : 'Donation and payment verified. Nothing was emailed.');
      } else setNotice(STATUS[result.state]);
    } catch { setNotice(STATUS.unverified); }
    finally { pending.current = false; setBusy(false); }
  }
  async function send() {
    if (pending.current || sendStarted.current || !saved?.canSend || (saved.receipt && !reviewed)) return;
    pending.current = true;
    sendStarted.current = true;
    setAttempted(true);
    setBusy(true);
    try {
      const result = await sendOneTimeDonationEmail(saved.id, true, reviewed);
      setNotice(result.state === 'email_accepted'
        ? `The mail provider accepted the message. Check delivery separately.${result.logged ? '' : ' The local status log could not be updated. Do not resend.'}`
        : STATUS[result.state]);
    } catch { setNotice(STATUS.email_unconfirmed); }
    finally { pending.current = false; setBusy(false); }
  }

  return <div className="space-y-4">
    <form className="space-y-4 rounded border border-line bg-white p-5" onSubmit={check}>
      <fieldset disabled={busy || locked} className="space-y-3">
        {LABELS.map(([key, label, type, required, maxLength]) => <label key={key} className="block">{label}
          <input className={fieldStyle} value={input[key]} type={type} required={required} maxLength={maxLength}
            inputMode={key === 'amount' ? 'decimal' : undefined} onChange={(event) => setField(key, event.target.value)} />
        </label>)}
        <label className="block">Payment method
          <select required className={fieldStyle} value={input.method} onChange={(event) => setField('method', event.target.value)}>
            <option value="">Choose a method</option>{METHODS.map((method) => <option key={method}>{method}</option>)}
          </select>
        </label>
        <label className="block">Donation category (internal)
          <select required className={fieldStyle} value={input.category} onChange={(event) => setField('category', event.target.value)}>
            <option value="">Choose a category</option>{CATEGORIES.map((category) => <option key={category}>{category}</option>)}
          </select>
        </label>
        <label className="block"><input type="checkbox" className="mr-2" checked={input.generateReceipt}
          onChange={(event) => setField('generateReceipt', event.target.checked)} />Generate a tax receipt link after the save is verified</label>
        <label className="block"><input type="checkbox" className="mr-2" checked={input.sendEmail}
          onChange={(event) => setField('sendEmail', event.target.checked)} />Allow a separate send of the standard donation email to the payer only</label>
        <button className={buttonStyle} type="submit">Check and preview</button>
      </fieldset>
    </form>
    {preview && !locked ? <section className="space-y-2 rounded border border-line bg-white p-5" aria-label="Donation preview">
      <h2 className="font-bold">Review before recording</h2>
      <p>Payer: {preview.entry.firstName} {preview.entry.lastName} ({preview.entry.email})</p>
      <p>{preview.existingContact ? 'Use the existing matching contact.' : 'Create a new contact for this payer.'}</p>
      <p>{preview.entry.day} · {preview.entry.method} · ${preview.entry.amount}</p>
      <p>Internal category: {preview.entry.category}</p>
      <p>Receipt: {receiptName(preview.entry)} · {preview.entry.memo}</p>
      {preview.entry.originalPayerNotes ? <p>Private payer notes: {preview.entry.originalPayerNotes}</p> : null}
      <p>{preview.entry.generateReceipt ? 'Generate a receipt link after verification.' : 'No receipt link.'}{' '}
        {preview.entry.sendEmail ? `Email, if sent separately, goes only to ${preview.entry.email}${preview.entry.generateReceipt ? ' with the verified receipt' : ' without a receipt'}.` : 'No email.'}</p>
      <button type="button" disabled={busy} className={buttonStyle} onClick={() => void save(preview.entry)}>Record ${preview.entry.amount} donation</button>
    </section> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {saved && preview ? <section className="space-y-3 rounded border border-line bg-white p-5" aria-label="Verified donation">
      <p>Verified donation: {preview.entry.firstName} {preview.entry.lastName} · {preview.entry.day} · {preview.entry.method} · ${preview.entry.amount}</p>
      <p className="break-all text-sm">Record ID: {saved.id}</p>
      {saved.receipt ? <p><a href={saved.receipt} target="_blank" rel="noopener noreferrer" className="underline">Open the actual tax receipt</a></p> : null}
      {saved.canSend && !attempted ? <>
        {saved.receipt ? <label className="block"><input type="checkbox" className="mr-2" checked={reviewed}
          onChange={(event) => setReviewed(event.target.checked)} />I opened the receipt and checked the name, date, amount, memo, and payment method.</label> : null}
        <button type="button" className={buttonStyle} disabled={busy || (!!saved.receipt && !reviewed)} onClick={() => void send()}>
          Send standard donation email to {preview.entry.email}
        </button>
      </> : null}
    </section> : null}
  </div>;
}
