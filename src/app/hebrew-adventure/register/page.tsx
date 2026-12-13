import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { Hero } from '@/components/sections/Hero';
import { Section } from '@/components/sections/Section';
import { HERO_HEIGHT } from '@/lib/hero-heights';
import { RegistrationForm } from './RegistrationForm';
import { InviteGate } from './InviteGate';
import { HEBREW_ADVENTURE_NAME } from '@/lib/programs/names';
import { createAdminClient } from '@/lib/supabase/server';

export const metadata = {
  title: `${HEBREW_ADVENTURE_NAME} Registration – HaBayit Jewish Center`,
};

export default async function HebrewSchoolRegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string }>;
}) {
  const params = await searchParams;
  const inviteToken = params?.invite?.trim() || '';

  let inviteValid = false;
  let inviteChecked = false;
  if (inviteToken) {
    inviteChecked = true;
    try {
      const supabase = createAdminClient();
      const { data: invite } = await supabase
        .from('registration_invites')
        .select('token, expires_at, used_at')
        .eq('token', inviteToken)
        .eq('program', 'hebrew-adventure')
        .maybeSingle();
      inviteValid =
        !!invite &&
        !invite.used_at &&
        new Date(invite.expires_at).getTime() > Date.now();
    } catch (err) {
      console.error('[register] invite lookup failed:', err);
      inviteValid = false;
    }
  }

  return (
    <>
      <Header />

      <main className="flex-1">
        <Hero
          kicker="Registration"
          minHeight={HERO_HEIGHT.page}
          subtitle="We're excited to welcome your family. Registration takes just a few minutes."
        >
          {HEBREW_ADVENTURE_NAME}
        </Hero>

        <Section background="cream">
          <div className="max-w-[900px] mx-auto">
            {inviteChecked && !inviteValid ? (
              <div className="bg-white border border-line rounded-[22px] p-7.5 text-center">
                <h2 className="text-[1.9rem] text-navy font-bold leading-none mb-3">
                  This registration link is no longer valid
                </h2>
                <p className="text-muted">
                  This private registration link has expired or has already been used. Please
                  contact HaBayit at (646) 462-1138 or info@habayitcc.org and we will help you
                  complete your registration.
                </p>
              </div>
            ) : inviteValid ? (
              <InviteGate inviteToken={inviteToken} />
            ) : (
              <RegistrationForm />
            )}
          </div>
        </Section>
      </main>

      <Footer />
    </>
  );
}
