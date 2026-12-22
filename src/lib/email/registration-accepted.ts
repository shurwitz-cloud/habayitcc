import { getHebrewAdventureCalendar } from './hebrew-adventure-calendar';
import { buildEmailHtml, emailButton, getSiteUrl, sendEmail } from '@/lib/email/client';
import { HEBREW_ADVENTURE_NAME, HEBREW_ADVENTURE_PATH, HEBREW_ADVENTURE_SLUG } from '@/lib/programs/names';
import { formatUsd } from '@/lib/programs/hebrew-adventure-billing';

export type RegistrationWelcomeResult = 'sent' | 'calendar_missing' | 'recipient_missing' | 'not_sent';

// The primary-contact field must hold one bare email address, not a display name or recipient list.
function getSingleWelcomeAddress(value: string): string | null {
  const address = value.trim();
  if (/[\x00-\x1f\x7f]/.test(value) || address.length > 254) return null;
  const [local, domain, extra] = address.split('@');
  if (extra !== undefined || !local || local.length > 64 || !domain) return null;
  if (!/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(domain)) return null;
  return address;
}

export async function sendRegistrationAcceptedEmail(input: {
  programSlug: string;
  term: string | null;
  to: string;
  parentFirstName: string;
  childNames: string[];
  amountCharged: number;
  installmentNumber: number;
  installmentTotal: number;
  upcomingInstallments: Array<{ number: number; amount: number; dueDate: string }>;
  programName?: string;
  programPath?: string;
  /** When set, payment was recorded offline (check/Zelle/etc.) — not charged on Stripe. */
  offlinePaymentMethod?: string | null;
  /** Accepted now; payment will be recorded later (check/Zelle/etc.). */
  paymentDeferred?: boolean;
}): Promise<RegistrationWelcomeResult> {
  const isHebrewAdventure = input.programSlug === HEBREW_ADVENTURE_SLUG;
  let recipient = input.to;
  if (isHebrewAdventure) {
    const address = getSingleWelcomeAddress(input.to);
    if (!address) return 'recipient_missing';
    recipient = address;
  }
  const calendar = isHebrewAdventure ? await getHebrewAdventureCalendar(input.term) : null;
  if (isHebrewAdventure && !calendar) return 'calendar_missing';
  const programName = input.programName ?? HEBREW_ADVENTURE_NAME;
  const programPath = input.programPath ?? HEBREW_ADVENTURE_PATH;
  const offline = (input.offlinePaymentMethod || '').trim();
  const deferred = input.paymentDeferred === true;

  const childList =
    input.childNames.length === 1
      ? input.childNames[0]
      : input.childNames.slice(0, -1).join(', ') + ' and ' + input.childNames.at(-1);

  const scheduleHtml =
    input.upcomingInstallments.length === 0
      ? ''
      : `<p style="margin:16px 0 8px;"><strong>Upcoming payments</strong></p>
         <ul style="margin:0;padding-left:20px;line-height:1.7;">
           ${input.upcomingInstallments
             .map(
               (i) =>
                 `<li>Payment ${i.number} of ${input.installmentTotal}: $${formatUsd(i.amount)} — due ${i.dueDate}</li>`
             )
             .join('')}
         </ul>`;

  const paymentParagraph = deferred
    ? `<p>
      Payment ${input.installmentNumber} of ${input.installmentTotal}
      (<strong>$${formatUsd(input.amountCharged)}</strong>) will be collected separately
      (for example by check). We&apos;ll confirm once it is received.
    </p>`
    : offline
      ? `<p>
      Payment ${input.installmentNumber} of ${input.installmentTotal}
      (<strong>$${formatUsd(input.amountCharged)}</strong>) is recorded as paid via
      <strong>${offline}</strong>. Thank you — if anything is still outstanding, we&apos;ll be in touch.
    </p>`
      : `<p>
      Payment ${input.installmentNumber} of ${input.installmentTotal}
      (<strong>$${formatUsd(input.amountCharged)}</strong>) has been submitted to your saved
      payment method. Bank (ACH) payments may take a few business days to complete.
    </p>`;

  const html = buildEmailHtml(`
    <p style="font-size:18px;color:#172643;font-weight:bold;margin:0 0 12px;">
      Registration accepted
    </p>
    <p>Hi ${input.parentFirstName},</p>
    <p>
      Great news — <strong>${childList}</strong> ${input.childNames.length === 1 ? 'is' : 'are'}
      accepted for ${programName}!
    </p>
    ${paymentParagraph}
    ${scheduleHtml}
    <p>
      We&apos;ll keep you updated with the schedule and other details closer to the start.
    </p>
    ${calendar ? '<p>Please see the attached Hebrew Adventure calendar.</p>' : ''}
    <p style="margin-top:20px;">We look forward to a wonderful year together.</p>
    ${emailButton(`${getSiteUrl()}${programPath}`, 'Program details')}
  `);

  try {
    const sent = await sendEmail({
      to: recipient,
      subject: `${programName} registration accepted`,
      html,
      ...(calendar ? { attachments: [calendar] } : {}),
    });
    return sent ? 'sent' : 'not_sent';
  } catch (error) {
    if (!isHebrewAdventure) throw error;
    return 'not_sent';
  }
}
