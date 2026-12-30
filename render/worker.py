#!/usr/bin/env python3
"""
Render worker: the server half of the listing video app. Runs forever on Railway.

Every few seconds it:
  1. sends photos of newly queued listings to fal.ai for AI camera moves
  2. re-sends any clip a realtor asked to redo
  3. checks running fal.ai jobs, and stores finished clips in Supabase Storage
  4. moves a listing to "review" once all its clips are back
  5. builds the final 16:9 / 9:16 videos for listings the realtor approved

Environment variables (set in Railway -> Variables):
  SUPABASE_URL                e.g. https://abcd1234.supabase.co
  SUPABASE_SERVICE_ROLE_KEY   secret; bypasses row level security
  FAL_KEY                     secret; fal.ai API key
  POLL_SECONDS                optional, default 10
"""
import json, os, re, subprocess, sys, tempfile, time, traceback, urllib.parse
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "engine"))
import ai_motion as am   # prompts, move picker, photo encoder
import render as engine  # template renderer
import reels             # the Reel pack: several cuts per listing
import effects           # per-photo effects + centered vertical framing
import notify            # customer emails (Resend)
from motion import motion_score
import brand               # Tourvo co-branding on the owner's free promo videos
import trim                # auto-trim: cut clips before they push into dead space
import staging

SB = os.environ.get("SUPABASE_URL", "").rstrip("/")
KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
FAL = os.environ.get("FAL_KEY", "")
POLL = int(os.environ.get("POLL_SECONDS", "10"))
MODEL = os.environ.get("FAL_MODEL", am.DEFAULT_MODEL)
MAX_ATTEMPTS = 3
CLIP_SECONDS = 5
# The renderer's subtle digital drift goes the same way as the AI camera move, so they never fight.
DRIFT_FOR = {"push": "push", "pull": "pull", "pan_left": "pan_l", "pan_right": "pan_r", "glide": "pan_r",
             "orbit_left": "pan_l", "orbit_right": "pan_r", "rise": "push", "descend": "push", "tilt_up": "rise"}
STATIC_BELOW = 2.5        # motion score under this = the AI camera barely moved (logged only; no automatic remake)
BOOST = (" IMPORTANT: the camera must move clearly and continuously for the entire clip, a steady and noticeable"
         " dolly forward through the space with strong parallax. Never hold still.")
VERTICAL_SHOTS = int(os.environ.get("VERTICAL_SHOTS", "0"))   # photos that also get their own AI 9:16 clip; 0 = the Reels crop the wide clips (saves ~$3 a listing)
AI_CLIP_CAP = int(os.environ.get("AI_CLIP_CAP", "10"))   # AI clips per customer listing; extra photos get a free pan/zoom clip
TRANSFORMS = {"build", "staging", "dusk"}   # effects whose room changes on screen: labels wait for the change

S = requests.Session()
S.headers.update({"apikey": KEY, "Authorization": f"Bearer {KEY}"})


_emails = {}

def readable_image(path):
    """A headshot or logo the renderer can open (as PNG). Raises if it can't be read, e.g. an .svg, so the caller
    leaves it off the video instead of failing the whole build."""
    from PIL import Image
    try:
        with Image.open(path) as im:
            im.load()
            if path.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
                return path
            out = os.path.splitext(path)[0] + "-conv.png"
            im.convert("RGBA").save(out)
            return out
    except Exception as e:
        raise RuntimeError(f"can't read {os.path.basename(path)} ({e}); left off the video")

def user_email(user_id):
    """The customer's sign-in email, from Supabase Auth (cached)."""
    if user_id not in _emails:
        try:
            r = S.get(f"{SB}/auth/v1/admin/users/{user_id}", timeout=20)
            _emails[user_id] = (r.json() or {}).get("email") if r.ok else None
        except Exception:
            _emails[user_id] = None
    return _emails[user_id]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ------------------------------------------------------------------ Supabase helpers
def db_get(table, **filters):
    q = {"select": "*", **{k: v for k, v in filters.items()}}
    r = S.get(f"{SB}/rest/v1/{table}", params=q, timeout=30)
    r.raise_for_status()
    return r.json()


def db_patch(table, match: dict, values: dict):
    q = {k: f"eq.{v}" for k, v in match.items()}
    r = S.patch(f"{SB}/rest/v1/{table}", params=q, json=values,
                headers={"Prefer": "return=minimal"}, timeout=30)
    r.raise_for_status()


def db_insert(table, rows):
    r = S.post(f"{SB}/rest/v1/{table}", json=rows, headers={"Prefer": "return=minimal"}, timeout=30)
    r.raise_for_status()


def db_delete(table, match: dict):
    q = {k: f"eq.{v}" for k, v in match.items()}
    r = S.delete(f"{SB}/rest/v1/{table}", params=q, timeout=30)
    r.raise_for_status()


def storage_get(bucket, path, dest):
    url = f"{SB}/storage/v1/object/{bucket}/{urllib.parse.quote(path)}"
    with S.get(url, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    return dest


MAX_UPLOAD = 45 * 1024 * 1024   # Supabase rejects files over 50 MB on this plan; stay well under


def fit_size(src):
    """Re-encode a video that came out too big for storage at a bitrate that fits. Returns the path to upload."""
    if os.path.getsize(src) <= MAX_UPLOAD:
        return src
    try:
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                    "default=nw=1:nk=1", src], capture_output=True, text=True).stdout.strip())
        kbps = max(1500, int(MAX_UPLOAD * 8 / 1000 / dur * 0.92) - 200)   # leave room for the audio
        out = src[:-4] + "-fit.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", src, "-c:v", "libx264", "-preset", "medium",
                        "-b:v", f"{kbps}k", "-maxrate", f"{kbps}k", "-bufsize", f"{kbps * 2}k", "-c:a", "aac",
                        "-b:a", "160k", "-movflags", "+faststart", out], check=True)
        log(f"  shrank {os.path.getsize(src) >> 20} MB -> {os.path.getsize(out) >> 20} MB")
        return out
    except Exception as e:
        log(f"  shrink failed: {e}")
        return src


def storage_put(bucket, path, src, content_type="video/mp4"):
    if content_type.startswith("video/"):
        src = fit_size(src)
    url = f"{SB}/storage/v1/object/{bucket}/{urllib.parse.quote(path)}"
    # big uploads sometimes get their connection dropped mid-way; try again on a fresh connection
    for attempt in range(4):
        try:
            with open(src, "rb") as f:
                sess = S if attempt == 0 else requests.Session()
                if attempt:
                    sess.headers.update(S.headers)
                r = sess.post(url, data=f, headers={"Content-Type": content_type, "x-upsert": "true"}, timeout=900)
            break
        except (requests.ConnectionError, requests.Timeout) as e:
            if attempt == 3:
                raise
            mb = os.path.getsize(src) / 1e6
            log(f"    upload of {path} ({mb:.0f} MB) dropped, retrying: {str(e)[:120]}")
            time.sleep(5 * (attempt + 1))
    if not r.ok:   # say why, not just the status code
        raise RuntimeError(f"upload of {path} failed ({r.status_code}): {r.text[:200]}")


# ------------------------------------------------------------------ fal.ai helpers
def fal_call(url, body=None):
    h = {"Authorization": f"Key {FAL}", "Content-Type": "application/json"}
    r = requests.post(url, json=body, headers=h, timeout=120) if body is not None else requests.get(url, headers=h, timeout=120)
    if r.status_code >= 400:   # keep fal's reason (e.g. which image it rejected), not just the status code
        try:
            detail = json.dumps(r.json().get("detail", r.json()))[:300]
        except Exception:
            detail = r.text[:300]
        raise requests.HTTPError(f"{r.status_code} from fal: {detail}", response=r)
    return r.json()


def apply_crop(src, crop, dest):
    """Cut the photo down to the tall frame the realtor chose for the Reels ({x, y, w, h} as fractions, 9:16).
    No crop: the photo as is."""
    if not isinstance(crop, dict):
        return src
    try:
        from PIL import Image, ImageOps
        im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
        W, H = im.size
        x, y = max(0.0, float(crop["x"])), max(0.0, float(crop["y"]))
        w, h = min(1.0 - x, float(crop["w"])), min(1.0 - y, float(crop["h"]))
        if w < 0.05 or h < 0.05:
            return src
        box = (round(x * W), round(y * H), round((x + w) * W), round((y + h) * H))
        im = im.crop(box)
        if im.width < 1080:   # keep enough detail for the AI clip
            im = im.resize((1080, round(im.height * 1080 / im.width)), Image.LANCZOS)
        im.save(dest, quality=95)
        return dest
    except Exception as e:
        log(f"  crop skipped: {e}")
        return src


def focus_of(s):
    """Center of the realtor's tall crop, as fractions: where 9:16 cuts of the wide clip should look."""
    c = s.get("crop")
    if not isinstance(c, dict):
        return None
    try:
        return [round(float(c["x"]) + float(c["w"]) / 2, 4), round(float(c["y"]) + float(c["h"]) / 2, 4)]
    except (KeyError, TypeError, ValueError):
        return None


def big_enough(path, out, short_side=720):
    """fal.ai turns away photos under 300px, and small listing thumbnails make mushy clips. Enlarge anything whose
    short side is under 720px (sharp Lanczos resample plus a light unsharp mask) so the clip can still be made."""
    from PIL import Image, ImageFilter
    try:
        with Image.open(path) as im:
            im.load()
            w, h = im.size
            if min(w, h) >= short_side:
                return path
            k = short_side / min(w, h)
            big = im.convert("RGB").resize((round(w * k), round(h * k)), Image.LANCZOS)
            big = big.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))
            big.save(out, "JPEG", quality=93)
            log(f"enlarged small photo {w}x{h} -> {big.size[0]}x{big.size[1]}")
            return out
    except Exception as e:
        log("couldn't check photo size:", e)
        return path


# Per-clip fixes Griffin asked for, keyed by (listing address prefix, clip number as shown in the app).
# Each adds a line to the AI prompt and words to avoid, on every new take of that clip (wide and tall).
CLIP_NOTES = {
    ("14200 Royal Harbour", 3): ("The camera pushes slowly straight forward toward the windows with the ocean view at the far end "
                                 "of the kitchen, keeping the island and the windows centered, with no turning or panning to the "
                                 "right or left. Only the walls, cabinets, counters, appliances and windows visible in the photo "
                                 "exist. The wall to the right of the refrigerator stays a solid wall: no hallway, doorway or new "
                                 "room appears anywhere.",
                                 "hallway, corridor, doorway, open door, new doorway, new room, extra rooms, passage, pan right, "
                                 "turning right, rotating, ", 0.9),
    ("14200 Royal Harbour", 7): ("The camera pushes slowly and steadily straight forward toward the ocean and the water, in one "
                                 "smooth forward motion with no turning, panning or pulling back. The marina, boats, water, sky "
                                 "and sunset stay exactly as in the photo.",
                                 "pull back, zoom out, pan, turning, rotating, new buildings, morphing boats, ", 0.85),
    ("6312 Keegans", 8): ("Aerial drone shot. The camera glides smoothly forward and gently down toward the backyard of the "
                          "house outlined by the thin yellow lines (the house with the dark gray roof and the swimming pool), "
                          "ending on a closer aerial view of that backyard and pool, still from above. The yellow outline, the "
                          "house, roof, pool, patio, fences, palm trees, lawn and neighboring homes stay exactly as in the photo. "
                          "Do not add any new structures.",
                          "pergola, white frame, canopy, gazebo, new structures, new buildings, morphing houses, landing, ground level, ", 0.85),
    ("7351 Kinghurst", 2): ("The camera moves slowly straight forward toward the sliding glass doors on the back wall, in one "
                            "steady push, no turning or panning. The decorated Christmas tree with its presents stays exactly "
                            "where it is and stays fully visible and lit the whole time. The room, walls, chandelier and "
                            "doors stay exactly as in the photo.",
                            "tree disappearing, tree changing, turning, panning, new rooms, extra doors, ", 0.85),
    ("7351 Kinghurst", 5): ("Slow, gentle move that stays inside this bathroom the whole time, showing the vanity, mirror and "
                            "glass shower exactly as in the photo. Do not move toward or through any doorway, and do not "
                            "create a hallway, corridor, new door or new room.",
                            "hallway, corridor, passageway, new doorway, new room, walking through a door, ", 0.85),
    ("7351 Kinghurst", 9): ("This is an indoor billiards room with pool tables on carpet. Slow, gentle move across the room "
                            "showing the billiard tables, carpet, walls and windows exactly as in the photo. There is no water "
                            "anywhere in this room: never add a swimming pool, water or a hot tub.",
                            "swimming pool, pool water, water, hot tub, spa, blue water, new rooms, ", 0.85),
    ("1123 E Ross", 4): ("Keep the room exactly as in the photo: the back wall is a plain wall with NO window, and the "
                         "glass sliding door stays on the right side the whole time. Slow, gentle move that stays in "
                         "this dining area. Do not add, move or remove any window, door or opening.",
                         "new window, added window, window on back wall, disappearing door, sliding door vanishing, "
                         "extra opening, new room, ", 0.85),
    ("1675 Temple Ter", 3): ("Show only the space that is in the photo. The camera makes a slow, gentle move within this "
                             "room and stays inside it the whole time. Every wall, doorway and opening stays exactly as "
                             "in the photo: do not create any hallway, corridor, passage, new doorway or new room, and "
                             "never travel through a wall or opening into a space that isn't shown.",
                             "hallway, corridor, passageway, new doorway, new room, imaginary room, extra rooms, walking "
                             "down a hall, flying through a wall, ", 0.85),
    ("21515 San Luis Pass", 1): ("The white garage door is closed and stays completely shut and motionless from the first "
                                 "frame to the last: it never rises, opens, lifts or moves, and no door on the house opens. "
                                 "The camera pulls straight back and rises up away from this house in one smooth continuous "
                                 "move, zooming out until it reaches the high aerial view over the beach and ocean exactly as "
                                 "in the final frame, with this house under the red pin. The camera never turns, never "
                                 "travels along a road and never moves to any other house.",
                                 "garage door opening, garage door rising, garage door lifting, open garage, garage door "
                                 "moving, door opening, doors moving, turning, banking, flying along a road, travelling "
                                 "down a street, different house, ", 0.85),
    ("21515 San Luis Pass", 2): ("The camera pulls straight back and up away from the house, zooming out until the ocean view "
                                 "fills the frame. Never turn, travel along or fly down any other street.",
                                 "turning onto another street, flying down a street, different house, "),
    ("21515 San Luis Pass", 14): ("Show only what is in the photo. Do not add a pool or any new water.",
                                  "swimming pool, pool, new water, added water features, "),
    ("21515 San Luis Pass", 3): ("A single small motorboat cruises steadily across the water at a moderate, natural pace with a gentle wake, not racing and not drifting; it stays on the water the whole time.", "speeding boat, racing boat, boat on land, boat flying, boat appearing from nowhere, "),
    ("21515 San Luis Pass", 4): ("A single small motorboat cruises steadily across the water at a moderate, natural pace with a gentle wake, not racing and not drifting; it stays on the water the whole time.", "speeding boat, racing boat, boat on land, boat flying, boat appearing from nowhere, "),
    ("21515 San Luis Pass", 16): ("Stay on the pier and the water for the entire clip. Never transition, fade or cut "
                                  "to another scene or any room. A single small motorboat cruises steadily across the water at a moderate, natural pace with a gentle wake, not racing and not drifting; it stays on the water the whole time.",
                                  "speeding boat, racing boat, boat on land, boat flying, boat appearing from nowhere, transition, fade, dissolve, cut to another scene, interior, living room, indoor room, "
                                  "sofa, furniture, "),
    ("16018 Lower Lake", 1): ("The camera starts close on the front door and pulls straight back, away from the house, in one "
                              "smooth continuous move, until the whole front of the house is in view exactly as in the final "
                              "frame. The camera never moves toward the door, never goes through the door or inside, and the "
                              "front door stays closed the entire time.",
                              "going through the door, entering the house, moving toward the door, door opening, interior, "
                              "hallway, foyer, ", 0.8),
    ("32451 Violet Dancer", 1): ("The camera starts close on the front door and pulls straight back, away from the house, in one "
                              "smooth continuous move, until the whole front of the house is in view exactly as in the final "
                              "frame. The camera never moves toward the door, never goes through the door or inside, and the "
                              "front door stays closed the entire time.",
                              "going through the door, entering the house, moving toward the door, door opening, interior, "
                              "hallway, foyer, ", 0.8),
    ("12372 Folklore", 1): ("The camera starts close on the front door and pulls straight back, away from the house, in one "
                              "smooth continuous move, until the whole front of the house is in view exactly as in the final "
                              "frame. The camera never moves toward the door, never goes through the door or inside, and the "
                              "front door stays closed the entire time.",
                              "going through the door, entering the house, moving toward the door, door opening, interior, "
                              "hallway, foyer, ", 0.8),
    ("1080 Kewannee", 7): ("The camera rises smoothly up and back from the screened pool enclosure in one continuous drone "
                           "move, climbing high above the backyard and pulling away from the house until it is far above "
                           "the neighborhood, looking back at the home with the lake on the horizon exactly as in the final "
                           "frame. It never goes into the house or any room.",
                           "interior, room, indoor, living room, going inside, entering the house, door opening, new pool, "
                           "extra pool, ", 0.8),
    ("32451 Violet Dancer", 5): ("The camera makes a slow, short sideways slide along the dining table, staying at the same "
                                 "distance the whole time. It does not move forward, it never goes toward or through any doorway, "
                                 "opening or hall, and only the dining area and the walls exactly as they are in the photo are "
                                 "ever shown.",
                                 "hallway, corridor, new room, doorway, walking through a door, moving forward, push in, "
                                 "extra room, stairs, ", 0.8),
    ("14312 Leafy Willow", 4): ("The camera makes a slow, short sideways slide along the kitchen counters, stove and "
                                "refrigerator, staying at the same distance the whole time. It does not move forward, it never "
                                "goes toward or through any doorway or hall, and only the kitchen and the walls and doors "
                                "exactly as they are in the photo are ever shown.",
                                "hallway, corridor, new room, doorway, walking through a door, moving forward, push in, "
                                "extra room, extra doors, ", 0.8),
    ("14312 Leafy Willow", 13): ("Outdoor view of the community pond. The camera makes a slow, gentle sideways drift along "
                                 "the pond, staying outside at the same height and distance the whole time. The pond, grass, "
                                 "young trees and tree line stay exactly as in the photo; no buildings, rooms, walls, windows "
                                 "or doorways ever appear.",
                                 "room, interior, walls, window frame, doorway, building, house, indoor, reflection of a room, "
                                 "transition, morphing, ", 0.8),
    ("14312 Leafy Willow", 15): ("Exterior of the two-story house. The camera makes a slow, smooth push in toward the front "
                                 "of the house from where it starts, ending well before the house; it stays outside the whole "
                                 "time. The house, roof, windows, garage and fence stay exactly as in the photo: same "
                                 "windows, same size, nothing added or changed.",
                                 "new windows, changed facade, extra windows, interior, entering the house, morphing, "
                                 "different house, ", 0.8),
    ("3500 Harmon", 1): ("Aerial drone shot at golden hour. The camera starts high above the University of Texas campus with "
                         "the UT Tower and its red-tile-roofed buildings exactly as in the first frame, then flies smoothly forward "
                         "and gently descends over tree-lined Austin neighborhood streets in one continuous, steady glide, arriving "
                         "at street level in front of the modern three-story gray and white home with the black slatted fence, "
                         "ending exactly on the final frame. Smooth, cinematic, no cuts.",
                         "cut, jump cut, fade, morphing buildings, warping, melting, people, cars crashing, text, watermark, ", 0.7),
    ("2015 Veal", 1): ("The camera rises straight up from in front of the house in one smooth, continuous vertical "
                       "ascent, tilting down as it climbs, until it is directly above the property looking down exactly "
                       "as in the final frame. It stays outside the entire time: it never moves toward the house, never "
                       "goes through a door or window, and never shows any interior or any room.",
                       "interior, room, indoor, hallway, living room, going inside, entering the house, flying through "
                       "the door, door opening, window, ", 0.8),
}
# Per-listing render settings Griffin asked for that the builder has no control for yet.
JOB_OVERRIDES = {
    # 3500 Harmon Ave #7: address title off at 3s, then the first clip's label bottom left; end card with the
    # address and "Schedule your showing today", no agent name or phone.
    "a33df573-4a05-4cd6-9e67-2c79673dac6c": {"title_until": 3.0, "outro": "simple",
                                             "outro_kicker": "SCHEDULE YOUR SHOWING TODAY"},
    # 621 Baker St (Rocky Spoonts): his "Your Home Sold Guaranteed" banner as a closing card after the end card.
    # Branded walkthroughs only (the MLS version has no end card, so it never shows there).
    # 34 Calypso Cay, Destin: an Airbnb, so no street address on screen (town only) and a booking end card.
    "93c96168-a316-418c-ba01-73c5023be457": {"address": "", "outro_kicker": "BOOK YOUR STAY"},
    # Rocky also wants the opening to sit on the Apple Tree Apartments sign for ~2.5s before the first clip moves.
    "88820d7f-1a97-409c-8835-765e856fbfa1": {"hold_first": 2.5, "end_banner": os.path.join(HERE, "oneoff", "rocky-banner.png"),
                                             "end_note": ["Conditions apply", "Contact Rocky Spoonts Real Estate LLC",
                                                          "for full program terms and eligibility"]},
}
# Clips cut short on request: (address prefix, clip number as shown in the builder) -> seconds of the clip used.
CLIP_KEEP = {
    ("7211 Foxside", 4): 2.5, ("7211 Foxside", 5): 2.5, ("7211 Foxside", 6): 2.5,
}

_note_cache = {}


def clip_note(shot):
    lid = shot.get("listing_id")
    if not lid:
        return None
    if lid not in _note_cache:
        found = {}
        try:
            l = db_get("listings", id=f"eq.{lid}", select="address")
            addr = (l[0].get("address") or "") if l else ""
            rules = {n: v for (pre, n), v in CLIP_NOTES.items() if addr.lower().startswith(pre.lower())}
            if rules:
                order = [x["id"] for x in db_get("shots", listing_id=f"eq.{lid}", select="id,position", order="position")]
                found = {order[n - 1]: v for n, v in rules.items() if n <= len(order)}
        except Exception as e:
            log(f"clip note lookup failed: {e}")
            return None
        _note_cache[lid] = found
    return _note_cache[lid].get(shot["id"])


def fit_aspect(path, out, lo=0.45, hi=2.3):
    """Center-crop a panorama or very tall image into a shape the video model accepts (0.4 to 2.5 wide:tall)."""
    from PIL import Image
    try:
        im = Image.open(path); w, h = im.size; r = w / h
        if lo <= r <= hi: return path
        if r > hi: nw = int(h * 16 / 9); im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
        else: nh = int(w * 16 / 9); im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
        im.convert("RGB").save(out, quality=95); log(f"  end photo {w}x{h} cropped to {im.size[0]}x{im.size[1]}")
        return out
    except Exception as e:
        log(f"  fit_aspect skipped: {e}"); return path


def submit_clip(shot, index, user_id, orient="h"):
    """Download the photo, apply its effect, send it to fal.ai, and mark that orientation as generating.
    orient "h" = the 16:9 clip (review + MLS tour); "v" = a centered 9:16 clip for the vertical videos."""
    with tempfile.TemporaryDirectory() as tmp:
        src = storage_get("photos", shot["photo_path"], os.path.join(tmp, "photo" + os.path.splitext(shot["photo_path"])[1]))
        src = big_enough(src, os.path.join(tmp, "photo-big.jpg"))
        kind = effects.kind_of(shot, index)
        if orient == "v":   # the Reels clip: the realtor's tall crop if they set one, else a centered vertical
            src = apply_crop(src, shot.get("crop"), os.path.join(tmp, "cropped.jpg"))
            src = effects.make_vertical(src, kind, os.path.join(tmp, "vertical.jpg"))
        end_src = None
        if (shot.get("effect") == "frames") and shot.get("end_photo_path"):
            end_src = storage_get("photos", shot["end_photo_path"],
                                  os.path.join(tmp, "end" + os.path.splitext(shot["end_photo_path"])[1]))
            end_src = big_enough(end_src, os.path.join(tmp, "end-big.jpg"))
            end_src = fit_aspect(end_src, os.path.join(tmp, "end-fit.jpg"))   # Kling refuses end frames past 2.5:1
            if orient == "v":
                end_src = effects.make_vertical(end_src, kind, os.path.join(tmp, "end_vertical.jpg"))
        custom = am.parse_custom(shot.get("move"))
        chosen = custom is not None or (shot.get("move") or "auto") in am.MOVES_BOLD   # the realtor picked the camera
        mv = am.pick_move({"label": shot["label"], "sub": shot["sub"], "move": shot.get("move") or "auto"}, index)
        cam = am.custom_prompt(custom) if custom else am.MOVES_BOLD[mv]
        base = am.BASE_BOLD
        outside = kind in ("exterior", "aerial")
        if outside:   # keep the camera outside: interior wording makes it fly in the front door and invent a room
            base = am.EXT_BASE
            if not custom: cam = am.EXT_MOVES.get(mv, am.EXT_MOVES["rise"])
        elif orient == "v" and not chosen:
            # tall frames already show less of the room: a strong push-in reads as "too zoomed in", so drift gently
            cam = am.MOVES.get(mv, am.MOVES["push"]); base = am.BASE
        fx = shot.get("effect") or "none"
        body, _ = effects.kling_body(fx, kind, src, tmp, f"{base} {cam}",
                                     shot.get("stage_style") or "modern", shot.get("stage_room") or "auto", end_src,
                                     SHOT_STAGE_NOTES.get(shot["id"], ""), staged_end(shot, orient, tmp))
        if chosen and fx not in ("none", "reveal", "frames"):
            body["prompt"] += " Camera direction: " + cam
        if fx == "frames" and shot["id"] in FRAME_PROMPTS:
            body["prompt"] = FRAME_PROMPTS[shot["id"]]   # full replacement: the stock walk-through-the-home wording doesn't fit
            body["cfg_scale"] = max(body.get("cfg_scale", 0.6), 0.8)
        elif fx == "frames" and shot["id"] in FRAME_NOTES:
            body["prompt"] += " " + FRAME_NOTES[shot["id"]]
            body["negative_prompt"] = "garage door opening, doors opening, objects moving, " + body.get("negative_prompt", "")
            body["cfg_scale"] = max(body.get("cfg_scale", 0.6), 0.8)
        if (shot.get("error") or "").startswith("static") and orient == "h":
            body["prompt"] += am.EXT_BOOST if outside else BOOST   # the last take barely moved
            body["cfg_scale"] = max(body.get("cfg_scale", 0.6), 0.8)
        body.setdefault("negative_prompt", am.NEGATIVE)
        if outside and fx in ("none", "reveal"):
            body["negative_prompt"] = am.EXT_NEGATIVE + body["negative_prompt"]
        if not outside and fx in ("none", "reveal"):
            # rooms (bedrooms worst of all) kept flying out a window or glass door into a made-up backyard
            bed = re.search(r"\b(bed\w*|suite|primary|master|guest|nursery|kids?)\b",
                            f"{shot.get('label') or ''} {shot.get('sub') or ''}".lower())
            if bed and not chosen:   # auto move on a bedroom: circle the bed (the focus), no forward travel toward the windows
                body["prompt"] = body["prompt"].replace(cam, am.BED_ORBIT_V if orient == "v" else am.BED_ORBIT)
            body["prompt"] += am.ROOM_GUARD + (am.BED_GUARD if bed else "")
            body["negative_prompt"] = am.ROOM_NEGATIVE + body["negative_prompt"]
            if bed: body["cfg_scale"] = max(body.get("cfg_scale", 0.5), 0.75)
        note = clip_note(shot)
        if note and fx == "frames":   # the stock frames wording walks room to room; the note describes this move instead
            body["prompt"] = (f"{note[0]} One continuous, stable, photorealistic take with natural parallax, no cuts, "
                              "no morphing. It ends exactly on the final frame.")
        elif note:
            body["prompt"] = f"{body['prompt']} {note[0]}"
            body["negative_prompt"] = note[1] + body.get("negative_prompt", "")
            if len(note) > 2:   # follow this note more strictly
                body["cfg_scale"] = max(body.get("cfg_scale", 0.5), note[2])
        body["duration"] = str(CLIP_SECONDS)
        leg2 = None
        if fx == "frames" and end_src and shot.get("via_photo_path"):
            # photo to photo to photo: this body goes start -> middle stop, a second one goes middle stop -> end;
            # step_poll joins the two takes on the shared middle frame into one clip
            if orient == "v":
                raise RuntimeError("photo-to-photo-to-photo: the tall videos crop the wide clip")
            via = storage_get("photos", shot["via_photo_path"], os.path.join(tmp, "via" + os.path.splitext(shot["via_photo_path"])[1]))
            via = fit_aspect(big_enough(via, os.path.join(tmp, "via-big.jpg")), os.path.join(tmp, "via-fit.jpg"))
            d1, d2 = os.path.join(tmp, "leg1"), os.path.join(tmp, "leg2")
            os.makedirs(d1); os.makedirs(d2)
            body, _ = effects.kling_body("frames", kind, src, d1, "", end_src=via)
            body2, _ = effects.kling_body("frames", kind, via, d2, "", end_src=end_src)
            fn = FLIGHT_NOTES.get(shot["id"])
            if fn:   # steer a leg (e.g. fly into the house under the map pin, not the one in the middle)
                for b, note in ((body, fn[0]), (body2, fn[1])):
                    if note:
                        b["prompt"] = note + " One continuous, stable, photorealistic take with natural parallax, no cuts, no morphing."
                        b["cfg_scale"] = 0.8
            for b in (body, body2):
                b["negative_prompt"] = b.get("negative_prompt", "") + ", " + am.NEGATIVE
                b["duration"] = str(CLIP_SECONDS)
            leg2 = fal_call(f"https://queue.fal.run/{MODEL}", body2)
        r = fal_call(f"https://queue.fal.run/{MODEL}", body)
    if orient == "v":
        db_patch("shots", {"id": shot["id"]}, {"vclip_status": "generating", "vfal_status_url": r["status_url"],
                                                "vfal_response_url": r["response_url"]})
    else:
        db_patch("shots", {"id": shot["id"]}, {
            "clip_status": "generating", "fal_status_url": r["status_url"],
            "fal_response_url": r["response_url"], "clip_attempts": (shot.get("clip_attempts") or 0) + 1,
            "approved": False, "error": None,
            # (only touched once the column exists: the key comes back on every shot after migration 0033)
            **({"flight": {"status_url": leg2["status_url"], "response_url": leg2["response_url"]} if leg2 else None}
               if (leg2 or "flight" in shot) else {}),
        })
    log(f"  shot {index + 1} [{orient}]: submitted [{shot.get('effect') or 'none'} · {shot.get('move') if custom else mv}]")


def ai_cost_units(shot):
    """AI clips a photo costs: a photo-to-photo flight through a middle photo is two."""
    return 2 if (shot.get("effect") == "frames" and shot.get("end_photo_path") and shot.get("via_photo_path")) else 1


def pan_shot_ids(l, shots):
    """Photos past the AI-clip cap get a free pan/zoom clip instead of an AI one (owner's listings are never capped).
    Photos with an effect the customer chose, then the opening photo, then the rest in order get the AI budget first."""
    if l.get("user_id") == GRIFFIN_UID or AI_CLIP_CAP <= 0:
        return set()
    todo = [s for s in shots if s["clip_status"] in ("none", "failed", "queued")]
    done = sum(ai_cost_units(s) for s in shots if s["clip_status"] not in ("none", "failed", "queued"))
    order = sorted(todo, key=lambda s: (0 if (s.get("effect") or "none") != "none" else 1 if s["position"] == 0 else 2, s["position"]))
    budget, pan = AI_CLIP_CAP - done, set()
    for s in order:
        u = ai_cost_units(s)
        if (s.get("effect") or "none") == "none" and budget < u:
            pan.add(s["id"])
        else:
            budget -= u
    return pan


def make_pan_clip(shot, index, user_id):
    """A free 5-second clip from the photo itself: a slow push-in or a gentle sideways glide, no AI."""
    with tempfile.TemporaryDirectory() as tmp:
        src = storage_get("photos", shot["photo_path"], os.path.join(tmp, "photo" + os.path.splitext(shot["photo_path"])[1]))
        n = CLIP_SECONDS * 30
        moves = [
            f"zoompan=z='1+0.10*on/{n}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'",            # push in
            f"zoompan=z='1.10':x='(iw-iw/zoom)*on/{n}':y='ih/2-(ih/zoom/2)'",                   # glide right
            f"zoompan=z='1.10':x='(iw-iw/zoom)*(1-on/{n})':y='ih/2-(ih/zoom/2)'",               # glide left
        ]
        vf = ("scale=3840:2160:force_original_aspect_ratio=increase,crop=3840:2160,"
              f"{moves[index % len(moves)]}:d={n}:s=1920x1080:fps=30,setsar=1")
        dest = os.path.join(tmp, "pan.mp4")
        r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-i", src, "-vf", vf, "-frames:v", str(n),
                            "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p", dest],
                           capture_output=True, text=True)
        if r.returncode != 0 or not os.path.exists(dest):
            raise RuntimeError(f"pan clip failed: {r.stderr[-200:]}")
        path = f"{user_id}/{shot['listing_id']}/{shot['id']}-pan-{int(time.time())}.mp4"
        storage_put("clips", path, dest)
    db_patch("shots", {"id": shot["id"]}, {"clip_status": "ready", "clip_path": path, "error": None})
    log(f"  shot {index + 1}: free pan clip (over the {AI_CLIP_CAP}-clip AI cap)")


def wants_vertical(l, index):
    return index < VERTICAL_SHOTS   # every listing gets the vertical Reel pack


# ------------------------------------------------------------------ steps
def step_queued():
    for l in db_get("listings", status="eq.queued", order="created_at"):
        log(f"listing {l['id'][:8]} queued -> generating")
        shots = db_get("shots", listing_id=f"eq.{l['id']}", order="position")
        try:
            pan = pan_shot_ids(l, shots)
            for i, s in enumerate(shots):
                if s["id"] in pan:
                    make_pan_clip(s, i, l["user_id"])
                    continue
                if s["clip_status"] in ("none", "failed", "queued"):
                    submit_clip(s, i, l["user_id"])
                if wants_vertical(l, i) and (s.get("vclip_status") or "none") in ("none", "failed"):
                    try:
                        submit_clip(s, i, l["user_id"], "v")
                    except Exception as e:   # vertical is a bonus: the 9:16 videos fall back to cropping
                        log(f"  shot {i + 1} vertical failed: {e}")
                        db_patch("shots", {"id": s["id"]}, {"vclip_status": "failed"})
            db_patch("listings", {"id": l["id"]}, {"status": "generating", "error": None})
        except Exception as e:
            log("  submit failed:", e)
            db_patch("listings", {"id": l["id"]}, {"status": "failed", "error": f"Could not start clips: {e}"[:400]})
            notify.failed(user_email(l["user_id"]), l, "the clips could not be started")


def step_redo():
    for s in db_get("shots", clip_status="eq.redo"):
        if (s.get("clip_attempts") or 0) >= MAX_ATTEMPTS + 6:   # 5 customer redos per listing + retries after errors
            db_patch("shots", {"id": s["id"]}, {"clip_status": "ready", "error": "Redo limit reached"})
            continue
        l = db_get("listings", id=f"eq.{s['listing_id']}")
        if not l:
            continue
        idx = s["position"]
        log(f"listing {s['listing_id'][:8]} redo shot {idx + 1}")
        try:
            static = (s.get("error") or "").startswith("static")
            submit_clip(s, idx, l[0]["user_id"])
            # a plain redo leaves the tall clip the realtor already saw; it's only made here if it never was
            if wants_vertical(l[0], idx) and not static and (s.get("vclip_status") or "none") in ("none", "failed"):
                try:
                    submit_clip(s, idx, l[0]["user_id"], "v")
                except Exception as e:
                    db_patch("shots", {"id": s["id"]}, {"vclip_status": "failed"})
        except Exception as e:
            db_patch("shots", {"id": s["id"]}, {"clip_status": "failed", "error": str(e)[:400]})


def step_vredo():
    """A new Reel crop on a photo that already has its vertical clip: remake just that clip."""
    for s in db_get("shots", vclip_status="eq.redo"):
        l = db_get("listings", id=f"eq.{s['listing_id']}")
        if not l:
            continue
        log(f"listing {s['listing_id'][:8]} new reel crop, shot {s['position'] + 1}")
        try:
            submit_clip(s, s["position"], l[0]["user_id"], "v")
        except Exception as e:
            log(f"  vertical redo failed: {e}")
            db_patch("shots", {"id": s["id"]}, {"vclip_status": "failed"})


def _download(url, dest):
    with requests.get(url, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)


def step_poll():
    for orient, status_f, st_url, res_url, path_f in (("h", "clip_status", "fal_status_url", "fal_response_url", "clip_path"),
                                                      ("v", "vclip_status", "vfal_status_url", "vfal_response_url", "vclip_path")):
        for s in db_get("shots", **{status_f: "eq.generating"}):
            try:
                st = fal_call(s[st_url]).get("status")
            except Exception as e:
                log("  status check error:", e)
                continue
            if st != "COMPLETED":
                continue
            fl = s.get("flight") if orient == "h" else None
            if fl:   # photo to photo to photo: the second leg has to be done too
                try:
                    if fal_call(fl["status_url"]).get("status") != "COMPLETED":
                        continue
                except Exception as e:
                    log("  status check error (leg 2):", e)
                    continue
            listing = db_get("listings", id=f"eq.{s['listing_id']}")
            if not listing:
                continue
            user_id = listing[0]["user_id"]
            try:
                res = fal_call(s[res_url])
                url = (res.get("video") or {}).get("url")
                if not url:
                    raise RuntimeError(res.get("detail") or "fal.ai returned no video")
                with tempfile.TemporaryDirectory() as tmp:
                    dest = os.path.join(tmp, "clip.mp4")
                    _download(url, dest)
                    if fl:
                        url2 = (fal_call(fl["response_url"]).get("video") or {}).get("url")
                        if not url2:
                            raise RuntimeError("fal.ai returned no video for the second leg")
                        leg2 = os.path.join(tmp, "leg2.mp4"); _download(url2, leg2)
                        joined = os.path.join(tmp, "joined.mp4")
                        # one clip: leg 2 drops its first frame so the shared middle photo isn't shown twice
                        j = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", dest, "-i", leg2, "-filter_complex",
                                            "[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,setsar=1[a];"
                                            "[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,setsar=1,"
                                            "trim=start_frame=1,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0[v]",
                                            "-map", "[v]", "-c:v", "libx264", "-crf", "17", "-preset", "veryfast",
                                            "-pix_fmt", "yuv420p", joined], capture_output=True, text=True)
                        if j.returncode != 0 or not os.path.exists(joined):
                            raise RuntimeError(f"joining the two legs failed: {j.stderr[-200:]}")
                        dest = joined
                    suffix = "-v" if orient == "v" else ""
                    # a new name for every take, so the page (and any cache) never shows the old clip under the new one
                    path = f"{user_id}/{s['listing_id']}/{s['id']}-{s.get('clip_attempts') or 1}{suffix}-{int(time.time())}.mp4"
                    storage_put("clips", path, dest)
                    score = motion_score(dest)
                upd = {status_f: "ready", path_f: path}
                if orient == "h": upd["error"] = None
                # No automatic remakes for clips that barely move: customers redo clips themselves (5 per listing).
                db_patch("shots", {"id": s["id"]}, upd)
                log(f"  shot {s['position'] + 1} [{orient}] of {s['listing_id'][:8]}: {upd[status_f]} · motion {score:.1f}")
            except Exception as e:
                log(f"  shot {s['position'] + 1} [{orient}]: result failed: {e}")
                if orient == "v":
                    db_patch("shots", {"id": s["id"]}, {"vclip_status": "failed"})
                elif (s.get("clip_attempts") or 0) < MAX_ATTEMPTS:
                    db_patch("shots", {"id": s["id"]}, {"clip_status": "redo", "error": str(e)[:400]})
                else:
                    db_patch("shots", {"id": s["id"]}, {"clip_status": "failed", "error": str(e)[:400]})


def step_to_review():
    for l in db_get("listings", status="eq.generating"):
        shots = db_get("shots", listing_id=f"eq.{l['id']}")
        states = {s["clip_status"] for s in shots}
        if states & {"queued", "generating", "redo", "none"}:
            continue
        if any((s.get("vclip_status") or "none") == "generating" for s in shots):
            continue   # vertical clips still coming
        if states == {"failed"}:
            db_patch("listings", {"id": l["id"]}, {"status": "failed", "error": "No clips could be made. Try different photos."})
            notify.failed(user_email(l["user_id"]), l, "none of the photos could be turned into clips. Try different photos")
        elif l.get("auto_render"):   # made by the reply agent: no clip review, straight to the final videos
            db_patch("listings", {"id": l["id"]}, {"status": "rendering"})
            log(f"listing {l['id'][:8]} -> rendering (agent)")
        else:
            db_patch("listings", {"id": l["id"]}, {"status": "review"})
            log(f"listing {l['id'][:8]} -> review")
            notify.clips_ready(user_email(l["user_id"]), l)


class Cancelled(Exception):
    """The listing was taken out of 'rendering' (e.g. sent back to review) while its videos were being built."""


def still_rendering(listing_id):
    rows = db_get("listings", id=f"eq.{listing_id}", select="status")
    if not rows or rows[0]["status"] != "rendering":
        raise Cancelled()


def step_render():
    for l in db_get("listings", status="eq.rendering", order="updated_at"):
        log(f"listing {l['id'][:8]} rendering {l['formats']}")
        try:
            n = render_listing(l)
            db_patch("listings", {"id": l["id"]}, {"status": "done", "error": None})
            notify.pack_ready(user_email(l["user_id"]), l, n)
            log(f"listing {l['id'][:8]} -> done")
        except Cancelled:
            log(f"listing {l['id'][:8]} build cancelled, nothing saved")
        except Exception as e:
            traceback.print_exc()
            # back to review: the clips are fine, so the realtor can just press "Make my videos" again
            db_patch("listings", {"id": l["id"]}, {"status": "review", "error": f"Video build failed: {e}"[:400]})
            notify.failed(user_email(l["user_id"]), l, "the final video could not be built")


def step_mls_add():
    """A finished listing flagged reel_shots.mls_add gets its unbranded MLS walkthrough added to the latest version
    (no new version, no new AI clips); the flag is cleared either way so it never repeats."""
    for l in db_get("listings", status="eq.done", reel_shots='cs.{"mls_add":true}'):
        rs = dict(l.get("reel_shots") or {}); rs.pop("mls_add", None)
        db_patch("listings", {"id": l["id"]}, {"reel_shots": rs})
        log(f"listing {l['id'][:8]} adding the MLS version")
        try:
            render_listing(l, extra={"mls_only": True})
            post = list(l.get("post_to") or [])
            if "mls" not in post:
                db_patch("listings", {"id": l["id"]}, {"post_to": post + ["mls"]})
            log(f"listing {l['id'][:8]} MLS version added")
        except Exception as e:
            traceback.print_exc()
            log(f"listing {l['id'][:8]} MLS add failed: {e}")


def render_listing(l, extra=None):
    """extra: {"kind", "headline"} builds just one more full walkthrough with that headline on the opening
    shot and adds it to the latest version, next to the original (which stays as it was)."""
    shots = db_get("shots", listing_id=f"eq.{l['id']}", order="position")
    prof = (db_get("profiles", id=f"eq.{l['user_id']}") or [{}])[0]
    with tempfile.TemporaryDirectory() as tmp:
        media = os.path.join(tmp, "media"); os.makedirs(media)
        job_shots = []
        vpath = {}   # horizontal clip path -> centered vertical clip path, for the 9:16 videos
        for s in shots:
            fx = s.get("effect") or "none"
            if s["clip_status"] == "ready" and s.get("clip_path"):
                p = storage_get("clips", s["clip_path"], os.path.join(media, f"{s['id']}.mp4"))
                rel = os.path.relpath(p, tmp)
                shot = {"id": s["id"], "path": rel, "label": s["label"], "sub": s["sub"], "effect": fx, "focus": focus_of(s),
                        "crop": s.get("crop") if isinstance(s.get("crop"), dict) else None,
                        "duration": 5.0 if fx in TRANSFORMS else 4.6}
                if fx in TRANSFORMS: shot["label_delay"] = 0.6   # show the label once the room has transformed
                elif fx == "none":
                    k = trim.keep_until(p, engine.probe_duration(p), s.get("label") or "", S)
                    if k:
                        shot["keep"] = round(k, 2)
                        log(f"  shot {s['position'] + 1} ({s.get('label') or 'untitled'}): trimmed to {k:.1f}s, the rest is dead space")
                cut = next((v for (pre, n), v in CLIP_KEEP.items() if (l.get("address") or "").startswith(pre) and n == s["position"] + 1), None)
                if cut and not s.get("keep"):   # cut short on request (CLIP_KEEP), unless the builder already set a cut
                    s["keep"] = cut
                if fx == "frames" and s.get("via_photo_path") and not s.get("keep"):
                    s["keep"] = 10   # photo to photo to photo: both legs play, start to finish
                if s.get("keep") and float(s["keep"]) >= 9.9:   # "play it all": no auto trim, hold the whole clip
                    shot.pop("keep", None); shot["full"] = True   # the paid-length trim leaves it whole too
                    shot["duration"] = max(shot["duration"], round(engine.probe_duration(p) - 0.1, 2))
                    log(f"  shot {s['position'] + 1}: full clip, {shot['duration']:.1f}s")
                elif s.get("keep"):   # cut by hand: only the first N seconds of this clip are used, in every video
                    shot["keep"] = round(min(float(s["keep"]), shot.get("keep") or 99), 2)
                    log(f"  shot {s['position'] + 1}: cut to its first {shot['keep']:.1f}s")
                ramp = ((l.get("reel_shots") or {}).get("ramp") or {}).get(str(s["position"]))
                if ramp:   # speed ramp: play this whole clip, sped up at the start, in about `ramp` seconds
                    shot.pop("keep", None); shot["full"] = True; shot["ramp_to"] = float(ramp)
                    shot["duration"] = max(shot["duration"], round(engine.probe_duration(p) - 0.1, 2))
                    log(f"  shot {s['position'] + 1}: speed ramp, whole clip in {float(ramp):.1f}s")
                cv = am.parse_custom(s.get("move"))   # digital drift follows the AI camera
                shot["drift_move"] = am.custom_drift(cv) if cv else DRIFT_FOR.get(am.pick_move(s, s["position"]), "push")
                job_shots.append(shot)
                if s.get("vclip_status") == "ready" and s.get("vclip_path"):
                    try:
                        vp = storage_get("clips", s["vclip_path"], os.path.join(media, f"{s['id']}-v.mp4"))
                        vpath[rel] = os.path.relpath(vp, tmp)
                    except Exception as e:
                        log(f"  vertical clip download failed: {e}")
            else:  # clip failed: fall back to classic pan/zoom on the photo
                ext = os.path.splitext(s["photo_path"])[1] or ".jpg"
                p = storage_get("photos", s["photo_path"], os.path.join(media, f"{s['id']}{ext}"))
                job_shots.append({"id": s["id"], "path": os.path.relpath(p, tmp), "label": s["label"], "sub": s["sub"], "effect": "none",
                                  "focus": focus_of(s)})
        if job_shots and not JOB_OVERRIDES.get(l["id"], {}).get("title_until"):
            job_shots[0]["label"] = ""; job_shots[0]["sub"] = ""   # title card sits over the first shot
        agent = {"name": prof.get("full_name") or "", "title": prof.get("title") or "",
                 "brokerage": prof.get("brokerage") or "", "phone": prof.get("phone") or ""}
        for k in ("headshot", "logo"):
            path = prof.get(f"{k}_path")
            if path:
                try:
                    dest = storage_get("branding", path, os.path.join(media, k + (os.path.splitext(path)[1] or ".png")))
                    agent[k] = os.path.relpath(readable_image(dest), tmp)
                except Exception as e:
                    log(f"  {k} download failed: {e}")
        outro = l["outro"]
        if outro == "client":   # a photographer delivering the client agent's branding
            agent = {"name": l.get("client_name") or "", "title": "", "brokerage": l.get("client_brokerage") or "",
                     "phone": l.get("client_phone") or ""}
            for k in ("headshot", "logo"):
                path = l.get(f"client_{k}_path")
                if path:
                    try:
                        dest = storage_get("branding", path, os.path.join(media, "client-" + k + (os.path.splitext(path)[1] or ".png")))
                        agent[k] = os.path.relpath(readable_image(dest), tmp)
                    except Exception as e:
                        log(f"  client {k} download failed: {e}")
            outro = "branded"
        if outro == "branded" and not (agent["name"] or agent["phone"]):
            outro = "simple"   # no branding saved yet
        end_img = bug_img = None   # the realtor's own end card design, and a small mark for the corner
        for key in ("end_card_path", "bug_path"):
            if l.get(key):
                try:
                    dest = storage_get("branding", l[key], os.path.join(media, key + (os.path.splitext(l[key])[1] or ".png")))
                    if key == "end_card_path": end_img = dest
                    else: bug_img = dest
                except Exception as e:
                    log(f"  {key} download failed: {e}")
        if end_img:
            outro = "none"   # their own card closes the video instead of ours
        music = None   # a track from the built-in library, or the customer's own upload
        mid = l.get("music") or "none"
        if mid == "custom" and l.get("music_path"):
            try:
                music = storage_get("photos", l["music_path"], os.path.join(media, "music" + (os.path.splitext(l["music_path"])[1] or ".mp3")))
            except Exception as e:
                log(f"  music download failed: {e}")
        elif mid != "none":
            lib = os.path.join(HERE, "engine", "music", f"{mid}.mp3")
            music = lib if os.path.exists(lib) else None
        job = {
            "template": l["template"], "transition": l.get("transition") or "crossfade", "pace": l.get("pace") or "normal", "kicker": l["kicker"] or "NOW AVAILABLE", "headline": l["headline"] or "",
            "address": l["address"], "city_line": l["city_line"],
            "stats": {"beds": l.get("beds"), "baths": l.get("baths"), "sqft": l.get("sqft"),
                      "acres": l.get("acres"), "price": l.get("price")},
            "shots": job_shots, "agent": agent, "outro": outro, "music": music,
            "no_text": bool(l.get("no_text")),
            "min_seconds": (l.get("reel_shots") or {}).get("min_seconds"),
            "max_seconds": (l.get("reel_shots") or {}).get("max_seconds"),
        }
        job.update(JOB_OVERRIDES.get(l["id"], {}))
        # each build is a new version (V1, V2, ...); earlier versions stay so the realtor can compare
        prev = db_get("renders", listing_id=f"eq.{l['id']}", select="version")
        ver = max([int(r.get("version") or 1) for r in prev] or [0]) + 1
        made = []
        pack = reels.build_pack(job, l)
        if (l.get("reel_shots") or {}).get("tour_only"):   # client paid for the walkthrough only: no Reel pack
            pack = [item for item in pack if item["kind"] == "tour"]
        if extra and extra.get("mls_only"):   # just the unbranded MLS walkthrough, added to the latest version
            ver -= 1
            pack = []
        elif extra:   # one extra walkthrough with a custom opening headline; the closing card keeps the address
            ver -= 1
            pack = [dict(item, kind=extra["kind"], job=dict(item["job"], headline=extra["headline"], outro_headline=l["address"]))
                    for item in pack if item["kind"] == "tour"]
        for n, item in enumerate(pack, 1):
            kind, fmt = item["kind"], item["fmt"]
            j = item["job"]
            if kind != "tour" and not extra:   # a paid length is for the walkthrough; Reels keep their own lengths
                j = {k: v for k, v in j.items() if k not in ("min_seconds", "max_seconds", "end_banner")}
            if fmt == "9:16":   # true vertical clips where we have them; elsewhere crop the wide clip around the realtor's frame
                j = dict(j, shots=[dict(sh, path=vpath[sh["path"]], focus=None, crop=None) if sh["path"] in vpath else sh for sh in j["shots"]])
            else:               # the wide videos always show the whole frame
                j = dict(j, shots=[dict(sh, focus=None, crop=None) for sh in j["shots"]])
            job_path = os.path.join(tmp, f"job-{kind}.json")
            json.dump(j, open(job_path, "w"))
            name = f"{kind}-{fmt.replace(':', 'x')}"
            out = os.path.join(tmp, f"{name}.mp4")
            if not extra: still_rendering(l["id"])
            log(f"  rendering {n}/{len(pack)}: {name}")
            engine.render(job_path, out, fmt=fmt)
            if l.get("agent_bug") and (bug_img or (j.get("agent") or {}).get("logo")):
                try:
                    out = brand.agent_bug(out, out[:-4] + "-agent.mp4", bug_img or os.path.join(tmp, j["agent"]["logo"]),
                                          hide_last=5.0 if j.get("outro", "branded") != "none" else 0)
                    log("    + agent's logo in the corner")
                except Exception as e:
                    log(f"    agent logo skipped: {e}")
            elif brand.wanted(l):
                try:
                    out = brand.apply(out, out[:-4] + "-tourvo.mp4", hide_last=5.0 if j.get("outro", "branded") != "none" else 0)
                    log("    + Tourvo branding")
                except Exception as e:   # never lose the video over the branding
                    log(f"    Tourvo branding skipped: {e}")
            if end_img:
                try:
                    out = brand.end_card(out, out[:-4] + "-card.mp4", end_img)
                    log("    + realtor's own end card")
                except Exception as e:
                    log(f"    end card skipped: {e}")
            path = f"{l['user_id']}/{l['id']}/v{ver}/{name}.mp4"
            storage_put("videos", path, out)
            made.append({"listing_id": l["id"], "format": fmt, "kind": kind, "video_path": path, "version": ver})
        if ("mls" in (l.get("post_to") or []) and not extra) or (extra and extra.get("mls_only")):
            # MLS rules (e.g. NTREIS): no agent or office name, photo, logo or phone, and no branding at all.
            # Same clips, so no new AI cost: just the walkthrough without the outro card or any logos.
            j = dict(job, outro="none", agent={"name": "", "title": "", "brokerage": "", "phone": ""},
                     shots=[dict(sh, focus=None, crop=None) for sh in job["shots"]])
            job_path = os.path.join(tmp, "job-mls.json")
            json.dump(j, open(job_path, "w"))
            out = os.path.join(tmp, "mls-16x9.mp4")
            log("  rendering MLS version (unbranded)")
            engine.render(job_path, out, fmt="16:9")
            path = f"{l['user_id']}/{l['id']}/v{ver}/mls-16x9.mp4"
            storage_put("videos", path, out)
            made.append({"listing_id": l["id"], "format": "16:9", "kind": "mls", "video_path": path, "version": ver})
        if not extra: still_rendering(l["id"])
        db_insert("renders", made)
        return len(made)


# Start & end frame clips: extra camera direction for one shot, added to the prompt (wide clips).
FRAME_NOTES = {
    # 1158 Creek Valley Ct opening clip: the garage door kept opening.
    "b69b1acf-eeec-4e9c-b5c2-68487a2b92b3": ("The garage door stays fully closed the entire time and never opens, rises or moves. "
                                             "All doors and windows of the house stay exactly as in the photos."),
}

# Frames clips whose whole prompt is replaced (wide only).
FRAME_PROMPTS = {
    # 1360 Stratford Rd intro: close on the front door, pull back to reveal the whole house.
    "c0bd87b8-635a-437f-82e6-45a4dd2beb6d": (
        "A smooth exterior real estate shot. The camera starts close on the front door and entry porch exactly as in "
        "the first view, then slowly dollies straight backward and slightly up, away from the house, revealing the "
        "full front of the home, until it settles on the whole house exactly as in the second view. Steady pull-back "
        "only, no turning, no flying into the house, no doors opening. The house keeps its exact shape, roofline, "
        "windows, colors and landscaping the whole time. Photorealistic, stable, one continuous take, no cuts, no morphing."),
    # 1360 Stratford Rd outro: start on the pool, pull back and rise into a high drone shot.
    "9f73a287-e0ce-4d48-91f6-a79c3a60e311": (
        "A smooth aerial real estate shot. The camera starts on the backyard pool and paver deck exactly as in the "
        "first view, then pulls back and rises steadily up into the sky like a drone, revealing the whole property "
        "from above, until it settles on the high aerial view exactly as in the second view. Continuous backward and "
        "upward motion only, no spinning, no diving down. The pool, deck, house and yard keep their exact shape and "
        "layout the whole time, no new structures. Photorealistic, stable, one continuous take, no cuts, no morphing."),
    # 500 & 504 Meadowbrook Farms Rd: two houses on one property; clip 1 opens on house 1 and pans right to house 2.
    "e39e38dd-f7b3-49b3-8a7c-68e8fd27d157": (
        "A smooth exterior real estate shot of a property with two separate houses. The camera starts on the first "
        "house exactly as in the first view, then trucks steadily to the right, sideways, at the same height and "
        "distance, panning across the lawn and grounds until it settles on the second house exactly as in the second "
        "view. No forward movement, no flying toward or into either house, no zoom. Both houses keep their exact "
        "shape, roofline, windows and color the whole time. Photorealistic, stable, one continuous take, no cuts, "
        "no morphing."),
}

# Photo to photo to photo: per-shot wording for leg 1 (start -> middle) and leg 2 (middle -> end); None keeps the stock move.
FLIGHT_NOTES = {
    # 34 Calypso Cay (Nate's Destin Airbnb), opening flight: leg 2 flew into the yellow house in the middle of the aerial.
    # The rental is the one under the red map pin on the LEFT, with the orange-red tile roof.
    "0cf432c5-e2b2-4a0f-a898-8f3f5b1c01e7": (None,
        "Aerial real estate shot. The camera starts on this aerial view and glides down and to the LEFT, straight toward "
        "the house marked by the red map pin on the left side of the frame (the house with the orange-red tile roof "
        "directly under the pin). It flies only to that pinned house, never toward the yellow houses in the center or "
        "right, passes through that house's upper balcony and comes out to the final view."),
}

SHOT_STAGE_NOTES = {}   # one-off placement notes for a clip's "staging" effect, keyed by shot id

# A clip's "staging" effect ends on a staged photo already made (and checked) on the Staging page, instead of a fresh
# roll every redo: shot id -> staging id. Wide clips only; the tall clip still stages on its own.
SHOT_STAGED_END = {
    "865dd7d5-047d-4f53-80f9-f27f2d1f1da6": "122c98ae-a174-4409-81dd-1f2fe2fd0679",   # 621 Baker St clip 3 (sofa on left wall)
}

def staged_end(shot, orient, tmp):
    sid = SHOT_STAGED_END.get(shot["id"])
    if not sid or orient != "h" or (shot.get("effect") or "") != "staging":
        return None
    st = (db_get("stagings", id=f"eq.{sid}") or [{}])[0]
    if not st.get("result_path"):
        return None
    return storage_get("staged-full", st["result_path"], os.path.join(tmp, "staged-end.jpg"))

STAGING_NOTES = {   # one-off placement fixes for a single staged photo, keyed by staging id
    # Bedroom (Dec 16): the first take turned it into a different room, adding a window and walling over both doorways.
    "fa3283e1-f2d8-43b3-aece-415e46ac619f": (
        "KEEP THE ROOM EXACTLY AS PHOTOGRAPHED: same camera angle and framing, same walls, crown molding, ceiling fan, "
        "vent, outlets, light switches and wood floor. The open door on the left leading into the hallway stays fully "
        "visible and open, and the open white double doors on the right side of the back wall stay fully visible and "
        "open. There is NO window in this room: do not add any window, blinds or curtains. Do not add, remove or move "
        "any wall or doorway. Furniture: a bed with its headboard against the right-hand wall (to the right of the "
        "double doors), two nightstands with lamps, a rug under the bed, and a low dresser against the left wall near "
        "the camera, all clear of both doorways."),
    # 621 Baker St living area (clip 3): the sofa kept landing in front of the hallway doorway in the back wall
    "122c98ae-a174-4409-81dd-1f2fe2fd0679": (
        "Placement: put the sofa flat against the LEFT side wall (the long wall along the left edge of the photo, "
        "running toward the camera), facing right into the room, with an end table and lamp beside it. Put the rug and "
        "coffee table in front of the sofa in the open floor, and two accent chairs on the far side of the rug facing "
        "the sofa. The open hallway doorway in the back wall (left of center, under the vent) must stay exactly as it "
        "is: fully visible, open, nothing in front of it or beside it, and the floor from it to the kitchen clear. "
        "Do not move or change any wall, doorway, the kitchen, the refrigerator or the window wall on the right."),
    "181b3b06-f3e4-4c3d-b4e0-327f4409a337": (
        "Placement: put the bed with its headboard flat against the LEFT wall of the room (the wall on the left side of "
        "the photo), the bed extending out from that wall toward the right, with a nightstand on each side of the "
        "headboard along the left wall. Put the dresser directly in front of the foot of the bed, facing the bed, "
        "out in the open floor. Nothing may stand in front of the sliding glass door: keep the whole sliding door and "
        "the floor in front of it completely clear, and keep the windows unobstructed."),
    "92ab371b-b6b4-47b0-85e3-e3166779691d": (
        "Placement: do not put the bed or any furniture in front of the windows or the bay of windows. Place the bed "
        "diagonally, angled across the corner, with its headboard against the empty solid wall section (the wall with no "
        "windows), and the nightstands on either side of the headboard along that same wall. Keep every window "
        "completely unobstructed."),
}


# Other angles of a room that's already staged, keyed by staging id -> the staging whose furniture they must match.
STAGING_MATCH = {
    "7a50b5b6-ca67-4e6f-8c40-33e371d78432": "ddb417f6-c753-44bf-b80c-5332302e0960",   # living room, 2nd angle (from the kitchen island)
}
STAGING_MATCH["ad5931e1-edca-4e4c-9398-826bafe19258"] = "ddb417f6-c753-44bf-b80c-5332302e0960"   # living room 2nd angle, layout per Griffin
STAGING_NOTES["ad5931e1-edca-4e4c-9398-826bafe19258"] = (
    "In the first image the camera stands at the kitchen island looking toward the back of the living room: the white "
    "island countertop and sink stay large in the lower-left foreground, the staircase stays on the left, the windows "
    "with blinds stay on the right wall. LAYOUT: the gray sofa sits on the LEFT side of the living area, near the "
    "staircase wall, facing right toward the windows. The wood coffee table sits on the woven rug in front of the sofa. "
    "The two wood-framed armchairs sit side by side on the OPPOSITE side of the coffee table from the sofa, on the right "
    "near the windows, facing the sofa across the table. The abstract art hangs on the wall above the sofa; the lamp "
    "on a side table at the end of the sofa; plants in the corners. Same pieces as the second image, nothing added.")
STAGING_MATCH["b6349019-5b98-4cfb-a3bc-15f71dbfc4d4"] = "ddb417f6-c753-44bf-b80c-5332302e0960"   # retry of the living room 2nd angle
STAGING_NOTES["b6349019-5b98-4cfb-a3bc-15f71dbfc4d4"] = STAGING_NOTES["7a50b5b6-ca67-4e6f-8c40-33e371d78432"] = (
    "In the first image the camera stands at the kitchen island looking toward the back of the living room: the white "
    "island countertop and sink stay large in the lower-left foreground, the staircase stays on the left, the windows "
    "with blinds stay on the right wall, and the open empty floor in the back is where the living room furniture goes: "
    "the gray sofa against the back wall with the abstract art above it, the two wood-framed armchairs facing it, the "
    "wood coffee table on the woven rug, the lamp on a side table, plants in the corners.")
# Changes to a photo that's already staged: new staging id -> (staging whose result gets edited, prompt).
CHRISTMAS_TREE = 'Edit this photo of a staged living room. Replace the potted fiddle leaf fig tree that stands beside the window with a Christmas tree in that same spot: a full, natural-looking green fir about 7 feet tall, decorated with warm white lights and neutral ornaments in cream, white, gold and natural wood tones, with a simple woven or cream tree skirt and a few wrapped gifts in matching neutral paper at its base. The tree stands on the floor in front of the wall, beside the window, not blocking it. Everything else in the photo stays exactly the same: the same furniture, rug, art, lamps, other plants, walls, windows, floor, lighting, camera angle and framing. Photorealistic real estate photo.'
STAGING_EDIT = {
    "5cc201e9-cf69-47c9-ba1d-a6eb2479b20b": ("ad5931e1-edca-4e4c-9398-826bafe19258", CHRISTMAS_TREE),   # living room from the island
    "9c600d2b-f0ef-4d05-ad17-8f7ba271f016": ("ad5931e1-edca-4e4c-9398-826bafe19258", 'Edit this photo of a staged living room. The ONLY change: the small potted fiddle leaf fig tree standing in the far back corner by the window (behind and beyond the two armchairs, at the far end of the room) becomes a Christmas tree in that exact corner spot: a natural green fir about 7 feet tall, warm white lights, neutral ornaments in cream, white, gold and natural wood, a cream tree skirt and a few wrapped gifts in neutral paper. The tree stays back in the far corner, behind the armchairs. Both armchairs stay exactly where they are, fully visible and unchanged. The sofa, coffee table, rug, lamps, side table, art, kitchen island, stairs, walls, windows, floor, lighting, camera angle and framing all stay exactly the same. Nothing is removed. Photorealistic real estate photo.'),   # retry: keep the armchairs
    "31b18fff-1616-45dd-8d69-bb6697cbf54c": ("ddb417f6-c753-44bf-b80c-5332302e0960", CHRISTMAS_TREE),   # living room toward the kitchen
    "04fed22e-1a4b-4077-8fd9-3e95c02cf78c": ("ddb417f6-c753-44bf-b80c-5332302e0960", 'Edit this photo of a staged living room. The ONLY change: the potted fiddle leaf fig tree standing on the left beside the window, between the wood console table and the white door, becomes a Christmas tree in that exact spot: a natural green fir about 7 feet tall, warm white lights, neutral ornaments in cream, white, gold and natural wood, a cream tree skirt and a few wrapped gifts in neutral paper. The sofa, all three armchairs, coffee table, rug, console table, succulents, lamp, side table, palm, art, kitchen, doors, walls, windows, floor, lighting, camera angle and framing all stay exactly the same. Nothing is removed. Photorealistic real estate photo.'),   # retry
    "6a1d2f3e-0b7c-4c55-9e21-7d3f0e5b8a11": ("ddb417f6-c753-44bf-b80c-5332302e0960", 'Edit this photo of a staged living room. The ONLY change: the potted fiddle leaf fig tree standing on the left beside the window, between the wood console table and the white door, becomes a Christmas tree in that exact spot: a natural green fir about 7 feet tall, warm white lights, neutral ornaments in cream, white, gold and natural wood, a cream tree skirt and a few wrapped gifts in neutral paper. The sofa, all three armchairs, coffee table, rug, console table, succulents, lamp, side table, palm, art, kitchen, doors, walls, windows, floor, lighting, camera angle and framing all stay exactly the same. Nothing is removed. Photorealistic real estate photo.'),   # retry
    "7b2e3f4a-1c8d-4d66-8f32-8e4a1f6c9b22": ("ddb417f6-c753-44bf-b80c-5332302e0960", 'Edit this photo of a staged living room. The ONLY change: the potted fiddle leaf fig tree standing on the left beside the window, between the wood console table and the white door, becomes a Christmas tree in that exact spot: a natural green fir about 7 feet tall, warm white lights, neutral ornaments in cream, white, gold and natural wood, a cream tree skirt and a few wrapped gifts in neutral paper. The sofa, all three armchairs, coffee table, rug, console table, succulents, lamp, side table, palm, art, kitchen, doors, walls, windows, floor, lighting, camera angle and framing all stay exactly the same. Nothing is removed. Photorealistic real estate photo.'),   # retry
}
# Leafy Willow "Open Living Area" re-arranged to match the approved island view (client request).
STAGING_EDIT["018d82e2-f1e3-4c4b-83ac-725887200bd3"] = ("photos:91ebe364-2cdc-46b5-a0f0-1a9d98e560f6/ef244740-0da8-4e50-8be1-9c147999258c/a3abc30b-228e-4674-975d-e6b2f2fa89dd.jpg", "The first image is a staged living room photographed from the back of the room looking toward the kitchen. The second image is the SAME living room photographed from the kitchen island looking toward the back of the room; the client approved the second image's furniture and layout. Edit the FIRST image so its furniture matches the second image exactly, keeping the first image's camera position, viewpoint, framing, walls, windows, doors, kitchen, floor and lighting unchanged. In the first image the window wall is on the LEFT and the staircase wall with the abstract art is on the RIGHT. Layout to match: the gray sofa stays against the right-hand wall under the abstract art with the lamp on the wood side table; the coffee table sits on the woven rug in front of the sofa; EXACTLY TWO armchairs, the same wood-framed cream armchairs as in the second image, sit side by side on the LEFT side of the rug near the windows, facing the sofa across the coffee table. Remove the third armchair in the lower right foreground entirely, and remove the two armchairs that now sit in the middle facing the camera. No Christmas tree anywhere in this image. Keep the wood console with succulents and the plants. Photorealistic real estate photo.")
STAGING_MATCH["018d82e2-f1e3-4c4b-83ac-725887200bd3"] = "9c600d2b-f0ef-4d05-ad17-8f7ba271f016"
# Leafy Willow #3 retake: armchairs against the window wall across from the sofa, like #5 (Griffin).
STAGING_EDIT["c498ac30-c5d7-4464-be25-734e3f8696f8"] = ("018d82e2-f1e3-4c4b-83ac-725887200bd3", 'Edit the FIRST image, a staged living room seen from the back of the room looking toward the kitchen. The window wall with the white blinds is on the LEFT of this image and the wall with the abstract art and the gray sofa is on the RIGHT. The second image shows the approved layout of the SAME room from the opposite direction: the sofa against one long wall and the two wood-framed cream armchairs against the opposite long wall (the window wall), directly across from the sofa, facing it, with the coffee table and woven rug between them. Make the first image match that layout: move the two armchairs out of the middle of the room and place them side by side against the LEFT window wall, below the window, turned to face right toward the sofa across the coffee table, so we see them mostly from the side. The middle of the room between the camera and the kitchen island is open floor with no chairs in it. Remove the wood console table with the succulents in the lower-left foreground so the chairs have room along that wall; keep the potted fiddle leaf fig near the window. The sofa, abstract art, lamp, side table, rug and coffee table stay where they are. Keep the camera position, framing, walls, windows, doors, kitchen, floor and lighting exactly the same. No Christmas tree. Exactly two armchairs, identical to the ones in both images. Photorealistic real estate photo.')
STAGING_MATCH["c498ac30-c5d7-4464-be25-734e3f8696f8"] = "9c600d2b-f0ef-4d05-ad17-8f7ba271f016"
# 3500 Harmon: the drone aerial with the balcony dressed like the client's balcony photo (middle frame of the flight).
STAGING_EDIT["c5fe1ca5-a694-4430-b5f1-8cc2b8562a5e"] = ("file:oneoff/harmon-aerial.jpg", 'Edit the FIRST image, a drone aerial of a row of modern three-story townhomes at golden hour. The ONLY change is the covered second-floor balcony in the middle of the image (the recessed balcony with a black railing under the large window on the middle townhome, behind the wooden utility pole). Restyle that balcony so it looks like the SECOND image, which is a close-up photo of this same balcony: a red, navy and white striped outdoor rug, a wicker sofa and wicker armchairs with white cushions and light blue pillows, a round fire-pit table with a teal planter on it, lush Boston ferns in tall dark planters, a hanging chandelier of trailing pothos plants, bamboo tiki torches, and bright chartreuse sweet potato vines and flowering plants spilling along the black railing, plus a covered grill. Keep it at the correct small scale for an aerial photo seen from above and at an angle, with the furniture and plants visible through and over the railing. Everything else stays exactly the same: the buildings, roofs, windows, trees, street, cars, power lines, the neighboring rooftop with AC units, the warm sunset light, the camera angle and framing. Photorealistic drone photo.')
STAGING_EDIT_REFS = {"c5fe1ca5-a694-4430-b5f1-8cc2b8562a5e": ["oneoff/harmon-balcony.jpg"]}
# 3500 Harmon retake: dress only the balcony (crop, edit, paste back) so the rest of the aerial can't change.
STAGING_EDIT["8c62ad70-785f-4a48-9600-df76faae2758"] = ("file:oneoff/harmon-aerial.jpg", 'This is a close crop of a drone aerial photo of modern townhomes at golden hour. In the center is a covered second-floor balcony with a black railing, under a brown upper floor with a large window; it currently has two closed white patio umbrellas and dark furniture. Restyle ONLY that balcony so it matches the SECOND image, a close-up photo of this same balcony: a red, navy and white striped outdoor rug, a wicker sofa and wicker armchairs with white cushions and light blue pillows, a round fire-pit table with a teal planter on it, lush green Boston ferns in tall dark planters, a hanging chandelier of trailing pothos plants, bamboo tiki torches, and bright chartreuse sweet potato vines and flowering plants spilling over the black railing. Remove the two white umbrellas. Seen from above at this same angle and small scale. Everything outside the balcony stays exactly the same: walls, windows, roof, power lines, utility pole, fences, neighboring townhomes and the warm evening light. Keep the exact framing and size of this image. Photorealistic drone photo.')
STAGING_EDIT_REFS["8c62ad70-785f-4a48-9600-df76faae2758"] = ["oneoff/harmon-balcony.jpg"]
STAGING_EDIT_CROP = {"8c62ad70-785f-4a48-9600-df76faae2758": (690, 330, 1070, 650)}
MATCH_PROMPT = ("Edit the FIRST image. The output must be the first image's exact photo: the same camera position, viewpoint, "
                "framing, crop and aspect ratio, showing the same walls, doors, windows, stairs, counters and floor that are visible "
                "in the first image, and nothing that isn't. Do NOT reproduce the second image's viewpoint or composition. "
                "The second image is the same room, already virtually staged, photographed from a different spot: use it only as "
                "the catalog of furniture. Place those same pieces (same sofa, chairs, coffee table, rug, art, lamps, side tables, "
                "plants, decor; identical colors, materials and styles) into the first image's empty floor, arranged where they "
                "would really sit in that room as seen from the first image's camera. Pieces that would be out of frame from "
                "this viewpoint simply don't appear. Do not add, remove or swap any piece. Keep the original lighting. "
                "Photorealistic real estate photo.")


def step_stagings():
    """Staged photos: AI-stage each queued photo, save a clean full-size copy (sold) and a watermarked preview."""
    stale = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 600))
    for st in db_get("stagings", status="eq.processing", updated_at=f"lt.{stale}"):   # the worker restarted mid-job
        db_patch("stagings", {"id": st["id"]}, {"status": "queued"})
    for st in db_get("stagings", status="eq.queued", order="created_at", limit="4"):
        n = (st.get("attempts") or 0) + 1
        db_patch("stagings", {"id": st["id"]}, {"status": "processing", "attempts": n, "error": None})
        log(f"staging {st['id'][:8]}: {st['style']} {st['room']} (take {n})")
        try:
            with tempfile.TemporaryDirectory() as tmp:
                if st["id"] in STAGING_EDIT:   # a change to a photo that's already staged (add a tree, swap a piece)
                    parent, prompt = STAGING_EDIT[st["id"]]
                    if parent.startswith("photos:"):   # a listing photo rather than a staging result
                        src = storage_get("photos", parent[7:], os.path.join(tmp, "src"))
                    elif parent.startswith("file:"):   # a photo shipped with the worker (render/oneoff)
                        src = os.path.join(os.path.dirname(os.path.abspath(__file__)), parent[5:])
                    else:
                        pr = db_get("stagings", id=f"eq.{parent}")[0]
                        src = storage_get("staged-full", pr["result_path"], os.path.join(tmp, "src"))
                else:
                    src = storage_get("photos", st["source_path"], os.path.join(tmp, "src"))
                    prompt = staging.prompt(st["style"], st["room"]) + (" " + STAGING_NOTES[st["id"]] if st["id"] in STAGING_NOTES else "")
                box = STAGING_EDIT_CROP.get(st["id"])
                if box:   # edit only a small region: crop it out (2x up), edit it, paste it back feathered
                    from PIL import Image
                    orig = Image.open(src).convert("RGB")
                    piece = orig.crop(box)
                    piece.resize((piece.width * 2, piece.height * 2), Image.LANCZOS).save(os.path.join(tmp, "piece.jpg"), quality=95)
                    src = os.path.join(tmp, "piece.jpg")
                images = [effects.data_uri(src)]
                for extra in STAGING_EDIT_REFS.get(st["id"], []):   # extra reference photos for an edit
                    images.append(effects.data_uri(os.path.join(os.path.dirname(os.path.abspath(__file__)), extra)))
                ref = STAGING_MATCH.get(st["id"])
                if ref:   # another angle of a room already staged: same furniture, same decor
                    r = (db_get("stagings", id=f"eq.{ref}") or [{}])[0]
                    if r.get("result_path"):
                        refp = storage_get("staged-full", r["result_path"], os.path.join(tmp, "ref.jpg"))
                        images.append(effects.data_uri(refp))
                        if st["id"] not in STAGING_EDIT:
                            prompt = (MATCH_PROMPT + " " + (STAGING_NOTES.get(st["id"]) or "")).strip()
                res = effects.run(staging.PHOTO_MODEL, {"prompt": prompt,
                                                        "image_urls": images, "num_images": 1,
                                                        "resolution": "2K", "output_format": "jpeg"}, timeout=300)
                full = effects.fetch(res["images"][0]["url"], os.path.join(tmp, "full.jpg"))
                if box:
                    from PIL import Image, ImageFilter
                    edited = Image.open(full).convert("RGB").resize(piece.size, Image.LANCZOS)
                    mask = Image.new("L", piece.size, 0)
                    f = max(6, min(piece.size) // 14)
                    mask.paste(255, (f, f, piece.width - f, piece.height - f))
                    orig.paste(edited, box[:2], mask.filter(ImageFilter.GaussianBlur(f / 2)))
                    orig.save(full, quality=95)
                prev = staging.preview(full, os.path.join(tmp, "prev.jpg"))
                full_path = f"{st['user_id']}/{st['id']}-{n}.jpg"
                storage_put("staged-full", full_path, full, "image/jpeg")
                storage_put("staged", full_path, prev, "image/jpeg")
            db_patch("stagings", {"id": st["id"]}, {"status": "ready", "result_path": full_path, "preview_path": full_path})
        except Exception as e:
            log(f"  staging {st['id'][:8]} failed: {e}")
            msg = f"edit failed: {e}"[:300] if st["id"] in STAGING_EDIT else "Staging didn't work this time. Try again."
            db_patch("stagings", {"id": st["id"]}, {"status": "failed", "error": msg})


EDIT_MODEL = "fal-ai/nano-banana-pro/edit"

def step_ai_edits():
    """Admin AI photo edits: run the prompt on the uploaded image, save the result next to it."""
    stale = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 600))
    try:
        stuck = db_get("ai_edits", status="eq.processing", updated_at=f"lt.{stale}")
    except requests.HTTPError:
        return   # the ai_edits table isn't set up yet (migration 0016)
    for ed in stuck:
        db_patch("ai_edits", {"id": ed["id"]}, {"status": "queued"})
    todo = db_get("ai_edits", status="eq.queued", order="created_at", limit="8")
    if not todo:
        return
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as pool:   # a listing's photos decorate side by side
        list(pool.map(_ai_edit, todo))


# ai_edits id -> storage path of a reference photo passed as the second image (e.g. match holiday decor across two shots).
EDIT_REFS = {
    # Drone shot decorated to match the decorated front photo (listing 3b82779e, clip 1 photo-to-photo).
    "a1c0e5d0-0000-4000-8000-000000001223":
        "91ebe364-2cdc-46b5-a0f0-1a9d98e560f6/edits/a1c0e5d0-0000-4000-8000-000000001222-1.png",
}


def _ai_edit(ed):
    if True:
        n = (ed.get("attempts") or 0) + 1
        db_patch("ai_edits", {"id": ed["id"]}, {"status": "processing", "attempts": n, "error": None,
                                               "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
        log(f"ai edit {ed['id'][:8]} (take {n})")
        try:
            with tempfile.TemporaryDirectory() as tmp:
                src = storage_get("photos", ed["source_path"], os.path.join(tmp, "src"))
                urls = [effects.data_uri(src)]
                if ed["id"] in EDIT_REFS:   # match another decorated photo of the same home (2nd image = reference)
                    urls.append(effects.data_uri(storage_get("photos", EDIT_REFS[ed["id"]], os.path.join(tmp, "ref"))))
                res = effects.run(EDIT_MODEL, {"prompt": ed["prompt"], "image_urls": urls, "num_images": 1,
                                               "resolution": "2K", "output_format": "png"}, timeout=300)
                out = effects.fetch(res["images"][0]["url"], os.path.join(tmp, "out.png"))
                path = f"{ed['user_id']}/edits/{ed['id']}-{n}.png"
                storage_put("photos", path, out, "image/png")
            db_patch("ai_edits", {"id": ed["id"]}, {"status": "ready", "result_path": path})
            if ed.get("shot_id"):   # "Decorate for the holidays": the decorated photo replaces the listing photo
                sh = (db_get("shots", id=f"eq.{ed['shot_id']}") or [None])[0]
                if sh:
                    db_patch("shots", {"id": sh["id"]}, {"photo_path": path,
                                                         "original_photo_path": sh.get("original_photo_path") or sh["photo_path"]})
        except Exception as e:
            log(f"  ai edit {ed['id'][:8]} failed: {e}")
            db_patch("ai_edits", {"id": ed["id"]}, {"status": "failed", "error": str(e)[:300]})


AGENT_TICK_URL = os.environ.get("AGENT_TICK_URL", "https://www.gettourvo.com/api/agent/tick")
_last_tick = 0.0


def step_agent():
    """Every minute, while the reply agent has packs waiting or being made, let the site move them along."""
    global _last_tick
    if time.time() - _last_tick < 60:
        return
    _last_tick = time.time()
    try:
        busy = db_get("agent_leads", state="in.(queued,making)", select="id", limit="1")
    except Exception:
        return   # agent tables not set up
    if not busy:
        return
    import hashlib, hmac
    sig = hmac.new(KEY.encode(), b"tourvo-agent-tick", hashlib.sha256).hexdigest()
    r = requests.post(AGENT_TICK_URL, headers={"x-agent-key": sig}, timeout=280)
    if r.status_code != 200:
        log(f"agent tick: {r.status_code} {r.text[:200]}")


def one_time_fixes():
    """2026-12-07: Griffin's change requests on three reply-agent packs (add music, remake three clips).
    Each applies once: only to a finished pack that still has no music. Safe to delete after it has run."""
    fixes = [
        ("5190 Latrobe Dr", "luxe", {3: ("custom:z=3", None)}),                       # kitchen clip opened a door to a made-up room
        ("4022 Kelcey Ct", "golden", {}),
        ("4263 Chittingham Dr", "coastline", {12: ("pan_right", "static: no motion"),  # lanai and pool clips barely moved
                                              13: ("orbit_left", "static: no motion")}),
    ]
    for address, track, redo in fixes:
        for l in db_get("listings", address=f"eq.{address}", auto_render="eq.true", status="eq.done", music="eq.none"):
            for pos, (move, err) in redo.items():
                db_patch("shots", {"listing_id": l["id"], "position": pos}, {"clip_status": "redo", "move": move, "error": err})
            db_patch("listings", {"id": l["id"]}, {"music": track, "status": "generating" if redo else "rendering", "error": None})
            db_patch("agent_leads", {"listing_id": l["id"]}, {"state": "making", "draft": None})
            log(f"fix: {address} -> music {track}, remaking clips {sorted(redo) or 'none'}")


def one_time_branding():
    """2026-12-08: Thomas Elmore sent his end card design and wants just his "E" mark in the corner.
    Saves both to his branding, then rebuilds 2602 Falcon Knoll Ln (as a new version). Runs once. Safe to delete after."""
    lid = "5fd87202-a3ab-4d29-974c-e856ef95d667"
    rows = db_get("listings", id=f"eq.{lid}", select="id,user_id,status,end_card_path")
    if not rows or rows[0].get("end_card_path") or rows[0]["status"] != "done":
        return
    uid = rows[0]["user_id"]
    base = "https://static-assets.internal.usercontent.site/conversations-assets/location/BGZtPKmrR2vBqSI3IIUn/contact/MJHkX9T0xpmAhSlz09vW/"
    from PIL import Image
    import numpy as np
    with tempfile.TemporaryDirectory() as tmp:
        card, plain = os.path.join(tmp, "card.jpg"), os.path.join(tmp, "plain.jpg")
        for name, dest in (("ME41c46a78fadce026ba5cbbd80a19e9b5.jpeg", card), ("ME362ba0da995d9990b0c184c5ca948ba0.jpeg", plain)):
            r = requests.get(base + name, timeout=60); r.raise_for_status()
            open(dest, "wb").write(r.content)
        e = Image.open(plain).convert("RGB").crop((430, 228, 630, 432))   # the "E" mark, keyed off its black background
        a = np.asarray(e).astype(float)
        alpha = np.clip((a.max(axis=2) - 25) * 2.2, 0, 255).astype("uint8")
        icon = Image.fromarray(np.dstack([np.asarray(e), alpha]), "RGBA")
        icon = icon.crop(icon.getbbox())
        mark = os.path.join(tmp, "mark.png"); icon.save(mark)
        storage_put("branding", f"{uid}/end-card.jpg", card, "image/jpeg")
        storage_put("branding", f"{uid}/corner-mark.png", mark, "image/png")
    db_patch("listings", {"id": lid}, {"end_card_path": f"{uid}/end-card.jpg", "bug_path": f"{uid}/corner-mark.png",
                                       "agent_bug": True, "status": "rendering", "error": None})
    log("branding: Thomas Elmore end card + E mark saved, 2602 Falcon Knoll Ln rebuilding")


def one_time_tara_fixes():
    """2026-12-09: Tara Tanner's sample (21515 San Luis Pass Rd). Remake clip 1 (garage door opened), clip 14 (a pool
    that isn't there) and clip 16 (pier faded into a living room), wide and tall, with the CLIP_NOTES above.
    Runs once (marker row in ai_edits). Safe to delete after."""
    if db_get("ai_edits", source_path="eq.tara-fix-1209", select="id"):
        return
    ls = db_get("listings", address="like.21515 San Luis Pass*", order="created_at.desc", select="id,user_id,status")
    if not ls:
        log("tara fix: listing not found yet")
        return
    l = ls[0]
    shots = db_get("shots", listing_id=f"eq.{l['id']}", order="position")
    if len(shots) < 16:
        log(f"tara fix: only {len(shots)} clips")
        return
    for n in (1, 14, 16):
        s = shots[n - 1]
        patch = {"clip_status": "redo", "approved": False, "error": None}
        if (s.get("vclip_status") or "none") != "none":
            patch["vclip_status"] = "redo"
        if n in (14, 16):
            patch.update({"effect": "none", "end_photo_path": None})
        log(f"tara fix: clip {n} ({s.get('label')}, effect {s.get('effect')}, move {s.get('move')}) -> remake")
        db_patch("shots", {"id": s["id"]}, patch)
    if l["status"] not in ("review", "generating"):
        db_patch("listings", {"id": l["id"]}, {"status": "generating", "error": None})
    db_insert("ai_edits", [{"user_id": l["user_id"], "source_path": "tara-fix-1209", "prompt": "tara clip fixes",
                            "status": "done"}])


def one_time_tara_fixes2():
    """2026-12-09: Tara Tanner (21515 San Luis Pass Rd): no Tourvo logo or Tourvo end card, and cut clip 11 (a bedroom
    that turns into a made-up pool) to its first 3 seconds. Rebuilds if the videos were already made. Runs once."""
    if db_get("ai_edits", source_path="eq.tara-fix2-1209", select="id"):
        return
    ls = db_get("listings", address="like.21515 San Luis Pass*", order="created_at.desc", select="id,user_id,status")
    if not ls:
        return
    l = ls[0]
    shots = db_get("shots", listing_id=f"eq.{l['id']}", order="position")
    if len(shots) >= 11:
        db_patch("shots", {"id": shots[10]["id"]}, {"keep": 3})
        log(f"tara fix2: clip 11 ({shots[10].get('label')}) trimmed to 3s")
    patch = {"tourvo_branding": False}
    if l["status"] in ("done", "failed"):
        patch.update({"status": "rendering", "error": None})
    db_patch("listings", {"id": l["id"]}, patch)
    log(f"tara fix2: Tourvo branding off (status {l['status']} -> {patch.get('status', l['status'])})")
    db_insert("ai_edits", [{"user_id": l["user_id"], "source_path": "tara-fix2-1209", "prompt": "tara fixes 2",
                            "status": "done"}])


def one_time_host_test():
    """2026-12-08 test (Tonia Hathaway OK'd it): put the realtor in the 1605 New Jersey Ave kitchen photo, speak a
    line in her cloned voice, and animate her talking. Writes the result links into an ai_edits row. Runs once."""
    if db_get("ai_edits", source_path="eq.host-test", select="id"):
        return
    admin = "91ebe364-2cdc-46b5-a0f0-1a9d98e560f6"
    lid = "d350541f-9e03-431e-b413-353e9eade86e"
    row = requests.post(f"{SB}/rest/v1/ai_edits", headers={**S.headers, "Prefer": "return=representation"}, timeout=30,
                        json={"user_id": admin, "source_path": "host-test", "prompt": "host test", "status": "processing"})
    row.raise_for_status(); rid = row.json()[0]["id"]
    try:
        kitchen = db_get("shots", listing_id=f"eq.{lid}", position="eq.2")[0]
        with tempfile.TemporaryDirectory() as tmp:
            room = storage_get("photos", kitchen["photo_path"], os.path.join(tmp, "room.jpg"))
            face = storage_get("branding", f"{admin}/Tonia-headshot.jpg", os.path.join(tmp, "face.jpg"))
            voice = storage_get("branding", f"{admin}/tonia-voice-ref.mp3", os.path.join(tmp, "voice.mp3"))
            import base64
            voice_uri = "data:audio/mpeg;base64," + base64.b64encode(open(voice, "rb").read()).decode()
            log("host test: placing her in the kitchen")
            img = effects.run(EDIT_MODEL, {
                "prompt": ("Place the woman from the second image into the kitchen in the first image. She stands behind the "
                           "kitchen island, facing the camera, visible from the waist up, hands resting lightly on the counter, "
                           "warm natural smile, like a realtor hosting a home tour. Keep the kitchen exactly as it is: same "
                           "cabinets, counters, appliances, layout, camera angle and lighting. Keep her face, hair and clothing "
                           "identical to the second image. Match her lighting and color to the room. Photorealistic."),
                "image_urls": [effects.data_uri(room), effects.data_uri(face)], "num_images": 1,
                "aspect_ratio": "16:9", "resolution": "2K", "output_format": "jpeg"}, timeout=300)
            img_url = img["images"][0]["url"]
            log("host test: her voice")
            tts = effects.run("fal-ai/chatterbox/text-to-speech", {
                "text": ("Hi, I'm Tonia Hathaway with Century 21 Commander Realty. Welcome to 1605 New Jersey Avenue. "
                         "This kitchen has been fully updated, and it's the perfect spot for hosting family and friends."),
                "audio_url": voice_uri, "exaggeration": 0.35}, timeout=300)
            audio_url = tts["audio"]["url"]
            log("host test: making her talk")
            vid = effects.run("fal-ai/kling-video/ai-avatar/v2/standard", {
                "image_url": img_url, "audio_url": audio_url,
                "prompt": "A friendly realtor speaking warmly to the camera, natural small head movements, subtle hand gestures."},
                timeout=1500)
            video_url = vid["video"]["url"]
        db_patch("ai_edits", {"id": rid}, {"status": "ready",
                                           "prompt": f"HOST TEST | video {video_url} | image {img_url} | audio {audio_url}"})
        log("host test: done")
    except Exception as e:
        traceback.print_exc()
        db_patch("ai_edits", {"id": rid}, {"status": "failed", "error": str(e)[:400]})


def one_time_full_living():
    """2026-12-08: on the Holiday-look video just made, the living room clip got cut short by the auto trim.
    Mark it to play in full and rebuild (new version). Only acts if exactly one Holiday listing was rendered
    in the last 4 hours. Runs once per worker start; skips if already done. Safe to delete after."""
    since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 4 * 3600))
    recent = {r["listing_id"] for r in db_get("renders", created_at=f"gt.{since}", select="listing_id")}
    hol = [l for l in db_get("listings", template="eq.11", status="eq.done", select="id,address,user_id")
           if l["id"] in recent]
    if len(hol) != 1:
        log(f"full living: {len(hol)} recent Holiday listings, not guessing")
        return
    l = hol[0]
    living = [s for s in db_get("shots", listing_id=f"eq.{l['id']}", select="id,position,label,keep")
              if "living" in (s.get("label") or "").lower()]
    if not living or all((s.get("keep") or 0) >= 9.9 for s in living):
        return
    for s in living:
        db_patch("shots", {"id": s["id"]}, {"keep": 10})
    db_patch("listings", {"id": l["id"]}, {"status": "rendering", "error": None})
    log(f"full living: {l['address']}: {', '.join(s['label'] for s in living)} now plays in full, rebuilding")


_branding_done = False


def step_branding():
    """Retries one_time_branding every cycle until it has run (it waits on the 0029 migration)."""
    global _branding_done
    if _branding_done:
        return
    try:
        one_time_branding()
        _branding_done = True
    except Exception as e:
        log(f"one_time_branding waiting: {str(e)[:120]}")


def one_time_extras():
    """2026-12-08: Carolina Tirado asked for a headline on her 7614 Eclipse Mark walkthrough. A separate
    walkthrough with it, added beside the original. Runs once (skips if it already exists). Safe to delete after."""
    lid = "a0985d25-3184-4bac-8da8-02f69d5644f3"
    if db_get("renders", listing_id=f"eq.{lid}", kind="eq.tour_headline", select="id"):
        return
    for l in db_get("listings", id=f"eq.{lid}", status="eq.done"):
        log("extra: 7614 Eclipse Mark walkthrough with the zero-down headline")
        n = render_listing(l, extra={"kind": "tour_headline", "headline": "What if you could buy this home with ZERO down payment?"})
        log(f"extra: done, {n} video(s) added")


# Shots whose photo gets replaced by a staged photo (shot id -> staging id). Runs once per swap: the staged image is
# copied into the listing's photos, both clips are remade, and the listing goes back to clip review.
PHOTO_SWAPS = {
    "35d73429-c198-4622-9b7d-1563ac766196": "9c600d2b-f0ef-4d05-ad17-8f7ba271f016",   # Leafy Willow #5, Christmas tree
    "21555ce5-abd4-44f3-a624-d2f004a94cbd": "c498ac30-c5d7-4464-be25-734e3f8696f8",   # Leafy Willow #3, chairs across from the sofa like #5
}


def one_time_photo_swaps():
    for shot_id, staging_id in PHOTO_SWAPS.items():
        sh = db_get("shots", id=f"eq.{shot_id}")
        st = db_get("stagings", id=f"eq.{staging_id}")
        if not sh or not st or not st[0].get("result_path"):
            continue
        sh = sh[0]
        l = db_get("listings", id=f"eq.{sh['listing_id']}")[0]
        target = f"{l['user_id']}/{l['id']}/staged-{staging_id[:8]}.jpg"
        if sh["photo_path"] == target:
            continue
        with tempfile.TemporaryDirectory() as tmp:
            img = storage_get("staged-full", st[0]["result_path"], os.path.join(tmp, "s.jpg"))
            storage_put("photos", target, img, "image/jpeg")
        db_patch("shots", {"id": shot_id}, {"photo_path": target, "clip_status": "redo", "vclip_status": "none",
                                             "approved": False, "error": None})
        db_patch("listings", {"id": l["id"]}, {"status": "generating", "error": None})
        log(f"photo swap: shot {shot_id[:8]} -> staged {staging_id[:8]}, clips redone")


# Client links for a finished listing, emailed to the owner (Griffin) when he can't open the admin page.
# Adds the unbranded MLS version first if the listing doesn't have one yet. One run per listing id.
LINKS_FOR = ["a60415f4-ebe9-484f-9cff-d99e379d0acc"]   # Teresa Hilt, Hickory Lawn


def one_time_client_links():
    import hmac, hashlib, base64
    for lid in LINKS_FOR:
        l = (db_get("listings", id=f"eq.{lid}") or [None])[0]
        if not l or l.get("status") != "done" or (l.get("reel_shots") or {}).get("links_sent"):
            continue
        if not db_get("renders", listing_id=f"eq.{lid}", kind="eq.mls", select="id"):
            log(f"client links: adding the MLS version for {lid[:8]}")
            render_listing(l, extra={"mls_only": True})
            post = list(l.get("post_to") or [])
            if "mls" not in post:
                db_patch("listings", {"id": lid}, {"post_to": post + ["mls"]})
        tok = l["share_token"]
        k = base64.urlsafe_b64encode(hmac.new(KEY.encode(), f"download:{tok}".encode(), hashlib.sha256).digest()).decode().rstrip("=")[:16]
        mls = f"https://mls.gettourvo.com/{l['mls_token']}"
        dl = f"https://www.gettourvo.com/download/{tok}?k={k}"
        addr = l.get("address") or "your listing"
        ok = notify.send(user_email(l["user_id"]), f"Client links: {addr}", f"Client links for {addr}",
                         f"MLS link (unbranded, for the MLS):<br>{mls}<br><br>"
                         f"Download link (landscape and vertical):<br>{dl}", "Open the download page", dl)
        rs = dict(l.get("reel_shots") or {}); rs["links_sent"] = True
        db_patch("listings", {"id": lid}, {"reel_shots": rs})
        log(f"client links for {lid[:8]} emailed: {ok}")


# 3500 Harmon Ave #7: AI flight from the UT campus to the house, made by the normal clip pipeline ("frames" + the
# CLIP_NOTES flight prompt). Added as clip #1 of Griffin's Harmon listing (a test listing if he has none). Runs once.
GRIFFIN_UID = "91ebe364-2cdc-46b5-a0f0-1a9d98e560f6"


def one_time_harmon_flight():
    return   # retired 2026-12-14: replaced by the three-photo flight (flight3); its old check re-added the campus clip
    import uuid
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "oneoff")
    if not os.path.exists(os.path.join(here, "harmon-campus.jpg")):
        return
    ls = db_get("listings", user_id=f"eq.{GRIFFIN_UID}", address="ilike.3500 Harmon*", order="created_at.desc")
    if ls:
        l = ls[0]
    else:
        lid = str(uuid.uuid4())
        db_insert("listings", [{"id": lid, "user_id": GRIFFIN_UID, "address": "3500 Harmon Ave #7",
                                "city_line": "Austin, TX 78705", "auto_render": False}])
        l = db_get("listings", id=f"eq.{lid}")[0]
    shots = db_get("shots", listing_id=f"eq.{l['id']}", order="position.desc")
    if any("harmon-campus" in (x.get("photo_path") or "") for x in shots):
        return
    base = f"{GRIFFIN_UID}/{l['id']}"
    storage_put("photos", f"{base}/harmon-campus.jpg", os.path.join(here, "harmon-campus.jpg"), "image/jpeg")
    storage_put("photos", f"{base}/harmon-house.jpg", os.path.join(here, "harmon-house.jpg"), "image/jpeg")
    for x in shots:   # make room at the front
        db_patch("shots", {"id": x["id"]}, {"position": x["position"] + 1})
    db_insert("shots", [{"id": str(uuid.uuid4()), "listing_id": l["id"], "position": 0,
                         "photo_path": f"{base}/harmon-campus.jpg", "end_photo_path": f"{base}/harmon-house.jpg",
                         "effect": "frames", "label": "Minutes From UT", "sub": "", "clip_status": "redo"}])
    _note_cache.pop(l["id"], None)
    log(f"harmon flight: clip #1 queued on listing {l['id'][:8]} ({'existing' if ls else 'new test'} listing)")


# 3500 Harmon: three-photo flight, house aerial (balcony dressed) -> drone skyline (UT Tower on the horizon) ->
# UT stadium at dusk (public domain, LBJ Library / Wikimedia Commons File:DIG13672-194.jpg). Two start/end-frame clips
# made here and joined with a hard cut on the shared skyline frame (no crossfade), then put in place of the
# "Minutes From UT" clip as a ready clip. Runs in the background once.
FLIGHT3_LEGS = [
    ("Aerial drone shot at golden hour. The camera starts above the modern gray and white townhomes with the plant-filled "
     "balcony exactly as in the first frame, then smoothly rises and tilts up while flying forward, revealing the Austin "
     "skyline and the UT Tower on the horizon, ending exactly on the final frame. One continuous, steady glide."),
    ("Aerial drone shot at golden hour turning to dusk. The camera glides smoothly forward and gently descends over the "
     "tree tops toward the University of Texas campus as the football stadium comes into view, ending exactly on the "
     "final frame: the lit stadium, the UT Tower on the right and downtown Austin on the left. One continuous, steady glide."),
]
FLIGHT3_NEG = "cut, jump cut, fade, morphing buildings, warping, melting, people, text, watermark, logo, "


def one_time_harmon_flight3():
    import threading
    threading.Thread(target=_harmon_flight3, daemon=True).start()


def _harmon_flight3():
    from PIL import Image
    try:
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "oneoff")
        lid = "a33df573-4a05-4cd6-9e67-2c79673dac6c"
        shots = db_get("shots", listing_id=f"eq.{lid}", order="position")
        if not shots or any("flight3" in (x.get("clip_path") or "") for x in shots):
            return
        target = next((x for x in shots if x.get("label") == "Minutes From UT"), shots[0])
        base = f"{GRIFFIN_UID}/{lid}"
        with tempfile.TemporaryDirectory() as tmp:
            raw = os.path.join(here, "harmon-stadium.jpg")   # Griffin's download of the Commons file
            if not os.path.exists(raw):
                return
            im = Image.open(raw).convert("RGB"); w, h = im.size; nh = round(w * 9 / 16)
            im = im.crop((0, h - nh, w, h)).resize((1920, 1080), Image.LANCZOS)   # trim the empty sky, keep the skyline
            stadium = os.path.join(tmp, "stadium.jpg"); im.save(stadium, quality=93)
            frames = [os.path.join(here, "harmon-aerial-dressed.jpg"), os.path.join(here, "harmon-skyline.jpg"), stadium]
            for f, name in zip(frames, ("aerial-dressed", "skyline", "stadium")):
                storage_put("photos", f"{base}/flight3-{name}.jpg", f, "image/jpeg")
            legs = []
            for i, prompt in enumerate(FLIGHT3_LEGS):
                p = os.path.join(tmp, f"leg{i + 1}.mp4")
                try:   # already made on an earlier run: reuse it instead of paying for it again
                    storage_get("clips", f"{base}/flight3-leg{i + 1}.mp4", p); legs.append(p)
                    log(f"flight3: reusing leg {i + 1}"); continue
                except Exception:
                    pass
                a, b = effects.matched_pair(frames[i], frames[i + 1], tmp)
                body = {"prompt": prompt + " Photorealistic, natural parallax, no cuts, no morphing.",
                        "image_url": effects.data_uri(a), "tail_image_url": effects.data_uri(b),
                        "negative_prompt": FLIGHT3_NEG + am.NEGATIVE, "cfg_scale": 0.7, "duration": str(CLIP_SECONDS)}
                q = fal_call(f"https://queue.fal.run/{MODEL}", body)
                log(f"flight3: leg {i + 1} submitted")
                for _ in range(160):
                    time.sleep(15)
                    if fal_call(q["status_url"]).get("status") == "COMPLETED":
                        break
                url = (fal_call(q["response_url"]).get("video") or {}).get("url")
                if not url:
                    raise RuntimeError(f"leg {i + 1}: no video")
                p = os.path.join(tmp, f"leg{i + 1}.mp4"); _download(url, p); legs.append(p)
                storage_put("clips", f"{base}/flight3-leg{i + 1}.mp4", p, "video/mp4")
            out = os.path.join(tmp, "flight3.mp4")
            # hard cut on the shared skyline frame: leg 2 drops its first frame so the skyline isn't shown twice
            st = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", legs[0], "-i", legs[1], "-filter_complex",
                            "[0:v]scale=1920:1080,fps=30,setsar=1[a];[1:v]scale=1920:1080,fps=30,setsar=1,trim=start_frame=1,"
                            "setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264",
                            "-crf", "17", "-preset", "veryfast", "-pix_fmt", "yuv420p", out], capture_output=True, text=True)
            if st.returncode != 0 or not os.path.exists(out):
                raise RuntimeError(f"stitch failed: {st.stderr[-300:]}")
            dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out],
                                       capture_output=True, text=True).stdout.strip() or 10)
            path = f"{base}/{target['id']}-flight3-{int(time.time())}.mp4"
            storage_put("clips", path, out, "video/mp4")
        db_patch("shots", {"id": target["id"]}, {"clip_path": path, "photo_path": f"{base}/flight3-aerial-dressed.jpg",
                                                 "end_photo_path": None, "effect": "none", "clip_status": "ready",
                                                 "keep": round(dur, 2), "approved": True, "error": None})
        log(f"flight3: done, {dur:.1f}s, shot {target['position'] + 1} of {lid[:8]}")
    except Exception as e:
        traceback.print_exc()
        log(f"flight3 error: {e}")
        try:   # visible in the database (the clip itself stays as it was)
            db_patch("listings", {"id": "a33df573-4a05-4cd6-9e67-2c79673dac6c"}, {"error": f"flight3: {e}"[:400]})
        except Exception:
            pass


# 3500 Harmon: the realtor's own drone footage (three trimmed sections) placed as ready clips, played in full:
# after the UT flight, after the kitchen, and as the closer. Runs once.
HARMON_DRONE = [   # (file, label, insert before the shot currently labeled ..., or None for the end)
    ("harmon-drone-1-townhomes", "Aerial View", "@1"),
    ("harmon-drone-2-golden-orbit", "Tree-Lined Neighborhood", "Primary Bedroom"),
    ("harmon-drone-3-skyline", "Downtown Austin Views", None),
]


def one_time_harmon_drone():
    import uuid
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "oneoff")
    lid = "a33df573-4a05-4cd6-9e67-2c79673dac6c"
    shots = db_get("shots", listing_id=f"eq.{lid}", order="position")
    # the uploaded clips are named <shot id>-drone.mp4, so look for that (the old "harmon-drone" check never matched
    # and every restart added the three drone clips again)
    if not shots or any((x.get("clip_path") or "").endswith("-drone.mp4") for x in shots):
        return
    base = f"{GRIFFIN_UID}/{lid}"
    order = [dict(x) for x in shots]
    for f, label, before in HARMON_DRONE:
        sid = str(uuid.uuid4())
        storage_put("clips", f"{base}/{sid}-drone.mp4", os.path.join(here, f + ".mp4"), "video/mp4")
        storage_put("photos", f"{base}/{f}.jpg", os.path.join(here, f + ".jpg"), "image/jpeg")
        new = {"id": sid, "listing_id": lid, "photo_path": f"{base}/{f}.jpg", "clip_path": f"{base}/{sid}-drone.mp4",
               "label": label, "sub": "", "effect": "none", "clip_status": "ready", "keep": 10, "approved": True}
        if before == "@1":
            idx = 1
        elif before:
            idx = next((i for i, x in enumerate(order) if x.get("label") == before), len(order))
        else:
            idx = len(order)
        order.insert(idx, new)
    for pos, x in reversed(list(enumerate(order))):
        if x.get("clip_path", "").endswith("-drone.mp4") and x["id"] not in {s["id"] for s in shots}:
            db_insert("shots", [{**x, "position": pos}])
        elif x["position"] != pos:
            db_patch("shots", {"id": x["id"]}, {"position": pos})
    log(f"harmon drone: 3 drone clips added, {len(order)} clips now")


def one_time_harmon_balcony_mask():
    """Keep only the balcony from the Harmon aerial edit (8c62ad70): everything else back to the original pixels."""
    return   # done 2026-12-14
    from PIL import Image, ImageFilter
    st = (db_get("stagings", id="eq.8c62ad70-785f-4a48-9600-df76faae2758") or [{}])[0]
    if not st.get("result_path"):
        return
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "oneoff")
    with tempfile.TemporaryDirectory() as tmp:
        res = Image.open(storage_get("staged-full", st["result_path"], os.path.join(tmp, "r.jpg"))).convert("RGB")
        orig = Image.open(os.path.join(here, "harmon-aerial.jpg")).convert("RGB")
        if res.size != orig.size:
            res = res.resize(orig.size, Image.LANCZOS)
        mask = Image.new("L", orig.size, 0)
        mask.paste(255, (772, 462, 952, 604))
        out = orig.copy()
        out.paste(res, (0, 0), mask.filter(ImageFilter.GaussianBlur(7)))
        full = os.path.join(tmp, "full.jpg"); out.save(full, quality=95)
        prev = staging.preview(full, os.path.join(tmp, "prev.jpg"))
        storage_put("staged-full", st["result_path"], full, "image/jpeg")
        storage_put("staged", st["preview_path"] or st["result_path"], prev, "image/jpeg")
    log("harmon balcony: masked to the balcony only")


def main():
    missing = [n for n, v in (("SUPABASE_URL", SB), ("SUPABASE_SERVICE_ROLE_KEY", KEY), ("FAL_KEY", FAL)) if not v]
    if missing:
        sys.exit("Missing environment variables: " + ", ".join(missing))
    log(f"worker up · model {MODEL} · polling every {POLL}s")
    try:
        one_time_fixes()
    except Exception as e:
        log(f"one_time_fixes error: {e}")
    try:
        one_time_extras()
    except Exception as e:
        log(f"one_time_extras error: {e}")
    try:
        one_time_full_living()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_full_living error: {e}")
    try:
        one_time_photo_swaps()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_photo_swaps error: {e}")
    try:
        one_time_client_links()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_client_links error: {e}")
    try:
        one_time_harmon_flight()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_harmon_flight error: {e}")
    try:
        one_time_harmon_drone()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_harmon_drone error: {e}")
    try:
        one_time_harmon_balcony_mask()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_harmon_balcony_mask error: {e}")
    try:
        one_time_harmon_flight3()
    except Exception as e:
        log(f"one_time_harmon_flight3 error: {e}")
    try:
        one_time_host_test()
    except Exception as e:
        traceback.print_exc()
        log(f"one_time_extras error: {e}")
    while True:
        for step in (step_queued, step_redo, step_vredo, step_poll, step_to_review, step_stagings, step_ai_edits, step_render, step_mls_add, step_agent, step_branding):
            try:
                step()
            except Exception as e:
                log(f"{step.__name__} error: {e}")
        time.sleep(POLL)


if __name__ == "__main__":
    main()
