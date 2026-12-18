'use client';

import { useRef, useState, type FormEvent } from 'react';
import { formatCoupleNames } from '@/lib/donations/couple-names';
import { addCalendarMonths } from '@/lib/donations/payment-coverage';
import { formatReceiptDateLong } from '@/lib/donations/receipt-date';
import { inspectChaiTenMonthPayment } from './actions';

const empty = { firstName: '', lastName: '', email: '', spouseFirstName: '', spouseLastName: '', day: '', generateReceipt: false };
type Input = typeof empty;
const stateText = {
  denied: 'Finance administrator permission is required.',
  invalid: 'Enter a valid payer email and payment date.',
  unavailable: 'Could not verify the records. Do not save or retry yet.',
  possible_duplicate: 'A partner or same-day $1,500 payment may already exist. No new entry should be made until checked.',
  verified: 'The exact active, non-recurring partner and $1,500 Zelle payment are already recorded. Do not add another payment.',
  clear: 'No existing partner or matching same-day donation was found for this payer email.',
};

export function ChaiFinanceTenMonthForm() {
  const [input, setInput] = useState<Input>(empty);
  const [preview, setPreview] = useState<Input | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [completed, setCompleted] = useState(false);
  const [code, setCode] = useState('');
  const [receipt, setReceipt] = useState('');
  const locked = useRef(false);
  const fieldStyle = 'mt-1 block w-full rounded border border-line px-3 py-2';

  async function check(e: FormEvent) {
    e.preventDefault();
    setPreview(null);
    setNotice('');
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const candidate = { ...input, firstName: input.firstName.trim(), lastName: input.lastName.trim(), email: input.email.trim(), spouseFirstName: input.spouseFirstName.trim(), spouseLastName: input.spouseLastName.trim() };
      if (!candidate.firstName || !candidate.lastName || (candidate.spouseLastName && !candidate.spouseFirstName)) {
        setNotice('Enter the payer’s first and last names and the spouse’s first name if using a spouse last name.');
        return;
      }
      const result = await inspectChaiTenMonthPayment(candidate.email, candidate.day);
      setNotice(stateText[result.state]);
      if (result.state === 'clear' && !completed) setPreview(candidate);
    } catch {
      setNotice(stateText.unavailable);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function save(candidate: Input) {
    if (locked.current || completed) return;
    locked.current = true;
    setBusy(true);
    setPreview(null);
    try {
      const check = await inspectChaiTenMonthPayment(candidate.email, candidate.day);
      if (check.state !== 'clear') { setNotice(stateText[check.state]); return; }
      setCompleted(true); // Disable repeat attempts even after an ambiguous response.
      const response = await fetch('/api/admin/manual-entry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirm: true, kind: 'chai_partner', paymentMethod: 'Zelle', amount: 1500,
          paidUpfront: false, coverageMonths: 10, recordChaiZelleTenMonths: true,
          paidAt: `${candidate.day}T12:00:00.000Z`,
          firstName: candidate.firstName, lastName: candidate.lastName, email: candidate.email,
          spouseFirstName: candidate.spouseFirstName, spouseLastName: candidate.spouseLastName,
          sendEmail: false, includeReceiptLink: false, alsoEmailSpouse: false,
          generateReceipt: candidate.generateReceipt,
        }),
      });
      const data = await response.json() as { accessCode?: string; receiptUrl?: string | null; emailed?: boolean; ok?: boolean };
      const readback = await inspectChaiTenMonthPayment(candidate.email, candidate.day, data.accessCode);
      if (!response.ok || !data.ok || data.emailed || readback.state !== 'verified' || !readback.codeMatches || !data.accessCode) {
        setNotice(`Do not retry or send. Readback: ${stateText[readback.state]}`);
        return;
      }
      setCode(data.accessCode);
      if (data.receiptUrl) setReceipt(data.receiptUrl);
      setNotice(candidate.generateReceipt && !data.receiptUrl
        ? 'Payment and code verified. The receipt link was not returned; do not resave or send.'
        : 'Payment and member code verified. No email sent.');
    } catch {
      setNotice('Save status may be unknown. Use Check entry to verify the record; do not retry or send.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    <form className="space-y-3 rounded border border-line bg-white p-5" onSubmit={check}>
      {([
        ['firstName', 'Payer first name'], ['lastName', 'Payer last name'], ['email', 'Payer email'],
        ['spouseFirstName', 'Second name on receipt (first name, optional)'], ['spouseLastName', 'Second name on receipt (only if last name differs)'],
        ['day', 'Zelle payment date (Eastern time)'],
      ] as const).map(([key, label]) => <label key={key} className="block">{label}
        <input className={fieldStyle} value={input[key]} autoComplete="off" disabled={busy || completed}
          type={key === 'email' ? 'email' : key === 'day' ? 'date' : 'text'}
          required={key !== 'spouseFirstName' && key !== 'spouseLastName'}
          onChange={(e) => { setInput({ ...input, [key]: e.target.value }); setPreview(null); }} />
      </label>)}
      <label className="block"><input type="checkbox" className="mr-2" checked={input.generateReceipt} disabled={busy || completed}
        onChange={(e) => { setInput({ ...input, generateReceipt: e.target.checked }); setPreview(null); }} />Generate a signed receipt link after save (no email).</label>
      <button disabled={busy} className="rounded bg-navy px-4 py-2 text-white" type="submit">{completed ? 'Check entry' : 'Check and preview'}</button>
    </form>
    {notice ? <p role="status">{notice}</p> : null}
    {preview ? <section className="space-y-2 rounded border border-line bg-white p-5">
      <h2 className="font-bold">Review before recording</h2>
      <p>Payer: {preview.firstName} {preview.lastName} ({preview.email})</p>
      <p>Receipt name: {formatCoupleNames(preview).receiptName}</p>
      <p>{preview.day} · Zelle · $1,500.00 received</p>
      <p>10 months, shown internally as paid through {formatReceiptDateLong(addCalendarMonths(`${preview.day}T12:00:00.000Z`, 10))}. Nominal rate $150/month; no recurring charge.</p>
      <p>{preview.generateReceipt ? 'Generate a receipt link.' : 'Do not generate a receipt link.'} No email will be sent.</p>
      <button type="button" disabled={busy} className="rounded bg-navy px-4 py-2 text-white" onClick={() => void save(preview)}>Record $1,500 for 10 months</button>
    </section> : null}
    {code ? <p>Verified member code: <strong>{code}</strong></p> : null}
    {receipt ? <p><a href={receipt} target="_blank" rel="noreferrer" className="underline">Open the signed receipt to verify it</a></p> : null}
  </div>;
}
