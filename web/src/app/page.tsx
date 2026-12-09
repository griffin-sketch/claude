import Link from "next/link";
import { Logo } from "@/components/Logo";
import { BeforeAfter, LoopVideo } from "@/components/Showcase";
import { PlanPicker } from "@/components/PlanPicker";
import { EXTRA_VIDEO_PRICE } from "@/lib/plans";
import { HeroReel } from "@/components/home/HeroReel";
import { HomeMotion } from "@/components/home/HomeMotion";
import { POST_LOGOS } from "@/components/home/postLogos";

const LOOKS = [
  { id: 1, name: "Signature Gold", note: "Classic luxury" },
  { id: 2, name: "Editorial", note: "Magazine serif" },
  { id: 7, name: "Coastal Glass", note: "Frosted and modern" },
  { id: 5, name: "Terracotta", note: "Bold boutique" },
  { id: 9, name: "Golden Hour", note: "Script and gold" },
  { id: 10, name: "Cinema", note: "Letterboxed" },
];

const FX = [
  { id: "build", name: "Construction build-up", note: "Framing to finished, in seconds. Made for new builds." },
  { id: "staging", name: "Virtual staging", note: "Empty rooms furnish themselves." },
  { id: "dusk", name: "Day to dusk", note: "Twilight sky, every light glowing on." },
  { id: "water", name: "Moving water", note: "Pools and spas ripple and shimmer." },
  { id: "fire", name: "Fireplace glow", note: "A warm fire flickers to life." },
  { id: "reveal", name: "Drone reveal", note: "Pull back and up over the whole property." },
  { id: "kitchen", name: "Rooms that assemble", note: "Cabinets, counters and lights snap into place." },
  { id: "move", name: "Cinematic camera moves", note: "Every photo becomes a smooth walkthrough shot." },
];

const STEPS = [
  {
    img: "/home/living.jpg",
    alt: "Living room listing photo",
    title: "Upload your photos",
    body: "Drop in 5 to 15 listing photos in the order you want them shown. Lead with the front of the home, then label each room.",
  },
  {
    img: "/templates/t1.jpg",
    alt: "A finished title card in the Signature Gold look",
    title: "Pick a look",
    body: "Choose a designed title-and-label style. Your name, brokerage, phone, headshot and logo go on the closing card.",
  },
  {
    img: "/home/kitchen.jpg",
    alt: "Kitchen listing photo",
    title: "Review, then download",
    body: "Watch every clip. Redo up to 5 shots you don't love on every listing. Then download your Reel pack: the full walkthrough plus short cuts for Reels, TikTok and Shorts.",
  },
];

const FAQ = [
  ["Can I get staged photos too?", "Yes. Stage any empty room in one of eight furniture styles and see a free preview. Every plan includes 10 to 40 full-size staged photos a month; without a plan they're $5 each."],
  ["Can I try it first?", "Yes. Starter is free for your first 30 days, with 1 listing video included. A card is required, and if you cancel before day 30 you won't be charged. If you cancel during the free month, it ends right away and the free video is locked unless you start a plan."],
  ["What if I use up my videos?", `Add as many extra videos as you need for $${EXTRA_VIDEO_PRICE} each, right from your listing. Your plan refills on its next renewal.`],
  ["Will it change how the home looks?", "No. The camera moves, the room stays as photographed. If a clip ever looks off, redo it before your video is made."],
  ["What photos work best?", "Your professional listing photos, wide and well lit. Phone photos work too, though bright, level shots give the smoothest moves."],
  ["How long does it take?", "About 5 to 10 minutes for the clips, then a few minutes to build the finished videos. You can close the page while it works."],
  ["Can I use it for any listing?", "Yes: houses, condos, land and rentals. Use photos you have the rights to share."],
];

const pad = "px-[max(20px,4vw)]";
const wrap = "mx-auto w-full max-w-[1240px]";
const h2 = "font-display text-[clamp(34px,4.2vw,56px)] font-normal leading-[1.08] text-balance";
const lead = "text-[17px] leading-[1.7] text-ink-soft sm:text-lg";
const swipe = "text-xs font-semibold text-muted sm:hidden";
const btnCta = "inline-flex min-h-[54px] items-center justify-center gap-2.5 rounded-full bg-accent px-7 text-base font-semibold text-white hover:bg-accent-deep";
const btnWhite = "inline-flex min-h-[54px] items-center justify-center gap-2.5 rounded-full border border-line bg-white px-7 text-base font-semibold text-ink hover:border-ink";
const rail = "-mx-5 flex snap-x snap-mandatory scroll-px-5 gap-4 overflow-x-auto px-5 pb-2 [scrollbar-width:none] sm:mx-0 sm:grid sm:overflow-visible sm:px-0 sm:pb-0";
const STEP_TILE = ["bg-ink text-white", "bg-ink text-white", "bg-ink text-white"];

function Check() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" className="flex-none">
      <circle cx="10" cy="10" r="10" fill="var(--champagne-soft)" />
      <path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="var(--champagne)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const FILM_STEPS = [
  ["0.0 s", "Your listing photo"],
  ["2.5 s", "Walking through the front door"],
  ["5.0 s", "Turning to the grounds at dusk"],
];

export default function Home() {
  return (
    <div className="bg-bg text-ink">
      {/* Nav: a floating white pill */}
      <header className={`sticky top-0 z-50 pt-3 sm:pt-5 ${pad}`}>
        <div className={`${wrap} flex items-center justify-between gap-4 rounded-full border border-line/60 bg-white/95 py-2 pl-4 pr-2 sm:py-2.5 sm:pl-6 sm:pr-2.5 shadow-[0_8px_30px_rgba(43,32,28,0.10)] backdrop-blur`}>
          <Link href="/" aria-label="Tourvo home" className="shrink-0">
            <span className="sm:hidden"><Logo size={24} /></span>
            <span className="hidden sm:inline"><Logo size={30} /></span>
          </Link>
          <nav aria-label="Main" className="flex items-center gap-3.5 whitespace-nowrap text-[15px] font-medium sm:gap-7">
            <a href="#how" className="hidden hover:text-gold lg:inline">How it works</a>
            <a href="#effects" className="hidden hover:text-gold sm:inline">Effects</a>
            <a href="#photographers" className="hidden hover:text-gold lg:inline">Photographers</a>
            <a href="#pricing" className="hidden hover:text-gold sm:inline">Pricing</a>
            <Link href="/custom" className="hidden hover:text-gold md:inline">Custom videos</Link>
            <Link href="/login" className="hover:text-gold">Sign in</Link>
            <Link href="/login" className="inline-flex min-h-10 items-center rounded-full bg-accent px-3.5 text-sm font-semibold text-white hover:bg-accent-deep sm:min-h-11 sm:px-5 sm:text-[15px]">
              Make a video
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className={`pb-16 pt-10 sm:pb-24 sm:pt-14 ${pad}`}>
        <div className={`${wrap} flex flex-wrap items-center gap-10 lg:gap-14`}>
          <div className="flex min-w-0 flex-[1_1_480px] flex-col gap-6">
            <span className="eyebrow">For agents and real estate photographers</span>
            <h1 data-split className="font-display text-[clamp(46px,6vw,84px)] font-normal leading-[1.03]">
              Walk buyers through the home <span className="italic text-gold">before they visit.</span>
            </h1>
            <p className={`${lead} max-w-[520px]`}>
              Upload your listing photos. We turn each room into a smooth, cinematic camera move and finish it with your
              branding: a full walkthrough plus a pack of ready-to-post Reels.
            </p>
            <div className="flex flex-wrap gap-3.5">
              <Link href="/login" className={btnCta}>Make your first video</Link>
              <a href="#how" className={btnWhite}>
                <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9-5.5z" fill="currentColor" /></svg>
                See how it works
              </a>
            </div>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-[15px] text-ink-soft">
              {["No editing skills needed", "Free clip redos", "16:9 and 9:16"].map((t) => (
                <li key={t} className="flex items-center gap-2"><Check />{t}</li>
              ))}
            </ul>
          </div>
          <div data-hero-media className="relative min-w-0 flex-[1_1_520px]">
            <HeroReel className="aspect-[5/4] w-full rounded-[32px] bg-line object-cover" />
          </div>
        </div>
      </section>

      {/* Where the videos go: platform logos gliding slowly past, faded at the edges */}
      <section aria-label="Post your videos anywhere" className={`border-y border-line bg-white py-8 ${pad}`}>
        <p className="mb-6 text-center text-[13px] font-semibold uppercase tracking-[0.18em] text-muted">Made for everywhere you post</p>
        <div data-marquee className="relative overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_12%,#000_88%,transparent)]">
          <div className="flex w-max items-center">
            {[0, 1].map((k) => (
              <ul key={k} aria-hidden={k === 1} className="flex items-center gap-16 pr-16 sm:gap-24 sm:pr-24">
                {POST_LOGOS.map((l) => (
                  <li key={l.name} className="text-ink-soft/70 transition-colors hover:text-ink" title={l.name}>
                    <svg viewBox="0 0 24 24" className="h-8 w-8 sm:h-9 sm:w-9" role="img" aria-label={l.name} fill="currentColor"><path d={l.path} /></svg>
                  </li>
                ))}
                <li className="rounded-lg border-2 border-current px-2.5 py-1 text-[15px] font-bold tracking-wide text-ink-soft/70" title="MLS">MLS</li>
              </ul>
            ))}
          </div>
        </div>
      </section>

      {/* Still to walkthrough: pinned while the camera move plays with the scroll */}
      <section data-scrub-film className={`flex min-h-[100svh] items-center bg-white pb-10 pt-24 sm:py-16 ${pad}`}>
        <div className={`${wrap} flex flex-wrap items-center gap-6 sm:gap-10 lg:gap-16`}>
          <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-5">
            <h2 data-split className={h2}>The camera moves through the home, not across a slideshow.</h2>
            <p className={`${lead} hidden max-w-[480px] sm:block`}>
              Each photo becomes a five-second shot with real depth. Nothing in the room is added or moved, and every clip is
              yours to review before the video is made. Keep scrolling to move the camera.
            </p>
            <ol className="mt-2 hidden flex-col gap-1 sm:flex">
              {FILM_STEPS.map(([t, label]) => (
                <li key={t} data-step className="film-step flex items-baseline gap-4 border-l-2 border-line py-2 pl-4">
                  <span className="w-12 text-[13px] font-semibold tabular-nums">{t}</span>
                  <span className="text-[17px]">{label}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="min-w-0 flex-[1.4_1_520px]">
            <div data-film-frame className="relative overflow-hidden rounded-[24px] bg-line shadow-[0_24px_70px_rgba(43,32,28,0.18)]">
              <video src="/fx/move_scrub.mp4" poster="/fx/move_poster.jpg" muted playsInline preload="auto"
                aria-label="One listing photo of a grand front entry turning into a camera move through the door and back out to the grounds" className="aspect-[6/5] w-full object-cover sm:aspect-[4/3]" />
              {/* on phones the steps ride on the clip, so the whole thing fits on one screen */}
              <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:hidden" aria-hidden="true">
                {FILM_STEPS.map(([t, label]) => (
                  <span key={t} data-step-m className="film-cap absolute bottom-0 left-0 flex items-baseline gap-2.5 rounded-full bg-white/95 px-3.5 py-2 text-[14px]">
                    <span className="text-[12px] font-semibold tabular-nums text-[var(--accent)]">{t}</span>{label}
                  </span>
                ))}
              </div>
            </div>
            <p className="mt-4 text-[14px] text-ink-soft sm:hidden">Keep scrolling to move the camera.</p>
          </div>
        </div>
      </section>

      {/* Effects */}
      <section id="effects" className={`scroll-mt-24 py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-col gap-10`}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex min-w-0 flex-col gap-4">
              <h2 data-split className={h2}>Pick an effect for any photo.</h2>
            </div>
            <p className="max-w-[400px] leading-relaxed text-ink-soft">
              Every effect starts from your real listing photo and lands back on it, so the finished room is exactly what buyers will see.
            </p>
          </div>
          <p className={`${swipe} -mb-6`}>Swipe to see all 8 →</p>
          <div data-stagger className={`${rail} sm:grid-cols-[repeat(auto-fill,minmax(280px,1fr))] sm:gap-5`}>
            {FX.map((f) => (
              <figure key={f.id} className="flex w-[80%] shrink-0 snap-start flex-col gap-3 rounded-[28px] bg-white p-3 sm:w-auto">
                <LoopVideo src={`/fx/${f.id}.mp4`} poster={`/fx/${f.id}.jpg`} label={f.name} className="aspect-video w-full rounded-[20px] bg-line object-cover" />
                <figcaption className="px-2 pb-2">
                  <span className="block font-semibold">{f.name}</span>
                  <span className="block text-sm leading-relaxed text-ink-soft">{f.note}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      {/* Before / after */}
      <section className={`bg-white py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-col gap-10`}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex min-w-0 flex-col gap-4">
              <h2 data-split className={h2}>Same photo. A whole new first impression.</h2>
            </div>
            <p className="max-w-[400px] leading-relaxed text-ink-soft">
              Stage a vacant room or turn a daytime shot into twilight, right inside your video. Need stills too? Every plan
              includes staged photos.
            </p>
          </div>
          <div data-stagger className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-6">
            <figure className="flex flex-col gap-3 rounded-[28px] bg-bg p-3">
              <BeforeAfter before="/fx/staging_before.jpg" after="/fx/staging_after.jpg" beforeLabel="Vacant" afterLabel="Staged" alt="Sample living room" />
              <figcaption className="px-2 pb-1 text-[15px] font-semibold">Virtual staging</figcaption>
            </figure>
            <figure className="flex flex-col gap-3 rounded-[28px] bg-bg p-3">
              <BeforeAfter before="/fx/dusk_before.jpg" after="/fx/dusk_after.jpg" beforeLabel="Day" afterLabel="Dusk" alt="Sample home exterior" />
              <figcaption className="px-2 pb-1 text-[15px] font-semibold">Day to dusk</figcaption>
            </figure>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className={`scroll-mt-24 py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-col gap-10 sm:gap-12`}>
          <div className="flex flex-col items-center gap-4 text-center">
            <h2 data-split className={h2}>Three easy steps</h2>
            <p className="max-w-[520px] text-lg text-ink-soft">If you can upload photos to the MLS, you can make one of these. About fifteen minutes, start to finish.</p>
          </div>
          <div data-stagger className={`${rail} sm:grid-cols-[repeat(auto-fit,minmax(260px,1fr))] sm:gap-5`}>
            {STEPS.map((s, i) => (
              <div key={s.title} className="flex w-[80%] shrink-0 snap-start flex-col gap-4 rounded-[28px] bg-white p-3 pb-7 sm:w-auto">
                <img src={s.img} alt={s.alt} className="aspect-video w-full rounded-[20px] object-cover" />
                <div className="flex flex-col gap-3 px-4">
                  <span className={`grid h-12 w-12 place-items-center rounded-2xl text-xl font-bold ${STEP_TILE[i]}`}>{i + 1}</span>
                  <h3 className="text-[22px] font-semibold">{s.title}</h3>
                  <p className="text-[15px] leading-[1.65] text-ink-soft">{s.body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Looks */}
      <section id="looks" className={`scroll-mt-24 bg-white py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-col gap-10`}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex min-w-0 flex-col gap-4">
              <h2 data-split className={h2}>Pick a look that fits your brand.</h2>
            </div>
            <p className="max-w-[380px] leading-relaxed text-ink-soft">
              From quiet magazine serif to bold boutique type. A few of them, shown on the same title card.
            </p>
          </div>
          <p className={`${swipe} -mb-6`}>Swipe to see more →</p>
          <div data-stagger className={`${rail} sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))] sm:gap-5`}>
            {LOOKS.map((l) => (
              <figure key={l.id} className="flex w-[80%] shrink-0 snap-start flex-col gap-3 rounded-[28px] bg-bg p-3 sm:w-auto">
                <img src={`/templates/t${l.id}.jpg`} alt={`${l.name} title card`} className="aspect-video w-full rounded-[20px] object-cover" />
                <figcaption className="px-2 pb-2 text-[15px]">
                  <span className="font-semibold">{l.name}</span> <span className="text-ink-soft">· {l.note}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      {/* What you get */}
      <section className={`py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-wrap items-center gap-14 lg:gap-16`}>
          <div className="relative min-w-0 flex-[1.2_1_520px] pb-8">
            <img src="/home/pool.jpg" alt="Backyard pool at dusk, shown as a 16:9 video" className="aspect-video w-full rounded-[32px] object-cover" />
            <img
              src="/home/pool_v.jpg"
              alt="The same shot as a vertical 9:16 video"
              className="absolute bottom-0 right-3 aspect-[9/16] w-[26%] rounded-[20px] border-[5px] border-bg object-cover shadow-[0_10px_30px_rgba(43,32,28,0.15)]"
            />
          </div>
          <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-7">
            <h2 data-split className={h2}>One listing. A whole pack of Reels.</h2>
            <ul className="flex flex-col gap-5">
              {[
                ["Full walkthrough", "in 16:9 for MLS, YouTube and your website, plus vertical"],
                ["Short Reels", "a 15-second teaser, Just Listed, Guess the price, Top features and Open house, each in its own style"],
                ["Your branding", "on the closing card: name, brokerage, phone, headshot, logo. Photographers can deliver them under their own brand"],
                ["Free redos", "on any clip before your video is built"],
              ].map(([b, rest]) => (
                <li key={b} className="flex items-start gap-3.5">
                  <span className="mt-[3px]"><Check /></span>
                  <span className="leading-relaxed">
                    <strong className="font-semibold">{b}</strong> <span className="text-ink-soft">{rest}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Photographers */}
      <section id="photographers" className={`scroll-mt-24 bg-white py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-wrap items-center gap-12 lg:gap-16`}>
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-5">
            <span className="eyebrow">For real estate photographers</span>
            <h2 data-split className={h2}>Sell video on every shoot.</h2>
            <p className={`${lead} max-w-[520px]`}>
              Turn the photos you already deliver into a video add-on. No extra time on site, no editing.
            </p>
          </div>
          <ul data-stagger className="grid min-w-0 flex-[1_1_480px] grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
            {[
              ["Your client's branding", "Put the agent's name, brokerage, phone, headshot and logo on the closing card."],
              ["Or fully unbranded", "No Tourvo watermark on any plan. Deliver it as your own work."],
              ["One link to deliver", "Send the agent a private page to watch and download every video."],
              ["A whole Reel pack", "Walkthrough, teaser, Just Listed, price reveal and more from one upload."],
            ].map(([t, d]) => (
              <li key={t} className="flex flex-col gap-2 rounded-[24px] bg-bg p-6">
                <span className="font-semibold">{t}</span>
                <span className="text-[15px] leading-relaxed text-ink-soft">{d}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className={`scroll-mt-24 py-16 sm:py-24 ${pad}`}>
        <div className="mx-auto flex max-w-[1000px] flex-col gap-10">
          <div className="flex flex-col items-center gap-4 text-center">
            <h2 data-split className={h2}>Simple plans</h2>
            <p className="text-lg text-ink-soft">Listing videos from $24 a month. Less than one hour of a videographer&apos;s time.</p>
          </div>
          <PlanPicker href="/login" cta="Start" />
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] bg-white px-7 py-5">
            <p className="text-[15px]">
              <strong className="font-semibold">Custom video, made for you</strong>{" "}
              <span className="text-ink-soft">· rather not make it yourself? I&apos;ll make it by hand. From $75, no subscription, see it before you pay</span>
            </p>
            <Link href="/custom" className="text-[15px] font-semibold text-ink underline underline-offset-4">Order one</Link>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] bg-white px-7 py-5">
            <p className="text-[15px]">
              <strong className="font-semibold">Extra videos</strong>{" "}
              <span className="text-ink-soft">· busy month? Add more listing videos for ${EXTRA_VIDEO_PRICE} each, on any plan</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] bg-white px-7 py-5">
            <p className="text-[15px]">
              <strong className="font-semibold">Virtual staging</strong>{" "}
              <span className="text-ink-soft">· free previews, included in every plan, or $5 per photo without one</span>
            </p>
            <Link href="/login" className="text-[15px] font-semibold text-ink underline underline-offset-4">Stage a photo</Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className={`bg-white py-16 sm:py-20 ${pad}`}>
        <div className="mx-auto flex max-w-[1000px] flex-col gap-6">
          <h2 data-split className={`${h2} text-center`}>Questions</h2>
          <div className="grid gap-x-12 sm:grid-cols-2">
            {FAQ.map(([q, a]) => (
              <details key={q} className="group border-b border-line py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[17px] font-semibold">
                  {q}
                  <span aria-hidden="true" className="grid h-7 w-7 flex-none place-items-center rounded-full bg-gold-soft text-gold-deep transition group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2.5 text-[15px] leading-[1.65] text-ink-soft">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Closing */}
      <section className={`py-16 sm:py-24 ${pad}`}>
        <div className={`${wrap} flex flex-col items-center gap-6 rounded-[40px] bg-gold-soft px-6 py-14 text-center sm:px-12 sm:py-20`}>
          <h2 data-split className="max-w-[820px] font-display text-[clamp(38px,4.8vw,64px)] font-normal leading-[1.06] text-balance">
            Your next listing deserves a walkthrough.
          </h2>
          <p className="text-lg text-ink-soft">Try Starter free for 30 days. Cancel anytime.</p>
          <div className="flex flex-wrap justify-center gap-3.5">
            <Link href="/login" className={btnCta}>
              <span className="grid h-7 w-7 place-items-center rounded-full bg-white"><GoogleIcon /></span>
              Start with Google
            </Link>
            <Link href="/login" className={btnWhite}>Use my email</Link>
          </div>
        </div>
      </section>

      <HomeMotion />
      <footer className={`pb-10 ${pad}`}>
        <div className={`${wrap} flex flex-wrap items-center justify-between gap-5 border-t border-line pt-8 text-sm text-ink-soft`}>
          <Logo size={24} />
          <span>© {new Date().getFullYear()} Tourvo · KGB Marketing LLC · Texas</span>
          <span className="flex gap-5">
            <Link href="/terms" className="hover:text-gold">Terms</Link>
            <Link href="/privacy" className="hover:text-gold">Privacy</Link>
            <Link href="/login" className="hover:text-gold">Sign in</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}
