'use client';
import { useRef, useState, type FormEvent } from 'react';
import { previewChaiPayment, saveChaiPayment, sendChaiPaymentEmail } from './actions';
import { EMPTY, METHODS, type ChaiForm, type ChaiPlan } from './fields';

const message: Record<string,string> = {
  denied:'Finance administrator permission is required.',
  invalid:'Check the email, dollar amounts, payment date, and method.',
  partner_mismatch:'No single active Chai Partner matched this email. No new partner was created.',
  unavailable:'The partner and payment records could not be verified. Do not save.',
  duplicate:'A payment with this amount and date may already be recorded. Do not save a second entry.',
  stale:'The partner or payment history changed since review. Check the current record before saving.',
  unverified:'The save result could not be verified. Do not save again or send an email before checking the record.',
  email_blocked:'Email is blocked. The saved payment, sender, or receipt review could not be verified.',
  email_already_attempted:'A send was already attempted. Check delivery before taking further action.',
  email_unconfirmed:'The email result is unconfirmed. Do not resend before checking the mail provider.',
};
const labels = [
  ['email','Existing Chai Partner email','email',true,254],
  ['amount','Amount received (USD)','text',true,11],
  ['expectedMonthly','Expected monthly rate (USD)','text',true,11],
  ['day','Actual payment date (Eastern time)','date',true,10],
  ['originalPayerNotes','Original payer notes (private)','text',false,400],
] as const;
const fieldStyle='mt-1 block w-full rounded border border-line px-3 py-2';
const buttonStyle='rounded bg-navy px-4 py-2 text-white disabled:opacity-50';
function messageFor(result:{state:string;monthly?:string}) {
  if (result.state==='rate_mismatch') return `The CRM rate is $${result.monthly} per month and differs from the expected rate. Nothing was saved.`;
  if (result.state==='non_whole') return `This payment does not cover 1 to 36 whole months at $${result.monthly} per month. Choose how to allocate it before saving.`;
  return message[result.state];
}
export function ChaiPaymentForm() {
  const [input,setInput]=useState<ChaiForm>(EMPTY);
  const [staged,setStaged]=useState<{plan:ChaiPlan;previewTag:string}|null>(null);
  const [saved,setSaved]=useState<{id:string;plan:ChaiPlan;receipt:string|null;canSend:boolean}|null>(null);
  const [busy,setBusy]=useState(false);
  const [locked,setLocked]=useState(false);
  const [reviewed,setReviewed]=useState(false);
  const [attempted,setAttempted]=useState(false);
  const [notice,setNotice]=useState('');
  const pending=useRef(false);
  const commitStarted=useRef(false);
  const mailStarted=useRef(false);

  function change<K extends keyof ChaiForm>(key:K,value:ChaiForm[K]) {
    setInput(prior=>({...prior,[key]:value}));setStaged(null);setNotice('');
  }
  async function preview(event:FormEvent) {
    event.preventDefault();
    if (pending.current||commitStarted.current) return;
    pending.current=true;setBusy(true);setStaged(null);setNotice('');
    try {
      const result=await previewChaiPayment(input);
      if (result.state==='clear') setStaged(result); else setNotice(messageFor(result));
    } catch {setNotice(message.unavailable);}
    finally {pending.current=false;setBusy(false);}
  }
  async function record() {
    if (!staged||pending.current||commitStarted.current) return;
    pending.current=true;commitStarted.current=true;setBusy(true);setLocked(true);setNotice('');
    try {
      const result=await saveChaiPayment(input,staged.previewTag,true);
      if (result.state==='saved') {
        setSaved(result);
        setNotice(result.plan.generateReceipt&&!result.receipt?'Payment verified, but the receipt link is unavailable. No email was sent.':'Payment and new coverage verified. No email was sent.');
      } else {
        setNotice(messageFor(result));
        if (['stale','invalid','rate_mismatch','non_whole'].includes(result.state)) {
          commitStarted.current=false;setLocked(false);setStaged(null);
        }
      }
    } catch {setNotice(message.unverified);}
    finally {pending.current=false;setBusy(false);}
  }
  async function send() {
    if (!saved?.canSend||pending.current||mailStarted.current||(saved.receipt&&!reviewed)) return;
    pending.current=true;mailStarted.current=true;setAttempted(true);setBusy(true);
    try {
      const result=await sendChaiPaymentEmail(saved.id,true,reviewed);
      setNotice(result.state==='email_accepted'
        ? `The mail provider accepted the message. Check delivery separately.${result.logged?'':' The local status log could not be updated. Do not resend.'}`
        : messageFor(result));
    } catch {setNotice(message.email_unconfirmed);}
    finally {pending.current=false;setBusy(false);}
  }

  return <div className="space-y-4">
    <form onSubmit={preview} className="rounded border border-line bg-white p-5">
      <fieldset className="space-y-3" disabled={busy||locked}>
        {labels.map(([key,label,type,required,maxLength])=><label className="block" key={key}>{label}
          <input type={type} required={required} maxLength={maxLength} className={fieldStyle} value={input[key]}
            inputMode={key==='amount'||key==='expectedMonthly'?'decimal':undefined} onChange={e=>change(key,e.target.value)} />
        </label>)}
        <label className="block">Payment method<select required className={fieldStyle} value={input.method} onChange={e=>change('method',e.target.value)}>
          <option value="">Choose a method</option>{METHODS.map(method=><option key={method}>{method}</option>)}
        </select></label>
        <label className="block"><input className="mr-2" type="checkbox" checked={input.generateReceipt} onChange={e=>change('generateReceipt',e.target.checked)} />Generate a tax receipt link after verification</label>
        <label className="block"><input className="mr-2" type="checkbox" checked={input.sendEmail} onChange={e=>change('sendEmail',e.target.checked)} />Allow a separate email to the payer only</label>
        <button className={buttonStyle} type="submit">Check and preview</button>
      </fieldset>
    </form>
    {staged&&!locked?<section className="space-y-2 rounded border border-line bg-white p-5" aria-label="Chai payment preview">
      <h2 className="font-bold">Review before recording</h2>
      <p>{staged.plan.firstName} {staged.plan.lastName} ({staged.plan.email})</p>
      <p>${staged.plan.amount} · {staged.plan.method} · received {staged.plan.day}</p>
      <p>At the existing ${staged.plan.monthly}/month rate, this adds {staged.plan.months} {staged.plan.months===1?'month':'months'}.</p>
      <p>Currently paid through: {staged.plan.priorThrough??'No successful payment found'}.</p>
      <p>Coverage starts {staged.plan.starts}. New paid-through: <strong>{staged.plan.paidThrough}</strong>.</p>
      <p>No rate change, new subscription, charge, or change to recurring billing.</p>
      <p>{staged.plan.generateReceipt?`Generate a receipt for ${staged.plan.receiptName}.`:'No receipt.'}{' '}{staged.plan.sendEmail?`If sent separately, email goes only to ${staged.plan.email}.`:'No email.'}</p>
      <button className={buttonStyle} disabled={busy} type="button" onClick={()=>void record()}>Record ${staged.plan.amount} and add {staged.plan.months} {staged.plan.months===1?'month':'months'}</button>
    </section>:null}
    {notice?<p role="status">{notice}</p>:null}
    {saved?<section aria-label="Verified Chai payment" className="space-y-3 rounded border border-line bg-white p-5">
      <p>{saved.plan.firstName} {saved.plan.lastName} · ${saved.plan.amount} · {saved.plan.method} · {saved.plan.day}</p>
      <p>Verified paid-through: <strong>{saved.plan.paidThrough}</strong></p>
      <p className="break-all text-sm">Payment ID: {saved.id}</p>
      {saved.receipt?<p><a href={saved.receipt} target="_blank" rel="noopener noreferrer" className="underline">Open the actual tax receipt</a></p>:null}
      {saved.canSend&&!attempted?<>
        {saved.receipt?<label className="block"><input type="checkbox" className="mr-2" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} />I opened the receipt and checked the name, date, amount, memo, and method.</label>:null}
        <button type="button" disabled={busy||(!!saved.receipt&&!reviewed)} className={buttonStyle} onClick={()=>void send()}>Send standard donation email to {saved.plan.email}</button>
      </>:null}
    </section>:null}
  </div>;
}
