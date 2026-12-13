'use server';

import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';
import { enforceActionRateLimit } from '@/lib/security/action-rate-limit';
import { sendEmail, buildEmailHtml } from '@/lib/email/client';
import { HEBREW_ADVENTURE_NAME } from '@/lib/programs/names';

const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

function sessionSecret(): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY not set');
  return key;
}

function signSession(payloadB64: string): string {
  return crypto.createHmac('sha256', sessionSecret()).update(payloadB64).digest('base64url');
}

/** Short-lived credential proving this session verified the invite code. */
export function mintInviteSession(token: string): string {
  const payload = Buffer.from(
    JSON.stringify({ t: token, exp: Date.now() + SESSION_TTL_MS })
  ).toString('base64url');
  return `${payload}.${signSession(payload)}`;
}

/** Returns the invite token when the credential is valid and unexpired, else null. */
export function readInviteSession(session: string): string | null {
  const dot = session.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = session.slice(0, dot);
  const sig = session.slice(dot + 1);
  const expected = signSession(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      t?: string;
      exp?: number;
    };
    if (!data.t || typeof data.exp !== 'number' || data.exp <= Date.now()) return null;
    return data.t;
  } catch {
    return null;
  }
}

interface InviteRow {
  token: string;
  recipient_email: string;
  expires_at: string;
  used_at: string | null;
  verified_at: string | null;
  code_hash: string | null;
  code_expires_at: string | null;
  code_attempts: number | null;
}

function hashCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return '***';
  return `${(user || '').slice(0, 2)}***@${domain}`;
}

async function loadInvite(token: string): Promise<InviteRow | null> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from('registration_invites')
    .select('token, recipient_email, expires_at, used_at, verified_at, code_hash, code_expires_at, code_attempts')
    .eq('token', token)
    .eq('program', 'hebrew-adventure')
    .maybeSingle();
  return (data as InviteRow | null) ?? null;
}

function inviteGone(invite: InviteRow | null): boolean {
  return !invite || !!invite.used_at || new Date(invite.expires_at).getTime() <= Date.now();
}

export async function requestHebrewAdventureInviteCode(
  token: string
): Promise<{ success: boolean; error?: string; maskedEmail?: string }> {
  const limited = await enforceActionRateLimit('hebrew-adventure-invite-code', 5, 15 * 60 * 1000);
  if (!limited.ok) return { success: false, error: limited.error };

  const invite = await loadInvite(token.trim());
  if (inviteGone(invite)) {
    return { success: false, error: 'This registration link has expired or has already been used.' };
  }

  const code = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
  const supabase = createAdminClient();
  await supabase
    .from('registration_invites')
    .update({
      code_hash: hashCode(code),
      code_expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
      code_attempts: 0,
    })
    .eq('token', invite!.token);

  const sent = await sendEmail({
    to: invite!.recipient_email,
    subject: `${HEBREW_ADVENTURE_NAME} registration verification code`,
    html: buildEmailHtml(`
      <p style="font-size:20px;color:#172643;font-weight:bold;margin:0 0 16px;">Your registration code</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.7;">
        Someone (hopefully you) is completing a ${HEBREW_ADVENTURE_NAME} registration with this
        private link. Your verification code is:
      </p>
      <p style="font-size:28px;letter-spacing:6px;font-weight:bold;color:#172643;margin:0 0 16px;">${code}</p>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.7;color:#6f6a60;">
        The code expires in 15 minutes. If you did not request it, you can ignore this email.
      </p>
    `),
  });
  if (!sent) {
    return { success: false, error: 'Could not send the verification email. Please try again.' };
  }
  return { success: true, maskedEmail: maskEmail(invite!.recipient_email) };
}

export async function verifyHebrewAdventureInviteCode(
  token: string,
  code: string
): Promise<{ success: boolean; error?: string; session?: string }> {
  const limited = await enforceActionRateLimit('hebrew-adventure-invite-verify', 10, 15 * 60 * 1000);
  if (!limited.ok) return { success: false, error: limited.error };

  const invite = await loadInvite(token.trim());
  if (inviteGone(invite)) {
    return { success: false, error: 'This registration link has expired or has already been used.' };
  }
  if (!invite!.code_hash || !invite!.code_expires_at) {
    return { success: false, error: 'Please request a verification code first.' };
  }
  if (new Date(invite!.code_expires_at).getTime() <= Date.now()) {
    return { success: false, error: 'That code has expired. Please request a new one.' };
  }
  if ((invite!.code_attempts ?? 0) >= MAX_CODE_ATTEMPTS) {
    return { success: false, error: 'Too many incorrect attempts. Please request a new code.' };
  }

  const supabase = createAdminClient();
  if (hashCode(code.trim()) !== invite!.code_hash) {
    await supabase
      .from('registration_invites')
      .update({ code_attempts: (invite!.code_attempts ?? 0) + 1 })
      .eq('token', invite!.token);
    return { success: false, error: 'That code is not correct. Please try again.' };
  }

  // Correct code: clear it so it cannot be reused, and issue a short-lived
  // signed session credential bound to this invite. The invite row stays
  // untouched (no verified flag on the shared URL).
  await supabase
    .from('registration_invites')
    .update({ code_hash: null, code_expires_at: null, code_attempts: 0 })
    .eq('token', invite!.token);
  return { success: true, session: mintInviteSession(invite!.token) };
}
