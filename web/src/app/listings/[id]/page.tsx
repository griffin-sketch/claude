"use client";

import { svgToPng } from "@/lib/svgToPng";
import { use, useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import { PostToInstagram } from "@/components/PostToInstagram";
import { AppShell } from "@/components/AppShell";
import { PayPanel } from "@/components/PayPanel";
import { fileExt, signedUrl, supabase } from "@/lib/supabase";
import { EFFECTS, HOOKS, STAGE_ROOMS, STAGE_STYLES, MUSIC, MIN_PHOTOS, REDO_LIMIT, ROOM_SUGGESTIONS, TEMPLATES, PACES, POST_TO, TRANSITIONS } from "@/lib/config";
import { STATUS_LABEL, type Effect, type Listing, type Render, type Shot } from "@/lib/types";
import { CropEditor, CroppedImg } from "@/components/CropEditor";
import { packPlan, REEL_MAX, REEL_MIN, walkthroughOrder } from "@/lib/pack";
import { describeMove } from "@/lib/camera";
import { CameraControl } from "@/components/CameraControl";
import { EffectPicker } from "@/components/EffectPicker";
import { EndFramePicker } from "@/components/EndFramePicker";
import { api } from "@/lib/api";
import { useMaxPhotos, usePrivateTemplates } from "@/lib/useMaxPhotos";
import { OWNER_MAX_PHOTOS } from "@/lib/config";
import { PhotoLinkImport } from "@/components/PhotoLinkImport";
import { HolidayDecor, undoDecor } from "@/components/HolidayDecor";

const ACTIVE = new Set(["queued", "generating", "rendering"]);
const REEL_ORDER = ["host_preview", "tour", "tour_headline", "teaser", "just_listed", "price_reveal", "top_features", "build_up", "staged", "open_house"];
const REEL_LABEL: Record<string, string> = {
  host_preview: "Preview: you as the host", tour: "Full walkthrough", tour_headline: "Full walkthrough · with headline",
  teaser: "15-second teaser",
  just_listed: "Just Listed",
  price_reveal: "Guess the price",
  top_features: "Top features",
  build_up: "Built from the ground up",
  staged: "Virtually staged",
  open_house: "Open house",
  mls: "MLS version (unbranded)",
};

type StepId = "photos" | "arrange" | "motion" | "style" | "details" | "checkout" | "clips" | "videos";
const STEPS: { id: StepId; name: string }[] = [
  { id: "photos", name: "Upload photos" },
  { id: "arrange", name: "Order & rooms" },
  { id: "motion", name: "Effects" },
  { id: "style", name: "Look & music" },
  { id: "details", name: "Home details" },
  { id: "checkout", name: "Review & pay" },
  { id: "clips", name: "Approve clips" },
  { id: "videos", name: "Your videos" },
];

function stepAllowed(st: StepId, status: Listing["status"], photos: number): boolean {
  if (status === "draft" || status === "failed") {
    if (st === "photos") return true;
    if (st === "clips" || st === "videos") return false;
    return photos >= MIN_PHOTOS;
  }
  if (status === "queued" || status === "generating") return st === "clips";
  if (status === "review") return ["arrange", "motion", "style", "details", "clips"].includes(st);
  return st === "videos"; // rendering, done
}

function defaultStep(l: Listing, photos: number): StepId {
  if (l.status === "draft" || l.status === "failed") {
    if (photos < MIN_PHOTOS) return "photos";
    try {
      const saved = localStorage.getItem(`tourvo-step-${l.id}`) as StepId | null;
      if (saved && stepAllowed(saved, l.status, photos)) return saved;
    } catch {}
    return "arrange";
  }
  if (l.status === "rendering" || l.status === "done") return "videos";
  return "clips";
}

function Editor({ id, user }: { id: string; user: User }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  // the owner's own account can use more photos (the server checks this too)
  const MAX_PHOTOS = useMaxPhotos();
  const privateTemplates = usePrivateTemplates();
  const redosLeft = Math.max(0, REDO_LIMIT - shots.reduce((a, s) => a + (s.user_redos ?? 0), 0));
  const [renders, setRenders] = useState<Render[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [clips, setClips] = useState<Record<string, string>>({});
  const [videos, setVideos] = useState<Record<string, { play: string; download: string }>>({});
  // every build is kept as a version (V1, V2, ...); show the latest unless another is picked
  const versions = useMemo(() => [...new Set(renders.map((r) => r.version ?? 1))].sort((a, b) => a - b), [renders]);
  const [pickedVersion, setPickedVersion] = useState<number | null>(null);
  const version = pickedVersion && versions.includes(pickedVersion) ? pickedVersion : versions[versions.length - 1] ?? 1;
  const sortedRenders = useMemo(
    () =>
      renders.filter((r) => (r.version ?? 1) === version).sort(
        (a, b) =>
          REEL_ORDER.indexOf(a.kind ?? "tour") - REEL_ORDER.indexOf(b.kind ?? "tour") ||
          (a.format === "16:9" ? -1 : 1) - (b.format === "16:9" ? -1 : 1),
      ),
    [renders, version],
  );
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);   // "all" or a shot id while the AI names rooms
  const [nameStyle, setNameStyle] = useState("classic");
  const [nameError, setNameError] = useState("");
  const sb = supabase();

  /** Let the AI look at the photos and write the room names (all of them, or one photo). */
  async function nameRooms(shotId?: string, style = nameStyle) {
    setNameStyle(style);
    setNaming(shotId ?? "all");
    setNameError("");
    try {
      const res = await api<{ rooms?: { id: string; label: string; sub: string }[] }>("/api/rooms", { listingId: id, style, shotId });
      const byId = new Map((res.rooms ?? []).map((r) => [r.id, r]));
      setShots((prev) => prev.map((s) => (byId.has(s.id) ? { ...s, label: byId.get(s.id)!.label, sub: byId.get(s.id)!.sub } : s)));
    } catch (e) {
      setNameError((e as Error).message);
    }
    setNaming(null);
  }

  /** Name only the photos that don't have a room name yet (skips the opening shot). */
  async function nameBlank(style = nameStyle) {
    const blank = shots.filter((s, i) => i > 0 && !(s.label ?? "").trim());
    for (const sh of blank) await nameRooms(sh.id, style);
  }

  const load = useCallback(async () => {
    const [{ data: l, error: le }, { data: s }, { data: r }] = await Promise.all([
      sb.from("listings").select("*").eq("id", id).single(),
      sb.from("shots").select("*").eq("listing_id", id).order("position"),
      sb.from("renders").select("*").eq("listing_id", id).order("created_at", { ascending: false }),
    ]);
    if (le || !l) {
      setError("Listing not found.");
      return;
    }
    setListing(l as Listing);
    setShots((s as Shot[]) ?? []);
    setRenders((r as Render[]) ?? []);
  }, [id, sb]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    load();
  }, [load]);

  // Just back from Stripe Checkout: Stripe tells us about the payment a few seconds later.
  const [awaitingPayment, setAwaitingPayment] = useState(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("paid") === "1",
  );
  useEffect(() => {
    if (!awaitingPayment) return;
    if (listing && listing.status !== "draft" && listing.status !== "failed") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- payment landed
      setAwaitingPayment(false);
      window.history.replaceState(null, "", window.location.pathname);
      return;
    }
    const t = setInterval(load, 3000);
    const stop = setTimeout(() => setAwaitingPayment(false), 60000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [awaitingPayment, listing, load]);

  // Poll while the worker is busy.
  const remaking = shots.some((s) => ["redo", "generating"].includes(s.clip_status) || ["redo", "generating"].includes(s.vclip_status ?? ""));
  useEffect(() => {
    if (!listing || !(ACTIVE.has(listing.status) || (listing.status === "review" && remaking))) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [listing, load, remaking]);

  // Signed URLs for photo thumbnails, clips and finished videos.
  useEffect(() => {
    const need = [...new Set(shots.flatMap((s) => [s.photo_path, s.end_photo_path ?? "", s.via_photo_path ?? ""]))].filter((p) => p && !thumbs[p]);
    if (need.length) {
      sb.storage
        .from("photos")
        .createSignedUrls(need, 3600)
        .then(({ data }) => {
          if (!data) return;
          setThumbs((prev) => {
            const next = { ...prev };
            data.forEach((d) => d.path && d.signedUrl && (next[d.path] = d.signedUrl));
            return next;
          });
        });
    }
    const needClips = shots
      .flatMap((s) => [s.clip_path, s.vclip_status === "ready" ? s.vclip_path : null])
      .filter((p): p is string => !!p && !clips[p]);
    if (needClips.length) {
      sb.storage
        .from("clips")
        .createSignedUrls(needClips, 3600)
        .then(({ data }) => {
          if (!data) return;
          setClips((prev) => {
            const next = { ...prev };
            data.forEach((d) => d.path && d.signedUrl && (next[d.path] = d.signedUrl));
            return next;
          });
        });
    }
  }, [shots, thumbs, clips, sb]);

  useEffect(() => {
    sortedRenders.forEach(async (r) => {
      if (videos[r.video_path]) return;
      const name = `${(listing?.address || "listing").replace(/[^a-z0-9]+/gi, "-")}-${r.format === "9:16" ? "vertical" : "16x9"}.mp4`;
      const [play, download] = await Promise.all([
        signedUrl("videos", r.video_path),
        signedUrl("videos", r.video_path, 3600, name),
      ]);
      if (play && download) setVideos((prev) => ({ ...prev, [r.video_path]: { play, download } }));
    });
  }, [sortedRenders, videos, listing?.address]);

  const editable = listing?.status === "draft" || listing?.status === "failed";
  const reorderable = editable || listing?.status === "review";
  const [dragOver, setDragOver] = useState<number | null>(null);
  const labelsEditable = editable || listing?.status === "review" || listing?.status === "done";
  const [dropping, setDropping] = useState(false);
  const [fxFor, setFxFor] = useState<string | null>(null); // the photo whose effects sheet is open
  const [cropFor, setCropFor] = useState<string | null>(null); // the photo whose crop tool is open
  const [preview, setPreview] = useState<"wide" | "tall">("wide"); // which clips the review shows
  const [reelEdit, setReelEdit] = useState<{ kind: string; ids: string[] } | null>(null); // a short video's photo picker
  useEffect(() => {
    if (!fxFor) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setFxFor(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [fxFor]);

  // Which step is open. Follows the listing's status (paying moves you to clips, etc.); while a draft, the
  // last step you were on is remembered on this device.
  const [step, setStep] = useState<StepId>("photos");
  const [stepFor, setStepFor] = useState("");
  if (listing && stepFor !== `${listing.id}:${listing.status}`) {
    setStepFor(`${listing.id}:${listing.status}`);
    setStep(defaultStep(listing, shots.length));
  }
  function go(st: StepId) {
    setStep(st);
    try { localStorage.setItem(`tourvo-step-${id}`, st); } catch {}
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveListing(patch: Partial<Listing>) {
    if (!listing) return;
    setListing({ ...listing, ...patch });
    const { error } = await sb.from("listings").update(patch).eq("id", id);
    if (error) setError(error.message);
  }

  async function saveShot(shot: Shot, patch: Partial<Shot>) {
    // Changing a setting (effect, camera move, staging...) remakes the tall clip too, so both match. A plain Redo
    // only remakes the wide clip; the tall one has its own Redo in the Tall preview.
    const settingChange = Object.keys(patch).some((k) => !["clip_status", "approved"].includes(k));
    if (patch.clip_status === "redo" && settingChange && ["ready", "generating", "failed"].includes(shot.vclip_status ?? "")) {
      patch = { ...patch, vclip_status: "redo" };
    }
    // A new take the customer asks for uses one of the listing's redos (remaking a failed clip is free).
    const counts = patch.clip_status === "redo" && !["redo", "failed"].includes(shot.clip_status);
    if (counts && redosLeft <= 0) {
      setError(`You've used all ${REDO_LIMIT} redos for this listing.`);
      return;
    }
    const local = counts ? { ...patch, user_redos: (shot.user_redos ?? 0) + 1 } : patch;
    setShots((prev) => prev.map((s) => (s.id === shot.id ? { ...s, ...local } : s)));
    const { error } = await sb.from("shots").update(patch).eq("id", shot.id);
    if (error) {
      setError(error.message);
      load();
    }
  }

  async function addPhotos(files: FileList) {
    const room = MAX_PHOTOS - shots.length;
    const list = Array.from(files).filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name)).slice(0, room);
    if (!list.length) return;
    setUploading(list.length);
    let pos = shots.length ? Math.max(...shots.map((s) => s.position)) + 1 : 0;
    const added: Shot[] = [];
    for (const f of list) {
      const path = `${user.id}/${id}/${crypto.randomUUID()}.${fileExt(f.name)}`;
      const up = await sb.storage.from("photos").upload(path, f, { contentType: f.type || undefined });
      if (up.error) {
        setError(`${f.name}: ${up.error.message}`);
        setUploading((n) => n - 1);
        continue;
      }
      const { data, error } = await sb
        .from("shots")
        .insert({ listing_id: id, position: pos++, photo_path: path, label: shots.length + added.length === 0 ? "" : "" })
        .select("*")
        .single();
      if (error || !data) setError(error?.message ?? "Could not save photo.");
      else {
        added.push(data as Shot);
        setThumbs((prev) => ({ ...prev, [path]: URL.createObjectURL(f) }));
      }
      setUploading((n) => n - 1);
    }
    setShots((prev) => [...prev, ...added]);
  }

  // After clips are made: upload a new photo and make just its clip. It goes at the end; the other clips stay as they are.
  async function addClip(file: File) {
    if (shots.length >= MAX_PHOTOS) return setError(`A listing can have up to ${MAX_PHOTOS} photos.`);
    setUploading(1);
    const path = `${user.id}/${id}/${crypto.randomUUID()}.${fileExt(file.name)}`;
    const up = await sb.storage.from("photos").upload(path, file, { contentType: file.type || undefined });
    if (up.error) { setUploading(0); return setError(`${file.name}: ${up.error.message}`); }
    const pos = shots.length ? Math.max(...shots.map((s) => s.position)) + 1 : 0;
    const { data, error } = await sb.from("shots")
      .insert({ listing_id: id, position: pos, photo_path: path, label: "", clip_status: "redo" }).select("*").single();
    setUploading(0);
    if (error || !data) return setError(error?.message ?? "Could not add the photo.");
    setThumbs((prev) => ({ ...prev, [path]: URL.createObjectURL(file) }));
    setShots((prev) => [...prev, data as Shot]);
  }

  // Save a new play order. Clips stay attached to their photo, so reordering never remakes anything.
  async function saveOrder(next: Shot[]) {
    const before = new Map(shots.map((s) => [s.id, s.position]));
    const renumbered = next.map((s, i) => ({ ...s, position: i }));
    setShots(renumbered);
    const changed = renumbered.filter((s) => before.get(s.id) !== s.position);
    const res = await Promise.all(changed.map((s) => sb.from("shots").update({ position: s.position }).eq("id", s.id)));
    const bad = res.find((r) => r.error);
    if (bad?.error) setError(bad.error.message);
  }

  function moveTo(from: number, to: number) {
    if (from === to || to < 0 || to >= shots.length) return;
    const next = [...shots];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    saveOrder(next);
  }

  async function remove(shot: Shot) {
    setShots((prev) => prev.filter((s) => s.id !== shot.id));
    await sb.from("shots").delete().eq("id", shot.id);
    await sb.storage.from("photos").remove([shot.photo_path, ...(shot.original_photo_path ? [shot.original_photo_path] : [])]);
  }

  async function setStatus(status: Listing["status"]) {
    setBusy(true);
    setError("");
    const { error } = await sb.from("listings").update({ status }).eq("id", id);
    setBusy(false);
    if (error) setError(error.message);
    else load();
  }

  // A new take of just the tall (Reels) clip. Uses one redo unless the tall clip had failed.
  async function redoTall(shot: Shot) {
    const counts = shot.vclip_status !== "failed";
    if (counts && redosLeft <= 0) return setError(`You've used all ${REDO_LIMIT} redos for this listing.`);
    setShots((prev) => prev.map((x) => (x.id === shot.id ? { ...x, vclip_status: "redo", user_redos: (x.user_redos ?? 0) + (counts ? 1 : 0) } : x)));
    const { error } = await sb.from("shots").update({ vclip_status: "redo" }).eq("id", shot.id);
    if (error) {
      setError(error.message);
      load();
    }
  }

  async function redo(shot: Shot) {
    await saveShot(shot, { clip_status: "redo", approved: false });
  }

  const missing = useMemo(() => {
    const m: string[] = [];
    if (!listing) return m;
    if (!listing.address.trim()) m.push("the street address");
    if (shots.length < MIN_PHOTOS) m.push(`at least ${MIN_PHOTOS} photos`);
    if (shots.length > MAX_PHOTOS) m.push(`no more than ${MAX_PHOTOS} photos (remove ${shots.length - MAX_PHOTOS})`);
    if (!listing.formats.length) m.push("a video format");
    return m;
  }, [listing, shots.length, MAX_PHOTOS]);

  if (error && !listing) return <p className="text-sm text-danger">{error}</p>;
  if (!listing) return <p className="text-sm text-ink-soft">Loading…</p>;

  const readyCount = shots.filter((s) => s.clip_status === "ready").length;
  const plan = packPlan(listing, shots);
  const startAt = shots.reduce<number[]>((acc, s, i) => {
    const prev = i ? acc[i - 1] + (shots[i - 1].effect && ["build", "staging", "dusk"].includes(shots[i - 1].effect) ? 5 : 4.6) - 0.6 : 0;
    return [...acc, prev];
  }, []);
  const stillWorking = shots.some((s) => ["queued", "generating", "redo"].includes(s.clip_status) || ["redo", "generating"].includes(s.vclip_status ?? ""));

  const status = listing.status;
  const cropShot = cropFor ? shots.find((x) => x.id === cropFor) : undefined;
  const ok = (st: StepId) => stepAllowed(st, status, shots.length);
  const idx = STEPS.findIndex((x) => x.id === step);
  const prevStep = STEPS.slice(0, idx).reverse().find((x) => ok(x.id));
  const nextStep = STEPS.slice(idx + 1).find((x) => ok(x.id));
  const nextBlocked =
    (step === "photos" && shots.length < MIN_PHOTOS) ||
    (step === "details" && (!listing.address.trim() || !listing.formats.length));
  const nextHint =
    step === "photos" && shots.length < MIN_PHOTOS
      ? `Add at least ${MIN_PHOTOS} photos to continue.`
      : step === "details" && !listing.address.trim()
        ? "Add the street address to continue."
        : step === "details" && !listing.formats.length
          ? "Pick at least one format to continue."
          : "";

  const fxIndex = shots.findIndex((x) => x.id === fxFor);
  const fxShot = fxIndex >= 0 ? shots[fxIndex] : null;

  const thumb = (sh: Shot, i: number, playClip: boolean) => (
    <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-line sm:w-56">
      {playClip && sh.clip_path && clips[sh.clip_path] ? (
        <video src={clips[sh.clip_path]} muted loop autoPlay playsInline className="h-full w-full object-cover" />
      ) : thumbs[sh.photo_path] ? (
        <img src={thumbs[sh.photo_path]} alt="" className="h-full w-full object-cover" />
      ) : null}
      <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">
        #{i + 1} · {fmtTime(startAt[i] ?? 0)}
      </span>
      {playClip && <ClipBadge status={sh.clip_status} />}
      {(sh.move || "auto") !== "auto" && (
        <span title={`Camera: ${describeMove(sh.move).text}`}
          className="absolute bottom-2 left-2 grid h-7 w-7 place-items-center rounded-full bg-black/70 text-base text-white">
          {describeMove(sh.move).icon}
        </span>
      )}
    </div>
  );

  // What the tall videos show for this photo: its own tall clip, or (photos past the first 8) the wide clip cut to 9:16.
  const tallThumb = (sh: Shot, i: number) => {
    const own = sh.vclip_status && sh.vclip_status !== "none";
    const focus = sh.crop ? `${(sh.crop.x + sh.crop.w / 2) * 100}% ${(sh.crop.y + sh.crop.h / 2) * 100}%` : undefined;
    const src = own ? (sh.vclip_status === "ready" && sh.vclip_path ? clips[sh.vclip_path] : undefined) : sh.clip_path ? clips[sh.clip_path] : undefined;
    return (
      <div className="relative aspect-[9/16] w-32 shrink-0 overflow-hidden rounded-lg bg-line sm:w-36">
        {src ? (
          <video key={src} src={src} muted loop autoPlay playsInline className="h-full w-full object-cover" style={own ? undefined : { objectPosition: focus }} />
        ) : (
          <CroppedImg src={thumbs[sh.photo_path]} crop={sh.crop} />
        )}
        <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">#{i + 1}</span>
        {own && sh.vclip_status !== "ready" && (
          <span className="absolute inset-x-2 bottom-2 rounded-full bg-black/75 px-2 py-1 text-center text-[11px] font-semibold text-white">
            {sh.vclip_status === "failed" ? "Tall clip failed" : "Making tall clip…"}
          </span>
        )}
      </div>
    );
  };

  const motionControls = (sh: Shot, i: number, inline = false) => (
    <>
      <EffectPicker
        inline={inline}
        value={(sh.effect ?? "none") as Effect}
        review={status === "review"}
        onPick={(effect) => saveShot(sh, status === "review" ? { effect, clip_status: "redo" } : { effect })}
      />
      {sh.effect === "frames" && (
        <EndFramePicker
          shot={sh}
          shots={shots}
          thumbs={thumbs}
          review={status === "review"}
          onPick={(end_photo_path) =>
            saveShot(sh, status === "review" ? { end_photo_path, clip_status: "redo" } : { end_photo_path })}
          onPickVia={(via_photo_path) =>
            saveShot(sh, status === "review" ? { via_photo_path, clip_status: "redo" } : { via_photo_path })}
          onUpload={async (f) => {
            const path = `${user.id}/${id}/end-${crypto.randomUUID()}.${fileExt(f.name)}`;
            const up = await sb.storage.from("photos").upload(path, f, { contentType: f.type || undefined });
            if (up.error) return setError(up.error.message);
            setThumbs((prev) => ({ ...prev, [path]: URL.createObjectURL(f) }));
            await saveShot(sh, status === "review" ? { end_photo_path: path, clip_status: "redo" } : { end_photo_path: path });
          }}
          onUploadVia={async (f) => {
            const path = `${user.id}/${id}/via-${crypto.randomUUID()}.${fileExt(f.name)}`;
            const up = await sb.storage.from("photos").upload(path, f, { contentType: f.type || undefined });
            if (up.error) return setError(up.error.message);
            setThumbs((prev) => ({ ...prev, [path]: URL.createObjectURL(f) }));
            await saveShot(sh, status === "review" ? { via_photo_path: path, clip_status: "redo" } : { via_photo_path: path });
          }}
        />
      )}
      {sh.effect === "staging" && (
        <div className="grid grid-cols-2 gap-2 sm:col-span-2">
          <label>
            <span className="label">Furniture style</span>
            <select className="input py-2" value={sh.stage_style ?? "modern"}
              onChange={(e) => saveShot(sh, status === "review" ? { stage_style: e.target.value, clip_status: "redo" } : { stage_style: e.target.value })}>
              {STAGE_STYLES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label>
            <span className="label">Room</span>
            <select className="input py-2" value={sh.stage_room ?? "auto"}
              onChange={(e) => saveShot(sh, status === "review" ? { stage_room: e.target.value, clip_status: "redo" } : { stage_room: e.target.value })}>
              {STAGE_ROOMS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
        </div>
      )}
      <CameraControl
        shot={sh}
        photo={thumbs[sh.photo_path]}
        disabled={sh.effect === "reveal"}
        review={status === "review"}
        onSave={(move) => saveShot(sh, status === "review" ? { move, clip_status: "redo" } : { move })}
      />
    </>
  );

  const reelEditable = editable || status === "review";
  // After clips are made, a new crop on a photo that has its own Reels clip remakes that clip (one redo).
  const reelRemake = (sh: Shot) => status === "review" && ["ready", "generating", "failed"].includes(sh.vclip_status ?? "none");
  async function saveCrop(sh: Shot, c: Shot["crop"]) {
    if (JSON.stringify(c ?? null) === JSON.stringify(sh.crop ?? null)) return;
    const remake = reelRemake(sh);
    const counts = remake && sh.vclip_status !== "failed";
    if (counts && redosLeft <= 0) {
      setError(`You've used all ${REDO_LIMIT} redos for this listing.`);
      return;
    }
    const patch: Partial<Shot> = remake ? { crop: c, vclip_status: "redo" } : { crop: c };
    setShots((prev) => prev.map((x) => (x.id === sh.id ? { ...x, ...patch, user_redos: (x.user_redos ?? 0) + (counts ? 1 : 0) } : x)));
    const { error } = await sb.from("shots").update(patch).eq("id", sh.id);
    if (error) {
      setError(error.message);
      load();
    }
  }
  const objPos = (sh: Shot) => (sh.crop ? `${(sh.crop.x + sh.crop.w / 2) * 100}% ${(sh.crop.y + sh.crop.h / 2) * 100}%` : undefined);
  function saveReel(kind: string, ids: string[] | null) {
    const next = { ...(listing?.reel_shots ?? {}) };
    if (ids) next[kind] = ids;
    else delete next[kind];
    saveListing({ reel_shots: next });
    setReelEdit(null);
  }
  const packSection = shots.length >= 3 && (
    <section className="card p-4 sm:p-6">
      <h2 className="font-display text-2xl">The videos you&apos;ll get</h2>
      <p className="mb-5 mt-1 text-sm text-ink-soft">
        {plan.length} videos from one listing, each with its own style, ready to post. The numbers match your photo order.
        {reelEditable && " We pick the photos for each short video. Tap Change photos to choose them and their order yourself, or Crop on any photo to choose what the tall videos show."}
      </p>
      <ol className="space-y-4">
        {plan.map((pl) => {
          const editing = reelEdit?.kind === pl.kind && pl.kind !== "tour";
          const max = REEL_MAX[pl.kind] ?? 15;
          const pool = shots.filter((x) => (pl.kind === "build_up" ? x.effect === "build" : pl.kind === "staged" ? x.effect === "staging" : true));
          const picked = editing ? reelEdit!.ids.map((i) => shots.find((x) => x.id === i)).filter((x): x is Shot => !!x) : pl.shots;
          const move = (from: number, to: number) => {
            if (!reelEdit || to < 0 || to >= reelEdit.ids.length) return;
            const ids = [...reelEdit.ids];
            const [it] = ids.splice(from, 1);
            ids.splice(to, 0, it);
            setReelEdit({ ...reelEdit, ids });
          };
          return (
            <li key={pl.kind + pl.format} className={`rounded-xl border p-4 ${editing ? "border-ink" : "border-line"}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="font-semibold">
                  {pl.name}
                  {pl.custom && !editing && <span className="ml-2 rounded-full bg-gold-soft px-2 py-0.5 text-[11px] font-semibold">Your picks</span>}
                </span>
                <span className="text-xs text-muted">
                  {pl.format === "9:16" ? "Tall" : "Wide"} · about {pl.seconds} seconds
                </span>
              </div>
              <p className="mt-0.5 text-sm text-ink-soft">{pl.style}</p>
              {editing && (
                <p className="mt-2 text-xs text-muted">
                  Plays left to right. Use the arrows to reorder, ✕ to take a photo out, and tap a photo below to add it. {REEL_MIN} to {max} photos.
                </p>
              )}
              <div className="-mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1">
                {picked.map((sh, k) => (
                  <div key={sh.id + k} className="relative w-20 shrink-0 sm:w-24">
                    <div className={`relative overflow-hidden rounded-md bg-line ${pl.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`}>
                      {pl.format === "9:16"
                        ? <CroppedImg src={thumbs[sh.photo_path]} crop={sh.crop} />
                        : thumbs[sh.photo_path] && <img src={thumbs[sh.photo_path]} alt="" className="h-full w-full object-cover" />}
                      {pl.format === "9:16" && reelEditable && !editing && thumbs[sh.photo_path] && (
                        <button type="button" onClick={() => setCropFor(sh.id)} aria-label={`Crop photo ${shots.indexOf(sh) + 1} for Reels`}
                          className="absolute bottom-1 left-1 right-1 rounded-full bg-white/95 py-1 text-[10px] font-semibold text-ink shadow hover:bg-white">
                          {sh.crop ? "Cropped" : "Crop"}
                        </button>
                      )}
                    </div>
                    <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                      #{shots.indexOf(sh) + 1}
                    </span>
                    {editing && (
                      <>
                        <button type="button" aria-label="Take out" onClick={() => setReelEdit({ ...reelEdit!, ids: reelEdit!.ids.filter((_, j) => j !== k) })}
                          className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-black/70 text-[11px] text-white hover:bg-black">✕</button>
                        <span className="absolute bottom-7 left-0 right-0 flex justify-center gap-1">
                          <button type="button" aria-label="Earlier" disabled={k === 0} onClick={() => move(k, k - 1)}
                            className="grid h-7 w-7 place-items-center rounded-full bg-white text-ink shadow disabled:opacity-40">‹</button>
                          <button type="button" aria-label="Later" disabled={k === picked.length - 1} onClick={() => move(k, k + 1)}
                            className="grid h-7 w-7 place-items-center rounded-full bg-white text-ink shadow disabled:opacity-40">›</button>
                        </span>
                      </>
                    )}
                    <span className="mt-1 block truncate text-[11px] text-ink-soft">
                      {k === 0 ? "Opening" : sh.label || "Photo"}
                    </span>
                  </div>
                ))}
                {editing && !picked.length && <p className="py-6 text-sm text-muted">Tap photos below to add them.</p>}
              </div>

              {editing && (
                <>
                  <p className="mt-4 text-xs font-semibold text-ink-soft">Add a photo</p>
                  <div className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1">
                    {pool.filter((x) => !reelEdit!.ids.includes(x.id)).map((sh) => (
                      <button key={sh.id} type="button" disabled={reelEdit!.ids.length >= max}
                        onClick={() => setReelEdit({ ...reelEdit!, ids: [...reelEdit!.ids, sh.id] })}
                        className="relative w-16 shrink-0 overflow-hidden rounded-md ring-1 ring-line transition hover:ring-ink disabled:opacity-40 sm:w-20">
                        <span className="block aspect-square bg-line">
                          {thumbs[sh.photo_path] && <img src={thumbs[sh.photo_path]} alt="" className="h-full w-full object-cover" style={{ objectPosition: objPos(sh) }} />}
                        </span>
                        <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">#{shots.indexOf(sh) + 1}</span>
                        <span className="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded-full bg-white text-xs font-bold text-ink shadow">+</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                    <button type="button" className="text-sm font-semibold text-ink-soft underline-offset-4 hover:underline" onClick={() => saveReel(pl.kind, null)}>
                      Let Tourvo pick
                    </button>
                    <span className="flex gap-2">
                      <button type="button" className="btn-ghost py-2" onClick={() => setReelEdit(null)}>Cancel</button>
                      <button type="button" className="btn-gold py-2" disabled={reelEdit!.ids.length < REEL_MIN || (pl.kind === "top_features" && reelEdit!.ids.length < 3)}
                        onClick={() => saveReel(pl.kind, reelEdit!.ids)}>
                        Save photos
                      </button>
                    </span>
                  </div>
                </>
              )}
              {!editing && pl.kind !== "tour" && reelEditable && (
                <button type="button" className="btn-ghost mt-3 py-1.5 text-sm" onClick={() => setReelEdit({ kind: pl.kind, ids: pl.shots.map((x) => x.id) })}>
                  Change photos
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {status === "review" && <p className="mt-4 text-xs text-muted">Changing which photos a video uses is free; your clips stay as they are.</p>}
    </section>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/dashboard" className="text-sm text-ink-soft hover:text-ink">
            ← All listings
          </Link>
          <h1 className="font-display text-3xl sm:text-4xl">{listing.address || "New listing video"}</h1>
        </div>
        <span className="rounded-full bg-gold-soft px-3 py-1 text-xs font-semibold">{STATUS_LABEL[status]}</span>
      </div>

      {/* ---------------- step bar */}
      {/* phones: "Step 3 of 8 · Effects" + thin progress, tap to jump */}
      <div className="sm:hidden">
        <div className="flex gap-1" aria-hidden="true">
          {STEPS.map((st, k) => (
            <span key={st.id} className={`h-1.5 flex-1 rounded-full ${k <= idx ? "bg-gold" : "bg-line"}`} />
          ))}
        </div>
        <label className="mt-2 flex items-center justify-between gap-3">
          <span className="shrink-0 text-sm text-muted">Step {idx + 1} of {STEPS.length}</span>
          <select
            aria-label="Jump to a step"
            value={step}
            onChange={(e) => go(e.target.value as StepId)}
            className="min-h-11 min-w-0 flex-1 rounded-full border border-line bg-surface px-4 text-base font-semibold"
          >
            {STEPS.map((st) => (
              <option key={st.id} value={st.id} disabled={!ok(st.id)}>{st.name}</option>
            ))}
          </select>
        </label>
      </div>
      <nav aria-label="Steps" className="hidden sm:block">
        <ol className="flex gap-1">
          {STEPS.map((st, k) => {
            const allowed = ok(st.id);
            const current = st.id === step;
            const done = k < idx;
            return (
              <li key={st.id} className="flex-1">
                <button
                  type="button"
                  disabled={!allowed || current}
                  onClick={() => go(st.id)}
                  className={`group flex w-full flex-col items-start gap-1.5 rounded-lg px-1 py-1 text-left ${allowed && !current ? "hover:bg-line/50" : ""}`}
                >
                  <span className={`h-1 w-full rounded-full ${current || done ? "bg-gold" : "bg-line"}`} />
                  <span className={`flex items-center gap-1.5 whitespace-nowrap text-xs ${
                    current ? "font-semibold text-ink" : allowed ? "text-ink-soft" : "text-muted/70"}`}>
                    <span className={`grid h-5 w-5 place-items-center rounded-full text-[10px] font-bold ${
                      current ? "bg-ink text-white" : done ? "bg-gold text-white" : "bg-line text-ink-soft"}`}>
                      {done ? "✓" : k + 1}
                    </span>
                    {st.name}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {error && <p className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{error}</p>}
      {awaitingPayment && (status === "draft" || status === "failed") && (
        <p className="rounded-lg bg-gold-soft p-3 text-sm">Payment received. Starting your clips…</p>
      )}
      {status === "failed" && listing.error && (
        <p className="rounded-lg bg-danger/10 p-3 text-sm text-danger">Something went wrong: {listing.error}</p>
      )}
      {status === "review" && listing.error?.startsWith("Video build failed") && (
        <p className="rounded-lg bg-danger/10 p-3 text-sm text-danger">
          Your last video build didn&apos;t finish. Your clips are safe; press Make my videos to try again. Nothing extra is charged.
        </p>
      )}

      {status === "review" && renders.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-gold-soft p-3 text-sm">
          <span>You&apos;re making changes. Your finished videos are still here until you make new ones.</span>
          <button className="btn-ghost py-1.5" disabled={busy} onClick={async () => {
            setBusy(true); setError("");
            try { await api("/api/keep", { listingId: id }); load(); } catch (e) { setError((e as Error).message); }
            setBusy(false);
          }}>
            Keep my current videos
          </button>
        </div>
      )}

      {/* ---------------- 1. photos */}
      {step === "photos" && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Upload your listing photos</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Add {MIN_PHOTOS} to {MAX_PHOTOS} photos. Use the MLS photos, landscape is best. You&apos;ll put them in order next.
          </p>
          {editable && shots.length < MAX_PHOTOS && (
            <label
              onDragOver={(e) => { e.preventDefault(); setDropping(true); }}
              onDragLeave={() => setDropping(false)}
              onDrop={(e) => { e.preventDefault(); setDropping(false); if (e.dataTransfer.files.length) addPhotos(e.dataTransfer.files); }}
              className={`mt-5 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition ${
                dropping ? "border-gold bg-gold-soft" : "border-line hover:border-ink-soft"}`}
            >
              <span className="text-3xl" aria-hidden>⇪</span>
              <span className="mt-2 font-semibold">{uploading ? `Uploading ${uploading}…` : "Drop photos here or tap to choose"}</span>
              <span className="mt-1 text-xs text-muted">JPG, PNG or HEIC · {shots.length} of {MAX_PHOTOS} added</span>
              <input
                type="file"
                accept="image/*,.heic,.heif"
                multiple
                className="hidden"
                disabled={!!uploading}
                onChange={(e) => {
                  if (e.target.files) addPhotos(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          )}
          {editable && shots.length < MAX_PHOTOS && !uploading && (
            <PhotoLinkImport listingId={id} room={MAX_PHOTOS - shots.length} onDone={load} />
          )}
          {editable && !uploading && <HolidayDecor listingId={id} shots={shots} onChange={load} />}
          {shots.length > 0 && (
            <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
              {shots.map((sh) => (
                <li key={sh.id} className="relative aspect-video overflow-hidden rounded-lg bg-line">
                  {thumbs[sh.photo_path] && <img src={thumbs[sh.photo_path]} alt="" className="h-full w-full object-cover" />}
                  {sh.original_photo_path && editable && (
                    <button type="button" onClick={() => undoDecor(id, sh.id).then(load).catch((e) => setError(e.message))}
                      className="absolute bottom-1.5 left-1.5 rounded-full bg-black/70 px-2 py-0.5 text-xs font-semibold text-white hover:bg-black">
                      ✦ Decorated · Undo
                    </button>
                  )}
                  {editable && (
                    <button type="button" aria-label="Remove photo" onClick={() => remove(sh)}
                      className="absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-full bg-black/70 text-sm text-white hover:bg-black">
                      ✕
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ---------------- 2. arrange */}
      {step === "arrange" && (
        <section className="card p-4 sm:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-xl">
              <h2 className="font-display text-2xl">Put your photos in order</h2>
              <p className="mt-1 text-sm text-ink-soft">
                Your video plays them in this order. Drag a photo to move it, then type the room name under each one.
              </p>
            </div>
            {reorderable && shots.length > 2 && (
              <button type="button" className="btn-ghost" onClick={() => saveOrder(walkthroughOrder(shots))}
                title="Front of the home first, then living areas, kitchen, bedrooms, baths and outdoor spaces">
                ✨ Auto-arrange
              </button>
            )}
          </div>
          {labelsEditable && shots.length > 1 && (
            <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-line p-3">
              <span className="mr-1 text-sm">
                <span className="font-semibold">Let us name your rooms.</span>{" "}
                <span className="text-ink-soft">We look at each photo and write the text. You can edit any of it.</span>
              </span>
              <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
                {naming === "all" ? (
                  <span className="text-sm font-semibold">Looking at your photos…</span>
                ) : (
                  <>
                    <span className="text-xs text-muted">Write them in a style:</span>
                    {[["classic", "Classic"], ["creative", "Creative"], ["luxury", "Luxury"]].map(([k, name]) => (
                      <button key={k} type="button" className="btn-ghost !py-2 text-sm" disabled={!!naming} onClick={() => nameRooms(undefined, k)}>
                        ✨ {name}
                      </button>
                    ))}
                    {shots.some((s, i) => i > 0 && !(s.label ?? "").trim()) && shots.some((s, i) => i > 0 && (s.label ?? "").trim()) && (
                      <button type="button" className="btn-ghost !py-2 text-sm" disabled={!!naming} onClick={() => nameBlank()}>
                        Name only the blank ones
                      </button>
                    )}
                  </>
                )}
              </span>
              {nameError && <p className="w-full text-sm text-danger">{nameError}</p>}
            </div>
          )}
          <datalist id="rooms">
            {ROOM_SUGGESTIONS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <ol className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
            {shots.map((sh, i) => (
              <li
                key={sh.id}
                id={`shot-${sh.id}`}
                draggable={reorderable}
                onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(i)); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => { if (reorderable) { e.preventDefault(); setDragOver(i); } }}
                onDragLeave={() => setDragOver((d) => (d === i ? null : d))}
                onDrop={(e) => { e.preventDefault(); setDragOver(null); moveTo(Number(e.dataTransfer.getData("text/plain")), i); }}
                className="group flex min-w-0 flex-col gap-2"
              >
                <div className={`relative aspect-[4/3] overflow-hidden rounded-xl bg-line ring-2 transition ${
                  dragOver === i ? "ring-ink" : "ring-transparent"} ${reorderable ? "cursor-grab active:cursor-grabbing" : ""}`}>
                  {thumbs[sh.photo_path] && (
                    <img src={thumbs[sh.photo_path]} alt={sh.label || `Photo ${i + 1}`} draggable={false} className="h-full w-full object-cover" />
                  )}
                  <span className="absolute left-2 top-2 grid h-7 min-w-7 place-items-center rounded-full bg-white px-2 text-sm font-bold text-ink shadow">
                    {i + 1}
                  </span>
                  {editable && (
                    <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => remove(sh)}
                      className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-xs text-white opacity-100 transition hover:bg-black sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100">
                      ✕
                    </button>
                  )}
                  {reorderable && (
                    <span className="absolute bottom-2 right-2 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                      <button type="button" aria-label={`Move photo ${i + 1} earlier`} disabled={i === 0} onClick={() => moveTo(i, i - 1)}
                        className="grid h-8 w-8 place-items-center rounded-full bg-white text-ink shadow disabled:opacity-40">‹</button>
                      <button type="button" aria-label={`Move photo ${i + 1} later`} disabled={i === shots.length - 1} onClick={() => moveTo(i, i + 1)}
                        className="grid h-8 w-8 place-items-center rounded-full bg-white text-ink shadow disabled:opacity-40">›</button>
                    </span>
                  )}
                </div>
                {i === 0 ? (
                  <p className="px-1 text-xs leading-snug text-ink-soft">
                    <span className="font-semibold text-ink">Opening shot.</span> The address shows here, so no room name needed.
                  </p>
                ) : (
                  <RoomName shot={sh} disabled={!labelsEditable || !!naming} onSave={(patch) => saveShot(sh, patch)}
                    rewriting={naming === sh.id || naming === "all"} onRewrite={() => nameRooms(sh.id)} />
                )}
              </li>
            ))}
          </ol>
          {status === "review" && <p className="mt-5 text-xs text-muted">Changing the order is free; your clips stay as they are.</p>}
        </section>
      )}

      {/* ---------------- 3. motion */}
      {step === "motion" && (
        <section className="card p-4 sm:p-6">
          <div className="mb-5 max-w-xl">
            <h2 className="font-display text-2xl">Add effects (optional)</h2>
            <p className="mt-1 text-sm text-ink-soft">
              Every photo already gets a smooth camera move, so you can skip this. Want something extra, like staging an
              empty room or turning the sky to sunset? Tap that photo.
            </p>
          </div>
          <ol className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
            {shots.map((sh, i) => {
              const fx = EFFECTS.find((x) => x.id === (sh.effect ?? "none"));
              const has = (sh.effect ?? "none") !== "none";
              return (
                <li key={sh.id} className="flex min-w-0 flex-col gap-2">
                  <button type="button" onClick={() => setFxFor(sh.id)} aria-label={`Effects for photo ${i + 1}`}
                    className={`group relative block aspect-[4/3] overflow-hidden rounded-xl bg-line ring-2 transition ${
                      has ? "ring-ink" : "ring-transparent hover:ring-line"}`}>
                    {thumbs[sh.photo_path] && (
                      <img src={thumbs[sh.photo_path]} alt="" className="h-full w-full object-cover transition group-hover:scale-[1.03]" />
                    )}
                    <span className="absolute left-2 top-2 grid h-7 min-w-7 place-items-center rounded-full bg-white px-2 text-sm font-bold text-ink shadow">
                      {i + 1}
                    </span>
                    {has && (
                      <span className="absolute bottom-2 left-2 rounded-full bg-ink px-2.5 py-1 text-xs font-semibold text-white shadow">
                        ✨ {fx?.name}
                      </span>
                    )}
                  </button>
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="truncate text-sm font-medium">{i === 0 ? "Opening shot" : sh.label || `Photo ${i + 1}`}</span>
                    <button type="button" onClick={() => setFxFor(sh.id)} className="shrink-0 text-xs font-semibold text-ink underline underline-offset-2">
                      {has ? "Change" : "Add effect"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* effect sheet for one photo */}
      {fxShot && (
        <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/60 sm:p-8" onClick={() => setFxFor(null)}>
          <div role="dialog" aria-modal="true" aria-label="Effects for this photo"
            className="min-h-full bg-surface px-4 pb-8 sm:card sm:mx-auto sm:min-h-0 sm:max-w-4xl sm:p-6" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 z-10 -mx-4 mb-4 flex items-center justify-between gap-3 border-b border-line bg-surface/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
              <div className="flex min-w-0 items-center gap-3">
                {thumbs[fxShot.photo_path] && (
                  <img src={thumbs[fxShot.photo_path]} alt="" className="aspect-[4/3] w-14 shrink-0 rounded-lg object-cover sm:w-20" />
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-muted">Photo {fxIndex + 1}</p>
                  <h3 className="truncate font-display text-xl sm:text-2xl">{fxIndex === 0 ? "Opening shot" : fxShot.label || `Photo ${fxIndex + 1}`}</h3>
                </div>
              </div>
              <button type="button" className="btn-primary min-h-11 shrink-0" onClick={() => setFxFor(null)}>Done</button>
            </div>
            <p className="mb-3 text-sm text-ink-soft">Pick an effect for this photo. Each card plays an example.</p>
            <div className="grid gap-3 sm:grid-cols-2">{motionControls(fxShot, fxIndex, true)}</div>
          </div>
        </div>
      )}

      {/* ---------------- 4. style */}
      {step === "style" && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Pick a look and music</h2>
          <p className="mb-4 mt-1 text-sm text-ink-soft">Choose how the words on your video look. Any of them works; pick the one that feels like you.</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {TEMPLATES.filter((t) => !("private" in t) || privateTemplates.includes(t.id) || listing.template === t.id).map((t) => (
              <button key={t.id} type="button" disabled={!labelsEditable} onClick={() => saveListing(t.id === 11 && listing.music !== "custom" ? { template: t.id, music: "holiday" } : { template: t.id })}
                className={`overflow-hidden rounded-xl border-2 text-left transition ${
                  listing.template === t.id ? "border-gold" : "border-transparent hover:border-line"}`}>
                <img src={`/templates/t${t.id}.jpg`} alt="" className="aspect-video w-full object-cover" />
                <span className="block px-2 py-1.5 text-sm font-semibold">{t.name}</span>
                <span className="block px-2 pb-2 text-xs text-ink-soft">{t.blurb}</span>
              </button>
            ))}
          </div>
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border-2 border-line p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-gold)]" disabled={!labelsEditable}
              checked={!!listing.no_text} onChange={(e) => saveListing({ no_text: e.target.checked })} />
            <span>
              <span className="block font-semibold">No text on the video</span>
              <span className="block text-ink-soft">Just the home: no address at the start, no room names and no end card. Applies to every video in the pack.</span>
            </span>
          </label>
          <MusicPicker listing={listing} user={user} disabled={!labelsEditable} onSave={saveListing} />
          <div className="mt-6">
            <span className="label">Where will you post this video?</span>
            <div className="flex flex-wrap gap-2">
              {POST_TO.map((t) => {
                const on = (listing.post_to ?? []).includes(t.id);
                return (
                  <button key={t.id} type="button" disabled={!labelsEditable} aria-pressed={on}
                    onClick={() => saveListing({ post_to: on ? (listing.post_to ?? []).filter((x) => x !== t.id) : [...(listing.post_to ?? []), t.id] })}
                    className={`rounded-full border-2 px-3.5 py-1.5 text-sm font-semibold transition ${on ? "border-gold bg-gold-soft" : "border-line hover:border-ink-soft"}`}>
                    {t.name}
                  </button>
                );
              })}
            </div>
            {(listing.post_to ?? []).includes("mls") && (
              <p className="mt-2 text-xs text-ink-soft">
                We&apos;ll also make an unbranded MLS version (no name, brokerage, logo or phone, as MLS rules require) with its own MLS link.
                Use photos without people or yard signs.
              </p>
            )}
          </div>
          <div className="mt-6">
            <span className="label">Pace</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {PACES.map((t) => (
                <button key={t.id} type="button" disabled={!labelsEditable} onClick={() => saveListing({ pace: t.id })}
                  className={`rounded-xl border-2 px-3 py-2.5 text-left transition ${
                    (listing.pace ?? "normal") === t.id ? "border-gold bg-gold-soft" : "border-line hover:border-ink-soft"}`}>
                  <span className="block text-sm font-semibold">{t.name}</span>
                  <span className="block text-xs text-ink-soft">{t.blurb}</span>
                </button>
              ))}
            </div>
          </div>
          <MoreOptions>
            <span className="label">How the video moves between rooms</span>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {TRANSITIONS.map((t) => (
                <button key={t.id} type="button" disabled={!labelsEditable} onClick={() => saveListing({ transition: t.id })}
                  className={`rounded-xl border-2 px-3 py-2.5 text-left transition ${
                    (listing.transition ?? "crossfade") === t.id ? "border-gold bg-gold-soft" : "border-line hover:border-ink-soft"}`}>
                  <span className="block text-sm font-semibold">{t.name}</span>
                  <span className="block text-xs text-ink-soft">{t.blurb}</span>
                </button>
              ))}
            </div>
          </MoreOptions>
        </section>
      )}

      {/* ---------------- 5. details */}
      {step === "details" && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Tell us about the home</h2>
          <p className="mb-4 mt-1 text-sm text-ink-soft">This shows at the start of your video. Only the address is required.</p>
          <fieldset disabled={!labelsEditable} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Street address" value={listing.address} onSave={(v) => saveListing({ address: v })} placeholder="1234 Oak Hollow Dr" />
            <Field label="City, state, ZIP" value={listing.city_line} onSave={(v) => saveListing({ city_line: v })} placeholder="Austin, TX 78704" />
            <Field label="Price (optional)" value={listing.price ?? ""} onSave={(v) => saveListing({ price: v || null })} placeholder="$875,000" />
            <div className="grid grid-cols-3 gap-3 sm:contents">
            <Field label="Beds" type="number" value={listing.beds?.toString() ?? ""} onSave={(v) => saveListing({ beds: v ? Number(v) : null })} />
            <Field label="Baths" type="number" value={listing.baths?.toString() ?? ""} onSave={(v) => saveListing({ baths: v ? Number(v) : null })} />
            <Field label="Square feet" type="number" value={listing.sqft?.toString() ?? ""} onSave={(v) => saveListing({ sqft: v ? Number(v) : null })} />
            </div>
          </fieldset>

          <div className="mt-6 max-w-xl">
            <label htmlFor="outro" className="label">What shows at the end of the video?</label>
            <select id="outro" className="input" disabled={!labelsEditable} value={listing.outro}
              onChange={(e) => saveListing({ outro: e.target.value as Listing["outro"] })}>
              <option value="branded">My name, photo, brokerage and phone</option>
              <option value="client">My client&apos;s info (I&apos;m a photographer)</option>
              <option value="simple">Just the address</option>
              <option value="none">Nothing</option>
            </select>
            {listing.outro === "branded" && (
              <p className="mt-1 text-xs text-ink-soft">Change your name, photo or logo anytime in <Link href="/settings" className="underline">Branding</Link>.</p>
            )}
          </div>
          {listing.outro === "client" && (
            <div className="mt-4"><ClientBranding listing={listing} user={user} disabled={!labelsEditable} onSave={saveListing} /></div>
          )}

          <MoreOptions>
            <fieldset disabled={!labelsEditable} className="grid gap-4 sm:grid-cols-2">
              <Field label="Small line above the address" value={listing.kicker} onSave={(v) => saveListing({ kicker: v || "NOW AVAILABLE" })}
                placeholder="NOW AVAILABLE" hint="For example JUST LISTED, OPEN HOUSE SAT, or the neighborhood name" />
              <Field label="Big headline" value={listing.headline} onSave={(v) => saveListing({ headline: v })}
                placeholder="Uses the address if left blank" />
              <Field label="Acres" type="number" value={listing.acres?.toString() ?? ""} onSave={(v) => saveListing({ acres: v ? Number(v) : null })} />
              <Field label="Open house date and time" value={listing.open_house ?? ""} onSave={(v) => saveListing({ open_house: v || null })}
                placeholder="Sat, Nov 8 · 1–4 PM" hint="We'll add an Open House Reel" />
            </fieldset>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <fieldset disabled={!labelsEditable}>
                <span className="label">Video shapes</span>
                {[
                  { v: "16:9", t: "Wide, for MLS, YouTube and your website" },
                  { v: "9:16", t: "Tall, for Instagram, TikTok and Facebook Reels" },
                ].map((f) => (
                  <label key={f.v} className="flex items-center gap-2 py-1 text-sm">
                    <input type="checkbox" checked={listing.formats.includes(f.v)}
                      onChange={(e) => saveListing({
                        formats: e.target.checked ? [...new Set([...listing.formats, f.v])] : listing.formats.filter((x) => x !== f.v),
                      })} />
                    {f.t}
                  </label>
                ))}
              </fieldset>
              <div>
                <label htmlFor="hook" className="label">First words of your short teaser video</label>
                <select id="hook" className="input" disabled={!labelsEditable} value={listing.hook ?? "auto"}
                  onChange={(e) => saveListing({ hook: e.target.value === "auto" ? null : e.target.value })}>
                  <option value="auto">Automatic: lead with the price or size (works best)</option>
                  {HOOKS.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.text
                        .replace("{beds}", listing.beds ? String(listing.beds) : "#")
                        .replace("{city}", listing.city_line.split(",")[0].trim() || "your city")
                        .replace("{price}", listing.price || "$___")}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </MoreOptions>
        </section>
      )}

      {/* ---------------- 6. checkout */}
      {step === "checkout" && (
        <>
          <section className="card p-4 sm:p-6">
            <h2 className="font-display text-2xl">Look it over, then we&apos;ll make it</h2>
            <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              {([
                ["Photos", `${shots.length} photos`, "arrange"],
                ["Effects", `${shots.filter((x) => x.effect && x.effect !== "none").length || "No"} special effects`, "motion"],
                ["Look", `${TEMPLATES.find((t) => t.id === listing.template)?.name ?? "—"} · ${
                  TRANSITIONS.find((t) => t.id === (listing.transition ?? "crossfade"))?.name ?? ""}`, "style"],
                ["Music", MUSIC.find((m) => m.id === (listing.music ?? "none"))?.name ?? (listing.music === "custom" ? "Your upload" : "None"), "style"],
                ["Address", [listing.address, listing.city_line].filter(Boolean).join(", ") || "—", "details"],
                ["Video shapes", listing.formats.map((f) => (f === "9:16" ? "Tall" : "Wide")).join(" + ") || "—", "details"],
              ] as [string, string, StepId][]).map(([k, v, st]) => (
                <div key={k} className="flex items-baseline justify-between gap-3 border-b border-line pb-2">
                  <dt className="text-ink-soft">{k}</dt>
                  <dd className="text-right">
                    {v}{" "}
                    <button type="button" className="ml-1 text-xs font-semibold text-gold-deep underline" onClick={() => go(st)}>Edit</button>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          {packSection}
          {editable && (
            <PayPanel user={user} listingId={id} missing={missing} clipCount={shots.length} paid={listing.paid} onStarted={load} />
          )}
        </>
      )}

      {/* ---------------- 7. clips */}
      {step === "clips" && (status === "queued" || status === "generating") && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Bringing your photos to life</h2>
          <p className="mt-1 text-sm text-ink-soft">
            {readyCount} of {shots.length} clips done. This usually takes 5 to 10 minutes. You can leave this page; we&apos;ll keep going.
          </p>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-line">
            <div className="h-full bg-gold transition-all" style={{ width: `${(readyCount / Math.max(1, shots.length)) * 100}%` }} />
          </div>
        </section>
      )}
      {step === "clips" && status === "review" && (
        <>
          <section className="card p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl">Approve your clips</h2>
                <p className="text-sm text-ink-soft">
                  Each photo is now a short moving clip. Watch them, and if one looks off, tap Redo for a new
                  version. Happy with them? Tap the button to make your videos.
                </p>
              </div>
              <button className="btn-gold" disabled={busy || stillWorking || readyCount === 0} onClick={() => setStatus("rendering")}>
                {stillWorking ? "Finishing your redos…" : "Make my videos →"}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <p className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${redosLeft > 0 ? "bg-gold-soft text-ink" : "bg-danger/10 text-danger"}`}>
                {redosLeft > 0 ? `${redosLeft} of ${REDO_LIMIT} redos left for this listing` : `All ${REDO_LIMIT} redos used`}
              </p>
              <div role="tablist" aria-label="Preview" className="inline-flex rounded-full border border-line p-1 text-sm font-semibold">
                {(["wide", "tall"] as const).map((m) => (
                  <button key={m} role="tab" aria-selected={preview === m} type="button" onClick={() => setPreview(m)}
                    className={`rounded-full px-3 py-1 transition ${preview === m ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}>
                    {m === "wide" ? "Wide video" : "Tall videos (Reels)"}
                  </button>
                ))}
              </div>
            </div>
            {preview === "tall" && (
              <p className="mt-2 text-xs text-muted">
                Your Reels, TikToks and the tall walkthrough use these. Photos 1 to 8 get their own tall clip; the rest are cut from the wide clip.
              </p>
            )}
            <ol className="mt-5 space-y-3">
              {shots.map((sh, i) => {
                const ownTall = sh.vclip_status && sh.vclip_status !== "none";
                return (
                  <li key={sh.id} className="flex flex-col gap-3 rounded-xl border border-line p-3 sm:flex-row sm:items-start">
                    {preview === "tall" ? tallThumb(sh, i) : thumb(sh, i, true)}
                    <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                        <p className="min-w-0 text-sm font-semibold">{i === 0 ? "Opening shot" : sh.label || `Photo ${i + 1}`}</p>
                        <span className="flex items-center gap-2">
                        {preview === "wide" && sh.clip_status === "ready" && (
                          <button className="btn-ghost py-1.5" disabled={redosLeft <= 0} onClick={() => redo(sh)}>Redo</button>
                        )}
                        {preview === "wide" && listing?.status === "review" && sh.clip_status !== "generating" && sh.clip_status !== "redo" && (
                          <button className="py-1.5 text-sm text-ink-soft underline underline-offset-2 hover:text-danger disabled:opacity-50"
                            disabled={shots.length <= MIN_PHOTOS}
                            title={shots.length <= MIN_PHOTOS ? `A video needs at least ${MIN_PHOTOS} photos` : "Leave this clip out of your videos"}
                            onClick={() => { if (window.confirm("Remove this clip? It won't be in any of your videos.")) remove(sh); }}>
                            Remove
                          </button>
                        )}
                        </span>
                        {preview === "wide" && sh.clip_status === "failed" && (
                          <button className="btn-ghost py-1.5" onClick={() => redo(sh)}>Try again (free)</button>
                        )}
                        {preview === "tall" && ownTall && sh.vclip_status === "ready" && (
                          <button className="btn-ghost py-1.5" disabled={redosLeft <= 0} onClick={() => redoTall(sh)}>Redo tall clip</button>
                        )}
                        {preview === "tall" && sh.vclip_status === "failed" && (
                          <button className="btn-ghost py-1.5" onClick={() => redoTall(sh)}>Try again (free)</button>
                        )}
                        {preview === "tall" && !ownTall && sh.clip_status === "ready" && (
                          <button className="btn-ghost py-1.5" onClick={() => setCropFor(sh.id)}>{sh.crop ? "Cropped" : "Crop"}</button>
                        )}
                      </div>
                      {preview === "wide" ? motionControls(sh, i) : (
                        <p className="text-xs text-muted sm:col-span-2">
                          {ownTall
                            ? "Redo makes a new tall clip only; your wide clip stays the same."
                            : "Cut from the wide clip. Use Crop to choose which part of the frame the tall videos show."}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            {preview === "wide" && shots.length < MAX_PHOTOS && (
              <label className={`mt-4 flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line px-4 py-4 text-sm font-semibold text-ink-soft transition hover:border-ink-soft ${uploading ? "pointer-events-none opacity-60" : ""}`}>
                <span aria-hidden>+</span>
                {uploading ? "Adding your photo…" : "Add a clip from a new photo"}
                <input type="file" accept="image/*,.heic,.heif" className="hidden" disabled={!!uploading}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) addClip(f); e.target.value = ""; }} />
              </label>
            )}
            {preview === "wide" && (
              <p className="mt-1 text-center text-xs text-muted">The new clip goes at the end. Your other clips stay as they are.</p>
            )}
          </section>
          {packSection}
        </>
      )}

      {/* ---------------- 8. videos */}
      {step === "videos" && status === "rendering" && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Building your videos</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Putting together your full video and short social clips. This usually takes 5 to 15 minutes (longer for listings with lots of photos), and you can leave this page; we&apos;ll keep going.
          </p>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-line">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-gold" />
          </div>
        </section>
      )}
      {step === "videos" && status === "done" && listing?.locked && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">These videos are locked</h2>
          <p className="mt-1 text-sm text-ink-soft">
            This listing used your free month&apos;s video, and the free month was canceled before your first payment. Start a plan to
            unlock it: your videos come right back, ready to download and share.
          </p>
          <Link href="/billing" className="btn-gold mt-4 inline-block">Start a plan</Link>
        </section>
      )}
      {step === "videos" && status === "done" && !listing?.locked && (
        <section className="card p-4 sm:p-6">
          <h2 className="font-display text-2xl">Your videos are ready</h2>
          <p className="mb-5 mt-1 text-sm text-ink-soft">
            {sortedRenders.length} videos from this listing: the full walkthrough plus short cuts made for Reels, TikTok and Shorts.
          </p>
          {versions.length > 1 && (
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">Version</span>
              <div role="tablist" aria-label="Video versions" className="inline-flex flex-wrap rounded-full border border-line p-1 text-sm font-semibold">
                {versions.map((v) => {
                  const when = renders.find((r) => (r.version ?? 1) === v)?.created_at;
                  return (
                    <button key={v} role="tab" aria-selected={v === version} type="button" onClick={() => setPickedVersion(v)}
                      title={when ? new Date(when).toLocaleString() : undefined}
                      className={`rounded-full px-3 py-1 transition ${v === version ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}>
                      V{v}{v === versions[versions.length - 1] ? " · latest" : ""}
                    </button>
                  );
                })}
              </div>
              {version !== versions[versions.length - 1] && (
                <span className="text-xs text-muted">Your client and MLS links always show the latest version.</span>
              )}
            </div>
          )}
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {sortedRenders.map((r) => (
              <div key={r.id}>
                {videos[r.video_path] ? (
                  <video src={videos[r.video_path].play} controls playsInline
                    className={`w-full rounded-xl bg-black ${r.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`} />
                ) : (
                  <div className={`rounded-xl bg-line ${r.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`} />
                )}
                <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0">
                    <span className="block font-semibold">{REEL_LABEL[r.kind ?? "tour"] ?? "Video"}</span>
                    <span className="block text-xs text-muted">{r.format === "9:16" ? "Tall · Instagram, TikTok" : "Wide · MLS, YouTube"}</span>
                  </span>
                  {videos[r.video_path] && (
                    <a href={videos[r.video_path].download} className="btn-ghost py-1.5">Download</a>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <PostToInstagram
              listingId={id}
              videos={sortedRenders.filter((r) => videos[r.video_path]).map((r) => ({
                id: r.id,
                label: REEL_LABEL[r.kind ?? "tour"] ?? "Video",
                tall: r.format === "9:16",
                play: videos[r.video_path].play,
                download: videos[r.video_path].download,
                name: `${(listing.address || "listing").replace(/[^a-z0-9]+/gi, "-")}-${r.kind ?? "tour"}.mp4`,
              }))}
            />
            <PostCaption listing={listing} />
            <ShareLink listing={listing} onSave={saveListing} />
            {renders.some((r) => r.kind === "mls") && listing.mls_token && <MlsLink token={listing.mls_token} />}
            <button onClick={() => setStatus("review")} className="btn-ghost" disabled={busy}>
              Make changes
            </button>
          </div>
          <p className="mt-4 text-xs text-muted">
            Tip: in Instagram, turn on Settings → Media quality → &quot;Upload at highest quality&quot; so your Reels stay sharp.
          </p>
        </section>
      )}

      {/* ---------------- back / next */}
      {!fxFor && (prevStep || (nextStep && step !== "checkout")) && !(step === "clips" && status !== "review") && (
        <div className="sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t border-line bg-bg/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0 sm:py-0">
          {prevStep ? (
            <button type="button" className="btn-ghost min-h-12 sm:min-h-0" onClick={() => go(prevStep.id)}>
              ← <span className="sm:hidden">Back</span><span className="hidden sm:inline">{prevStep.name}</span>
            </button>
          ) : <span />}
          {nextStep && step !== "checkout" && (
            <span className="flex min-w-0 flex-1 items-center justify-end gap-3">
              {nextHint && <span className="min-w-0 text-right text-xs text-muted">{nextHint}</span>}
              <button type="button" className="btn-primary min-h-12 shrink-0 px-6 sm:min-h-0" disabled={nextBlocked} onClick={() => go(nextStep.id)}>
                Next<span className="hidden sm:inline">: {nextStep.name}</span> →
              </button>
            </span>
          )}
        </div>
      )}

      {cropShot && thumbs[cropShot.photo_path] && (
        <CropEditor
          src={thumbs[cropShot.photo_path]}
          crop={cropShot.crop}
          note={status === "review" && reelRemake(cropShot) && cropShot.vclip_status !== "failed"
            ? `This photo already has its Reels clip, so saving a new crop remakes it from the new frame and uses 1 of your ${redosLeft} redos left.`
            : undefined}
          onCancel={() => setCropFor(null)}
          onSave={(c) => {
            setCropFor(null);
            saveCrop(cropShot, c);
          }}
        />
      )}
    </div>
  );
}


/** Room name under a photo, with an optional detail line that stays hidden until asked for. */
function RoomName({ shot, disabled, onSave, rewriting, onRewrite }: {
  shot: Shot; disabled: boolean; onSave: (patch: Partial<Shot>) => void; rewriting?: boolean; onRewrite?: () => void;
}) {
  const [showDetail, setShowDetail] = useState(!!shot.sub);
  if (shot.sub && !showDetail) setShowDetail(true);   // the AI just wrote a detail line
  return (
    <div className={`flex flex-col gap-1.5 ${rewriting ? "animate-pulse" : ""}`}>
      <ShotField disabled={disabled} list="rooms" placeholder="Room name" value={shot.label}
        onSave={(v) => onSave({ label: v })} />
      {onRewrite && !disabled && (
        <button type="button" onClick={onRewrite} className="self-start px-1 text-xs font-medium text-ink-soft hover:text-ink">
          {shot.label ? "↻ Try another name" : "✨ Name this room"}
        </button>
      )}
      {showDetail ? (
        <ShotField disabled={disabled} placeholder="Detail, e.g. Quartz island" value={shot.sub}
          onSave={(v) => onSave({ sub: v })} />
      ) : (
        !disabled && (
          <button type="button" onClick={() => setShowDetail(true)} className="self-start px-1 text-xs font-medium text-ink-soft hover:text-ink">
            + Add detail
          </button>
        )
      )}
    </div>
  );
}

/** Extra settings most people never need, tucked away until asked for. */
function MoreOptions({ children }: { children: React.ReactNode }) {
  return (
    <details className="group mt-6 rounded-xl border border-line">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold">
        <span>
          More options
          <span className="block text-xs font-normal text-muted group-open:hidden">Optional · the defaults work great</span>
        </span>
        <span aria-hidden className="text-muted transition group-open:rotate-180">▾</span>
      </summary>
      <div className="border-t border-line p-4">{children}</div>
    </details>
  );
}

function fmtTime(sec: number) {
  const t = Math.max(0, Math.round(sec));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}


function ClipBadge({ status }: { status: Shot["clip_status"] }) {
  const map: Record<string, [string, string]> = {
    queued: ["In line", "bg-black/60 text-white"],
    generating: ["Making…", "bg-black/60 text-white"],
    redo: ["Redoing…", "bg-black/60 text-white"],
    ready: ["Ready", "bg-ok text-white"],
    failed: ["Failed", "bg-danger text-white"],
  };
  const m = map[status];
  if (!m) return null;
  return <span className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-xs font-semibold ${m[1]}`}>{m[0]}</span>;
}


/** Text input that saves on blur (and on Enter). */
/** Background music: a library track (with a preview), the customer's own MP3, or none. */
function MusicPicker({ listing, user, disabled, onSave }: {
  listing: Listing; user: User; disabled: boolean; onSave: (p: Partial<Listing>) => Promise<void> | void;
}) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [audio] = useState(() => (typeof Audio !== "undefined" ? new Audio() : null));
  const [note, setNote] = useState("");
  useEffect(() => () => audio?.pause(), [audio]);
  function preview(id: string) {
    if (!audio) return;
    if (playing === id) { audio.pause(); setPlaying(null); return; }
    audio.src = `/music/${id}.mp3`;
    audio.currentTime = 0;
    audio.play().then(() => setPlaying(id)).catch(() => setNote("Preview not available yet."));
    audio.onended = () => setPlaying(null);
  }
  async function upload(file: File) {
    if (file.size > 25 * 1024 * 1024) return setNote("Please use an MP3 under 25 MB.");
    setNote("Uploading…");
    const path = `${user.id}/${listing.id}/music-${crypto.randomUUID()}.${fileExt(file.name) || "mp3"}`;
    const { error } = await supabase().storage.from("photos").upload(path, file, { upsert: true, contentType: file.type || "audio/mpeg" });
    if (error) return setNote(error.message);
    await onSave({ music: "custom", music_path: path });
    setNote(`Using "${file.name}".`);
  }
  const current = listing.music ?? "none";
  const choice = (id: string, name: string, mood: string, previewable: boolean) => (
    <div
      key={id}
      className={`flex items-center gap-3 rounded-xl border-2 px-3 py-2.5 ${current === id ? "border-gold bg-gold-soft" : "border-line"}`}
    >
      {previewable ? (
        <button type="button" onClick={() => preview(id)} aria-label={`${playing === id ? "Stop" : "Play"} ${name}`}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-ink text-white">
          {playing === id ? (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="2" width="3.5" height="10" fill="currentColor" /><rect x="8.5" y="2" width="3.5" height="10" fill="currentColor" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9-5.5z" fill="currentColor" /></svg>
          )}
        </button>
      ) : <span className="h-11 w-11 shrink-0" />}
      <button type="button" disabled={disabled} onClick={() => onSave({ music: id })} className="min-w-0 flex-1 text-left">
        <span className="block text-sm font-semibold">{name}</span>
        <span className="block text-xs text-ink-soft">{mood}</span>
      </button>
    </div>
  );
  return (
    <div className="mt-6">
      <span className="label">Music</span>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {choice("none", "No music", "Silent, add your own sound when you post", false)}
        {MUSIC.filter((m) => !m.hidden || m.id === listing.music).map((m) => choice(m.id, m.name, m.mood, true))}
        <label className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-3 py-2.5 ${current === "custom" ? "border-gold bg-gold-soft" : "border-dashed border-line"}`}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-line text-lg text-ink" aria-hidden="true">+</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">{current === "custom" ? "Your own track" : "Upload your own"}</span>
            <span className="block text-xs text-ink-soft">MP3 you have the rights to use</span>
          </span>
          <input type="file" accept="audio/mpeg,audio/mp3,audio/*" className="hidden" disabled={disabled}
            onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </label>
      </div>
      {note && <p className="mt-2 text-xs text-ink-soft">{note}</p>}
    </div>
  );
}

/** A private link the realtor or photographer sends to a client: they watch and download, no account needed. */
function ShareLink({ listing, onSave }: { listing: Listing; onSave: (p: Partial<Listing>) => Promise<void> | void }) {
  const [copied, setCopied] = useState<"" | "share" | "demo" | "watch" | "download">("");
  // Tourvo's own account can also copy a public demo link (no sign-in, watch only) to show prospects.
  const owner = useMaxPhotos() >= OWNER_MAX_PHOTOS;
  const url = listing.share_token && typeof window !== "undefined" ? `${window.location.origin}/share/${listing.share_token}` : "";
  async function make(kind: "share" | "demo" | "watch") {
    const token = listing.share_token ?? crypto.randomUUID();
    if (!listing.share_token) await onSave({ share_token: token });
    const link = `${window.location.origin}/${kind}/${token}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(kind);
      setTimeout(() => setCopied(""), 2500);
    } catch {
      /* clipboard blocked: the link is still shown */
    }
  }
  // Owner only: a signed link a paid client can use to download the landscape walkthrough, no sign-in.
  async function makeDownload() {
    try {
      const r = await api<{ url?: string; error?: string }>("/api/admin", { downloadLink: listing.id });
      if (!r.url) throw new Error(r.error || "Couldn't make the link.");
      setDlUrl(r.url);
      await navigator.clipboard.writeText(r.url).catch(() => {});
      setCopied("download");
      setTimeout(() => setCopied(""), 2500);
    } catch (e) {
      setDlUrl(e instanceof Error ? e.message : "Couldn't make the link.");
    }
  }
  const [dlUrl, setDlUrl] = useState("");
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
      <button onClick={() => make("share")} className="btn-primary">
        {copied === "share" ? "Link copied" : listing.share_token ? "Copy client link" : "Share with client"}
      </button>
      <button onClick={() => make("watch")} className="btn-ghost" title="Public link to just the landscape walkthrough, no sign-in">
        {copied === "watch" ? "Walkthrough link copied" : "Copy walkthrough link"}
      </button>
      {owner && (
        <button onClick={() => make("demo")} className="btn-ghost" title="Public sample anyone can watch, no sign-in or downloads">
          {copied === "demo" ? "Demo link copied" : "Copy demo link"}
        </button>
      )}
      {owner && (
        <button onClick={makeDownload} className="btn-ghost" title="For a paid client: download just the landscape walkthrough, no sign-in">
          {copied === "download" ? "Download link copied" : "Copy download link"}
        </button>
      )}
      {url && <span className="block w-full min-w-0 truncate text-xs text-muted">{url}</span>}
      {dlUrl && <span className="block w-full min-w-0 select-all break-all text-xs text-muted">{dlUrl}</span>}
    </div>
  );
}

/** A ready-to-post caption: a number hook up front (what makes listing videos get shared), the details, and a
 *  comment-keyword call to action. Built from the listing itself, no emojis (they read as AI-written). */
function captionFor(l: Listing, keyword: string) {
  const num = (v: number | null) => (v == null ? "" : String(Number.isInteger(v) ? v : Math.round(v * 10) / 10));
  const city = (l.city_line || "").split(",")[0].trim();
  const priceRaw = (l.price || "").replace(/[^0-9.]/g, "");
  const price = priceRaw ? `$${Number(priceRaw).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : (l.price || "").trim();
  const facts = [l.beds != null && `${num(l.beds)} bed`, l.baths != null && `${num(l.baths)} bath`,
    l.sqft != null && `${Number(l.sqft).toLocaleString("en-US")} sq ft`].filter(Boolean).join(" · ");
  const hook = price && city ? `What ${price} gets you in ${city}.`
    : price ? `Just listed at ${price}.`
    : facts && city ? `${facts} in ${city}, just listed.`
    : "Just listed. Wait till you see inside.";
  const tag = city.toLowerCase().replace(/[^a-z]/g, "");
  return [
    hook,
    [l.address, facts, price].filter(Boolean).join(" · "),
    l.headline?.trim() || "",
    `Comment "${keyword}" and I'll send you the full details and walkthrough.`,
    ["#justlisted", "#realestate", "#hometour", "#newlisting", tag && `#${tag}realestate`, tag && `#${tag}homes`].filter(Boolean).join(" "),
  ].filter(Boolean).join("\n\n");
}

function PostCaption({ listing }: { listing: Listing }) {
  const [keyword, setKeyword] = useState("TOUR");
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const value = text ?? captionFor(listing, keyword || "TOUR");
  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Caption for your post</p>
        <label className="flex items-center gap-2 text-xs text-muted">
          Comment keyword
          <input className="input !w-28 !py-1 text-xs uppercase" value={keyword} maxLength={16}
            onChange={(e) => { setKeyword(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")); setText(null); }} />
        </label>
      </div>
      <textarea className="input mt-2 min-h-40 text-sm" value={value} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" className="btn-ghost !py-2 text-sm" onClick={async () => {
          try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* select and copy by hand */ }
        }}>{copied ? "Caption copied" : "Copy caption"}</button>
        <span className="text-xs text-muted">Tip: post the vertical Reels to Instagram and TikTok, and add a trending sound in the app.</span>
      </div>
    </div>
  );
}

/** The unbranded MLS tour's link, on its own address as MLS rules require. */
function MlsLink({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  const url = `https://mls.gettourvo.com/${token}`;
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
      <button className="btn-ghost" onClick={async () => {
        try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* shown below */ }
      }}>
        {copied ? "MLS link copied" : "Copy MLS link"}
      </button>
      <span className="block w-full min-w-0 truncate text-xs text-muted">{url}</span>
    </div>
  );
}

/** Client agent's details for a photographer's deliverable. */
function ClientBranding({ listing, user, disabled, onSave }: {
  listing: Listing; user: User; disabled: boolean; onSave: (p: Partial<Listing>) => Promise<void> | void;
}) {
  const [note, setNote] = useState("");
  // realtors you've branded videos for before, newest first, so a repeat client is one pick instead of retyping
  type Past = Pick<Listing, "client_name" | "client_brokerage" | "client_phone" | "client_logo_path" | "client_headshot_path">;
  const [past, setPast] = useState<Past[]>([]);
  useEffect(() => {
    supabase().from("listings").select("client_name, client_brokerage, client_phone, client_logo_path, client_headshot_path, updated_at")
      .eq("user_id", user.id).neq("id", listing.id).not("client_name", "is", null).order("updated_at", { ascending: false }).limit(200)
      .then(({ data }) => {
        const seen = new Set<string>();
        setPast((data ?? []).filter((r) => {
          const k = (r.client_name ?? "").trim().toLowerCase();
          if (!k || seen.has(k)) return false;
          seen.add(k); return true;
        }));
      });
  }, [user.id, listing.id]);
  async function upload(kind: "logo" | "headshot", file: File) {
    file = await svgToPng(file);
    const path = `${user.id}/client-${listing.id}-${kind}-${crypto.randomUUID()}.${fileExt(file.name)}`;
    const { error } = await supabase().storage.from("branding").upload(path, file, { upsert: true });
    if (error) return setNote(error.message);
    await onSave(kind === "logo" ? { client_logo_path: path } : { client_headshot_path: path });
    setNote(`${kind === "logo" ? "Logo" : "Headshot"} uploaded.`);
  }
  return (
    <fieldset disabled={disabled} className="grid gap-3 rounded-xl border border-line p-4 sm:col-span-2 sm:grid-cols-3">
      <legend className="px-1 text-xs font-semibold uppercase tracking-[0.16em] text-muted">Client branding</legend>
      {past.length > 0 && (
        <div className="sm:col-span-3">
          <label className="label" htmlFor="past-client">Use a past client</label>
          <select id="past-client" className="input" value="" onChange={async (e) => {
            const c = past[Number(e.target.value)];
            if (!c) return;
            await onSave({ client_name: c.client_name, client_brokerage: c.client_brokerage, client_phone: c.client_phone,
                           client_logo_path: c.client_logo_path, client_headshot_path: c.client_headshot_path });
            setNote(`Filled in ${c.client_name}'s branding.`);
          }}>
            <option value="">Pick a realtor you've done before…</option>
            {past.map((c, i) => <option key={i} value={i}>{c.client_name}{c.client_brokerage ? ` · ${c.client_brokerage}` : ""}</option>)}
          </select>
        </div>
      )}
      <Field label="Agent name" value={listing.client_name ?? ""} onSave={(v) => onSave({ client_name: v || null })} placeholder="Julio Ayala" />
      <Field label="Brokerage" value={listing.client_brokerage ?? ""} onSave={(v) => onSave({ client_brokerage: v || null })} placeholder="MRG Realty" />
      <Field label="Phone" value={listing.client_phone ?? ""} onSave={(v) => onSave({ client_phone: v || null })} placeholder="(915) 555-0123" />
      {(["logo", "headshot"] as const).map((k) => (
        <label key={k} className="btn-ghost cursor-pointer">
          {(k === "logo" ? listing.client_logo_path : listing.client_headshot_path) ? `Replace ${k}` : `Upload ${k}`}
          <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && upload(k, e.target.files[0])} />
        </label>
      ))}
      {(["logo", "headshot"] as const).filter((k) => (k === "logo" ? listing.client_logo_path : listing.client_headshot_path)).map((k) => (
        <button key={`rm-${k}`} type="button" className="text-sm text-ink-soft underline underline-offset-4"
          onClick={async () => { await onSave(k === "logo" ? { client_logo_path: null } : { client_headshot_path: null }); setNote(`${k === "logo" ? "Logo" : "Headshot"} removed.`); }}>
          Remove {k}
        </button>
      ))}
      {note && <p className="self-center text-xs text-ink-soft">{note}</p>}
    </fieldset>
  );
}

function Field(props: { label: string; value: string; onSave: (v: string) => void; placeholder?: string; type?: string; hint?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label">{props.label}</label>
      <ShotField id={id} type={props.type} value={props.value} placeholder={props.placeholder} onSave={props.onSave} />
      {props.hint && <p className="mt-1 text-xs text-ink-soft">{props.hint}</p>}
    </div>
  );
}

function ShotField(props: {
  id?: string;
  value: string;
  onSave: (v: string) => void;
  placeholder?: string;
  type?: string;
  list?: string;
  disabled?: boolean;
}) {
  const [v, setV] = useState(props.value);
  const [seen, setSeen] = useState(props.value);
  if (props.value !== seen) {
    // the saved value changed elsewhere (e.g. a reload): show it
    setSeen(props.value);
    setV(props.value);
  }
  return (
    <input
      id={props.id}
      className="input"
      type={props.type ?? "text"}
      inputMode={props.type === "number" ? "decimal" : undefined}
      list={props.list}
      disabled={props.disabled}
      value={v}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== props.value && props.onSave(v.trim())}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

export default function ListingPage({ params }: PageProps<"/listings/[id]">) {
  const { id } = use(params);
  return <AppShell>{(user) => <Editor id={id} user={user} />}</AppShell>;
}
