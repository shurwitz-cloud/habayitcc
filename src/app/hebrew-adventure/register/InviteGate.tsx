'use client';

import { useState } from 'react';
import {
  requestHebrewAdventureInviteCode,
  verifyHebrewAdventureInviteCode,
} from './invite-actions';
import { RegistrationForm } from './RegistrationForm';

export function InviteGate({ inviteToken }: { inviteToken: string }) {
  const [stage, setStage] = useState<'request' | 'verify' | 'done'>('request');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [code, setCode] = useState('');
  const [session, setSession] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function sendCode() {
    setBusy(true);
    setError('');
    const result = await requestHebrewAdventureInviteCode(inviteToken);
    setBusy(false);
    if (result.success) {
      setMaskedEmail(result.maskedEmail || '');
      setStage('verify');
    } else {
      setError(result.error || 'Something went wrong. Please try again.');
    }
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const result = await verifyHebrewAdventureInviteCode(inviteToken, code);
    setBusy(false);
    if (result.success && result.session) {
      setSession(result.session);
      setStage('done');
    } else {
      setError(result.error || 'Something went wrong. Please try again.');
    }
  }

  if (stage === 'done') {
    return <RegistrationForm skipPayment inviteToken={inviteToken} inviteSession={session} />;
  }

  return (
    <div className="bg-white border border-line rounded-[22px] p-7.5 max-w-[600px] mx-auto">
      <h2 className="text-[1.9rem] text-navy font-bold leading-none mb-3">
        Verify your email to continue
      </h2>
      {stage === 'request' ? (
        <>
          <p className="text-muted mb-5">
            This is a private registration link. We will email a verification code to the address
            this link was issued for, to confirm it is really you.
          </p>
          {error && (
            <div className="bg-[#fdecea] border border-[#f3c4c0] text-danger rounded-2xl px-5 py-4 mb-4">
              {error}
            </div>
          )}
          <button
            type="button"
            onClick={sendCode}
            disabled={busy}
            className="w-full bg-gold text-white rounded-full px-6 py-4 font-black uppercase tracking-wider disabled:opacity-60"
          >
            {busy ? 'Sending...' : 'Email me my code'}
          </button>
        </>
      ) : (
        <form onSubmit={checkCode}>
          <p className="text-muted mb-5">
            We sent a 6-digit code to <strong>{maskedEmail}</strong>. Enter it below to open the
            registration form. The code expires in 15 minutes.
          </p>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            inputMode="numeric"
            placeholder="6-digit code"
            className="w-full text-center text-[1.6rem] tracking-[0.4em] border border-line rounded-2xl px-4 py-3 mb-4"
            required
          />
          {error && (
            <div className="bg-[#fdecea] border border-[#f3c4c0] text-danger rounded-2xl px-5 py-4 mb-4">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={busy || code.length !== 6}
            className="w-full bg-gold text-white rounded-full px-6 py-4 font-black uppercase tracking-wider disabled:opacity-60"
          >
            {busy ? 'Verifying...' : 'Verify and continue'}
          </button>
          <button
            type="button"
            onClick={sendCode}
            disabled={busy}
            className="w-full text-muted text-[0.9rem] mt-3 underline"
          >
            Resend code
          </button>
        </form>
      )}
    </div>
  );
}
