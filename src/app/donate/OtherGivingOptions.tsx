import Link from 'next/link';

export function OtherGivingOptions() {
  return (
    <section
      aria-labelledby="other-giving-options"
      className="max-w-[760px] mx-auto mt-14 border-t border-line pt-10"
    >
      <h2
        id="other-giving-options"
        className="text-center text-[clamp(1.7rem,3vw,2.2rem)] leading-tight text-navy font-bold"
      >
        Other ways to give
      </h2>

      <div className="grid gap-4 sm:grid-cols-2 mt-7">
        <div className="bg-cream border border-line rounded-[18px] p-6">
          <h3 className="text-xl text-navy font-bold">Give by Zelle</h3>
          <p className="mt-3 text-muted leading-relaxed">
            Send your gift to <strong className="text-navy">Jewish Educational Services Inc</strong>.
          </p>
          <p className="mt-2 text-muted">
            Zelle: <a className="font-semibold text-navy underline underline-offset-4" href="tel:6464621138">646-462-1138</a>
          </p>
        </div>

        <div className="bg-cream border border-line rounded-[18px] p-6">
          <h3 className="text-xl text-navy font-bold">Give through Zeffy</h3>
          <p className="mt-3 text-muted leading-relaxed">
            Use our Zeffy donation form.
          </p>
          <Link
            href="/zeffy"
            className="inline-flex mt-4 items-center justify-center rounded-full bg-navy px-5 py-3 text-sm font-bold text-white transition-opacity hover:opacity-90"
          >
            Donate with Zeffy
          </Link>
        </div>
      </div>
    </section>
  );
}
