"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import Link from "next/link";
import { Logo } from "@/components/Logo";

// Turn on once Google sign-in is set up in Supabase: Vercel variable NEXT_PUBLIC_GOOGLE_AUTH=1
const GOOGLE_ON = process.env.NEXT_PUBLIC_GOOGLE_AUTH === "1";

// Common misspellings of big email providers (catches sign-ups like "...@iutlook.com" that can never get the code)
const DOMAIN_FIXES: Record<string, string> = {
  "gmial.com": "gmail.com", "gmal.com": "gmail.com", "gmaill.com": "gmail.com", "gamil.com": "gmail.com", "gmail.co": "gmail.com",
  "gmail.con": "gmail.com", "gnail.com": "gmail.com", "gmai.com": "gmail.com",
  "iutlook.com": "outlook.com", "outlok.com": "outlook.com", "outllook.com": "outlook.com", "outlook.con": "outlook.com", "otulook.com": "outlook.com",
  "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.con": "yahoo.com", "yhoo.com": "yahoo.com",
  "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.con": "hotmail.com",
  "icloud.con": "icloud.com", "iclod.com": "icloud.com",
};
function fixDomain(email: string): string | null {
  const m = email.trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  const fixed = m && DOMAIN_FIXES[m[2]];
  return fixed ? `${m[1]}@${fixed}` : null;
}

function LoginForm() {
  const params = useSearchParams();
  const router = useRouter();
  const next = params.get("next") || "/dashboard";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const suggestion = fixDomain(email);

  async function google() {
    setGoogleBusy(true);
    setMessage("");
    const { error } = await supabase().auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}` },
    });
    if (error) {
      setGoogleBusy(false);
      setState("error");
      setMessage(error.message);
    }
  }

  // The 6-digit code works on any device, even when the link opens in another browser.
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setVerifying(true);
    setMessage("");
    // A brand-new account's first email is a "confirm signup" code, which Supabase checks under a different type
    const token = code.replace(/\s+/g, "");
    let { error } = await supabase().auth.verifyOtp({ email: email.trim(), token, type: "email" });
    if (error) ({ error } = await supabase().auth.verifyOtp({ email: email.trim(), token, type: "signup" }));
    setVerifying(false);
    if (error) setMessage(/expired|invalid/i.test(error.message)
      ? "That code didn't work. It may be from an older email: tap \"send a new code\" below and use the newest email only."
      : error.message);
    else router.replace(safeNext);
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const redirect = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
    // the email's link may not carry ?next (it depends on the email template), so remember it here too
    try { localStorage.setItem("tourvo_next", safeNext); } catch { /* fine */ }
    const { error } = await supabase().auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: redirect },
    });
    if (error) {
      setState("error");
      setMessage(/rate limit|security purposes/i.test(error.message)
        ? "We just sent you a code. Please wait a minute before asking for another one."
        : error.message);
    } else {
      setState("sent");
      setMessage("");
      startCooldown();
    }
  }

  function startCooldown() {
    setResendIn(30);
    const t = setInterval(() => setResendIn((n) => { if (n <= 1) { clearInterval(t); return 0; } return n - 1; }), 1000);
  }

  async function resend() {
    setMessage("");
    const { error } = await supabase().auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}` },
    });
    if (error) setMessage(error.message);
    else { setMessage("Sent a new code. Use the newest email."); startCooldown(); }
  }

  return (
    <div className="w-full max-w-sm">
      {safeNext.startsWith("/share/") ? (
        <>
          <p className="eyebrow">Your videos are ready</p>
          <h1 className="mt-3 font-display text-5xl leading-none">Sign in to see them</h1>
          <p className="mt-3 text-sm text-ink-soft">Make your free Tourvo account to watch and download your listing videos. No password needed.</p>
        </>
      ) : (
        <>
          <p className="eyebrow">Welcome</p>
          <h1 className="mt-3 font-display text-5xl leading-none">Sign in</h1>
          <p className="mt-3 text-sm text-ink-soft">No password needed. New here? This creates your free account.</p>
        </>
      )}
      {state !== "sent" && GOOGLE_ON && (
        <>
          <button type="button" onClick={google} disabled={googleBusy} className="btn-ghost mt-8 min-h-14 w-full border-2 border-ink text-base font-semibold">
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            {googleBusy ? "Opening Google…" : "Continue with Google"}
          </button>
          <div className="my-5 flex items-center gap-3 text-xs text-ink-soft">
            <span className="h-px flex-1 bg-line" />
            or use your email
            <span className="h-px flex-1 bg-line" />
          </div>
        </>
      )}
      {state === "sent" ? (
        <form onSubmit={verify} className="mt-6 space-y-4">
          <div className="rounded-2xl bg-gold-soft p-4 text-sm leading-relaxed">
            <p>We emailed a 6-digit code to <strong>{email}</strong>. Type it below to finish. It works for 10 minutes.</p>
            <p className="mt-2 text-ink-soft">
              Not seeing it? Check your spam or junk folder.{" "}
              <button type="button" className="font-semibold text-ink underline underline-offset-2"
                onClick={() => { setState("idle"); setCode(""); setMessage(""); }}>
                Wrong email? Change it
              </button>
            </p>
          </div>
          <div>
            <label htmlFor="code" className="label">
              Code from the email
            </label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6,8}"
              maxLength={8}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="input text-center text-lg tracking-[0.4em]"
              placeholder="123456"
              autoFocus
            />
          </div>
          <button type="submit" className="btn-primary w-full" disabled={verifying || code.length < 6}>
            {verifying ? "Checking…" : "Sign in"}
          </button>
          {message && <p className={`text-sm ${/^Sent a new code/.test(message) ? "text-ink-soft" : "text-danger"}`}>{message}</p>}
          <button type="button" className="w-full text-center text-sm text-ink-soft underline disabled:no-underline disabled:opacity-60"
            disabled={resendIn > 0} onClick={resend}>
            {resendIn > 0 ? `Didn't get it? You can ask for a new code in ${resendIn}s` : "Didn't get it? Send a new code"}
          </button>
        </form>
      ) : (
        <form onSubmit={send} className={`space-y-4 ${GOOGLE_ON ? "" : "mt-8"}`}>
          <div>
            <label htmlFor="email" className="label">
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input"
              placeholder="you@brokerage.com"
            />
            {suggestion && (
              <p className="mt-2 text-sm text-ink-soft">
                Did you mean{" "}
                <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={() => setEmail(suggestion)}>
                  {suggestion}
                </button>
                ?
              </p>
            )}
          </div>
          <button type="submit" className="btn-primary w-full" disabled={state === "sending"}>
            {state === "sending" ? "Sending…" : "Email me a code"}
          </button>
          {state === "error" && <p className="text-sm text-danger">{message}</p>}
        </form>
      )}
      <p className="mt-8 text-xs leading-relaxed text-muted">
        By continuing, you agree to our{" "}
        <Link href="/terms" className="underline hover:text-ink">Terms of Service</Link> and{" "}
        <Link href="/privacy" className="underline hover:text-ink">Privacy Policy</Link>.
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <aside
        className="relative hidden flex-col justify-between bg-night bg-cover bg-center p-12 text-white lg:flex"
        style={{
          backgroundImage:
            "linear-gradient(180deg,rgba(6,16,30,.55) 0%,rgba(6,16,30,.1) 40%,rgba(6,16,30,.8) 100%),url(/home/living.jpg)",
        }}
      >
        <Link href="/" aria-label="Tourvo home">
          <Logo size={34} light />
        </Link>
        <div>
          <p className="font-display text-6xl leading-[0.95]">
            Your listing,
            <br />
            <span className="italic">in motion.</span>
          </p>
          <p className="mt-5 max-w-sm text-[#E7E7E4]">Cinematic walkthrough videos from your listing photos, branded for you.</p>
        </div>
      </aside>
      <main className="flex flex-col px-5 py-8 sm:px-10">
        <Link href="/" className="lg:hidden" aria-label="Tourvo home">
          <Logo size={30} />
        </Link>
        <div className="flex flex-1 items-center justify-center py-10">
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
        <p className="text-center text-xs text-muted">Sign up free. Pick a plan when you make your first video.</p>
      </main>
    </div>
  );
}
