import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { CustomRequestForm } from "@/components/CustomRequestForm";
import { CUSTOM_TIERS, CUSTOM_INCLUDES } from "@/lib/custom";

export const metadata: Metadata = {
  title: "Custom listing videos · Tourvo",
  description: "Have a custom listing video made for you by hand. From $75. See it before you pay, ready within 24 hours.",
};

const pad = "px-[max(20px,4vw)]";

export default function CustomPage() {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className={`py-5 ${pad}`}>
        <div className="mx-auto flex max-w-[1000px] items-center justify-between gap-4">
          <Link href="/" aria-label="Tourvo home"><Logo size={28} /></Link>
          <Link href="/#pricing" className="text-[15px] font-medium hover:text-gold">See the plans</Link>
        </div>
      </header>

      <main className={pad}>
        <section className="mx-auto flex max-w-[1000px] flex-col gap-5 pb-12 pt-6 sm:pt-12">
          <span className="eyebrow">Done for you</span>
          <h1 className="max-w-[760px] font-display text-[clamp(38px,5.4vw,68px)] font-normal leading-[1.04] text-balance">
            A custom listing video, made for you.
          </h1>
          <p className="max-w-[640px] text-lg leading-relaxed text-ink-soft">
            Rather not make it yourself? Send me your listing and I&apos;ll put together a custom video by hand, edited to your
            notes. You see it before you pay.
          </p>
          <p className="text-sm text-muted">Griffin Campbell, founder of Tourvo</p>
        </section>

        <section className="mx-auto max-w-[1000px] pb-14">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {CUSTOM_TIERS.map((t) => (
              <div key={t.id} className="card flex flex-col gap-2 p-6">
                <p className="text-sm font-semibold text-ink-soft">{t.length}</p>
                <p className="font-display text-5xl">${t.price}</p>
                <p className="text-sm leading-relaxed text-ink-soft">{t.fit}</p>
              </div>
            ))}
          </div>
          <ul className="mt-6 grid gap-x-8 gap-y-2 sm:grid-cols-2">
            {CUSTOM_INCLUDES.map((x) => (
              <li key={x} className="flex items-start gap-2.5 text-[15px]">
                <span aria-hidden="true" className="mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-full bg-gold-soft text-xs text-gold-deep">✓</span>
                {x}
              </li>
            ))}
          </ul>
        </section>

        <section className="mx-auto max-w-[1000px] pb-14">
          <div className="grid gap-4 rounded-[24px] bg-white p-6 sm:grid-cols-2 sm:p-8">
            <div>
              <p className="font-semibold">Tourvo plans · from $24 a month</p>
              <p className="mt-1.5 text-[15px] leading-relaxed text-ink-soft">
                You make the videos yourself in a few clicks: upload photos, pick a look, and Tourvo builds the walkthrough and
                Reels. The best value if you list often.
              </p>
            </div>
            <div>
              <p className="font-semibold">Custom video · from $75</p>
              <p className="mt-1.5 text-[15px] leading-relaxed text-ink-soft">
                I make it for you by hand, one listing at a time, and work through your edits with you. No account and no
                subscription. You pay for one video, once you&apos;re happy with it.
              </p>
            </div>
          </div>
        </section>

        <section id="order" className="mx-auto max-w-[1000px] scroll-mt-8 pb-20">
          <h2 className="mb-5 font-display text-[clamp(30px,3.6vw,44px)] font-normal leading-tight">Request your video</h2>
          <CustomRequestForm />
        </section>
      </main>
    </div>
  );
}
