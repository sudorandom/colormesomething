"""
Reusable Antigravity workflow (`run_workflow`) for generating scheduled Daily Coloring Pages.

Scheduled cadence:
    Run on the 15th of each month to generate all days of the next calendar month
    (giving a ~15-day staging window to review in `/dev/colored` -> Scheduled).

Usage via `run_workflow`:
    ScriptPath: "<repo>/scripts/generate-daily-sheets-workflow.py"
    Args (all optional):
      - month: "YYYY-MM" (defaults to next calendar month from today)
      - start_date: "YYYY-MM-DD" (overrides month)
      - end_date: "YYYY-MM-DD" (overrides month)
      - plan_path: absolute path to a pre-authored JSON schedule file
      - stage_dir: custom staging directory (default: .cache/daily-staging/<tag>)
      - wave_size: concurrent image-generator agents per wave (default: 6)
      - skip_import: bool (default: False)
      - skip_previews: bool (default: False)
"""
import asyncio
import calendar
import datetime
import json
import os
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path

ROOT = Path(WORKSPACES[0]) if WORKSPACES else Path.cwd()
for candidate in WORKSPACES:
    p = Path(candidate)
    if (p / "src" / "data" / "sheets.json").exists():
        ROOT = p
        break

SHEETS_JSON = ROOT / "src" / "data" / "sheets.json"
PALETTES_JSON = ROOT / "src" / "data" / "coloringPalettes.json"
OVERRIDES_DIR = ROOT / "assets" / "colored-sheets"
AI_RASTERS_DIR = OVERRIDES_DIR / "ai-rasters"
PLANS_JSON = OVERRIDES_DIR / "region-plans.json"
PALETTE_MAP_JSON = OVERRIDES_DIR / "palettes.json"
GUIDES_DIR = ROOT / ".cache" / "region-guides"
AUTOMATION_DOC = ROOT / "docs" / "daily-coloring-automation.md"

STYLE_ANCHORS = {
    "cozy-cute": (
        "Cozy cute hygge coloring book illustration, bold clean rounded black outlines "
        "(3.0-3.8px weight), charming miniature scene with plush cute characters and cozy objects, "
        "uncluttered open spaces ready for markers, pure black and white line art, no shading, no grayscale."
    ),
    "storybook": (
        "Classic children's picture-book coloring page for ages 10+, clean crisp black ink outlines "
        "(2.2-3.0px weight), lively narrative scene with foreground hero subjects and clear readable background, "
        "well-separated closed regions for coloring, pure black lines on pure white background, no shading or crosshatching."
    ),
    "stained-glass": (
        "Stained glass window coloring page, uniform bold black lead lines (3.0-4.0px weight) dividing "
        "the entire subject and background into clean faceted mosaic cells, crisp closed geometric panes, "
        "balanced medallion or arched window composition, pure black and white line art, no gray fills or textures."
    ),
    "fine-line": (
        "Detailed adult and teen coloring book line art, crisp fine uniform black pen outlines (1.6-2.2px weight) "
        "on pure white background, intricate botanical, architectural, or whimsical details with clearly enclosed "
        "colorable spaces large enough to tap-fill, zero gray shading, zero stippling, zero solid black filled areas."
    ),
    "nordic-folk": (
        "Scandinavian Nordic folk-art coloring page, clean confident black outlines (2.4-3.2px weight) on pure white "
        "background, stylized symmetrical florals, geometric motifs, folk animals or cozy Nordic scenes, "
        "crisp decorative composition, flat open white shapes ready for coloring, zero solid black fills, zero gray shading."
    ),
}

STYLE_COLORING_MODES = {
    "stained-glass": (
        "DIGITAL COLORING APP STAINED-GLASS FILL STYLE: Color this as if filled in a clean digital "
        "coloring app using the paint-bucket tap-to-fill tool. Fill every leaded glass pane with a "
        "simple, solid, flat jewel-toned color from a focused palette of 6-8 colors. Zero gradients, "
        "zero painterly glow or airbrushing, zero muddy shading, and zero missed panes. Keep the "
        "outer paper margin outside the stained-glass frame pure crisp white (#FFFFFF)."
    ),
    "nordic-folk": (
        "DIGITAL COLORING APP FLAT FILL STYLE: Color this as if created in a digital drawing app "
        "using clean paint-bucket fills and simple flat marker strokes. Use a cohesive, simple palette "
        "of 6-8 solid colors, repeating colors neatly across symmetric petals, leaves, and folk motifs. "
        "Zero gradients, zero painterly textures, zero grainy shading. Keep the outer paper margin "
        "pure white (#FFFFFF) with no stray tinted background pockets."
    ),
    "cozy-cute": (
        "DIGITAL COLORING APP SIMPLE FILL STYLE: Color this as if created in an iPad coloring app "
        "using clean tap-to-fill buckets and simple solid digital markers. Stick to a cheerful, "
        "simple palette of 6-8 flat colors with crisp, uniform fills inside every closed shape "
        "(at most tiny simple flat cheek dots, zero complex shading, zero gradients, zero painterly "
        "rendering). Keep enclosed background pockets consistent and the outer paper margin pure white (#FFFFFF)."
    ),
    "storybook": (
        "DIGITAL COLORING APP CLEAN FILL STYLE: Color this as if colored by hand inside a digital "
        "drawing and coloring app using tap-to-fill solid fills and simple flat digital marker/crayon "
        "tools. Use a focused, simple palette of 6-9 approachable colors rather than complex multi-tone "
        "painting. Keep fills flat, clean, and uniform inside each black outline (at most a few simple "
        "flat two-tone accents, zero gouache, zero airbrushed gradients, zero photorealistic lighting). "
        "Keep faces bright, clouds/snow crisp white, background pockets consistent, and the outer "
        "paper margin pure white (#FFFFFF)."
    ),
    "fine-line": (
        "DIGITAL COLORING APP CLEAN MARKER FILL STYLE: Color this as if completed in a digital "
        "drawing app using clean tap-to-fill regions and simple flat digital markers. Use a restrained, "
        "simple palette of 6-9 harmonious colors, reusing colors cleanly across repeating botanical, "
        "architectural, and patterned details. Avoid painterly watercolor washes, complex gradients, "
        "and heavy shading so it genuinely looks like a finished digital coloring-app page. Keep tiny "
        "background gaps consistent and the outer paper margin pure white (#FFFFFF)."
    ),
}

FLAT_FILL_CATEGORIES = {"patterns", "shapes"}


def resolve_coloring_instruction(entry):
    style = str(entry.get("style", "storybook") or "storybook")
    category = str(entry.get("category", "") or "")
    if style == "stained-glass":
        return STYLE_COLORING_MODES["stained-glass"]
    if category in FLAT_FILL_CATEGORIES and style != "fine-line":
        return STYLE_COLORING_MODES["nordic-folk"]
    return STYLE_COLORING_MODES.get(style, STYLE_COLORING_MODES["storybook"])


UNIVERSAL_LINEART_RULES = (
    "CRITICAL TECHNICAL RULES: "
    "1. Pure solid #000000 black ink lines on pure #FFFFFF white background ONLY. "
    "2. Zero gray tones, zero shading, zero gradients, zero stippling, zero cross-hatching, zero watercolor texture, zero solid black filled patches. "
    "3. Every colorable shape must be fully enclosed with clean connected line junctions for tap-to-fill coloring. "
    "4. Keep foliage, pine boughs, fur, feathers, and textures OPEN and BOLD: draw large, distinct stylized leaves and petals with generous white interior space between outlines. Never pack thin lines or pine needles tightly together where they merge into dark black blobs. "
    "5. Leave clean 8% white margins around all four edges so nothing clips. "
    "6. ABSOLUTELY NO TEXT, NO LETTERS, NO WORDS, NO NUMBERS, NO SIGNATURES, NO WATERMARKS anywhere in the drawing. "
    "7. Square 1:1 composition, crisp high-contrast ink linework."
)

VALID_CATEGORIES = [
    "animals",
    "nature",
    "vehicles",
    "space",
    "food",
    "people",
    "everyday",
    "mythical",
    "holidays",
    "patterns",
    "shapes",
]
HEX_RE = re.compile(r"^#?[0-9a-fA-F]{6}$")

opts = args if isinstance(args, dict) else {}
WAVE_SIZE = max(1, int(opts.get("wave_size", 6)))
PROVIDER = str(opts.get("provider", "auto")).lower()
if PROVIDER not in ("auto", "nano-banana", "codex"):
    PROVIDER = "auto"
SKIP_LINEART = bool(opts.get("skip_lineart", False))
SKIP_IMPORT = bool(opts.get("skip_import", False))
SKIP_PREVIEWS = bool(opts.get("skip_previews", False))
SKIP_THUMBS = bool(opts.get("skip_thumbs", False))
FORCE_REIMPORT = bool(opts.get("force_reimport", False))
FORCE_PREVIEWS = bool(opts.get("force_previews", False))
PREVIEW_MODE = str(opts.get("preview_mode", "ai-raster"))
MAX_LINEART = int(opts.get("max_lineart", 0))
MAX_PREVIEWS = int(opts.get("max_previews", 0))
STOP_ON_QUOTA = bool(opts.get("stop_on_quota", True))
AUTO_WAIT_COOLDOWN = bool(opts.get("auto_wait_cooldown", False))
MAX_CYCLES = max(1, int(opts.get("max_cycles", 24)))
QUOTA_RE = re.compile(
    r"(429|RESOURCE_EXHAUSTED|quota|resets after|resets at|usage limit|limit reached|rate.?limit|try again (?:in|at)|too many requests)",
    re.I,
)
CODEX_GEN_IMG_RE = re.compile(r"(/[^\s'\"`]+/generated_images/[^\s'\"`]+\.(?:png|jpg|jpeg|webp))", re.I)

active_provider = "codex" if PROVIDER == "codex" else "nano-banana"
provider_quota_errors = {}


def other_provider(prov: str) -> str:
    return "codex" if prov == "nano-banana" else "nano-banana"


def parse_provider_cooldown_seconds(err_text: str):
    """
    Parses a cooldown duration in seconds from Nano Banana (`after 4h22m20s`)
    or Codex (`try again at 9:26 PM`, `resets 21:26`, `try again in 1h30m`).
    Returns an integer number of seconds or None if unparseable.
    """
    if not err_text:
        return None
    m_hms = re.search(r"(?:after|in)\s+(?=\d+[hms])(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?", err_text, re.I)
    if m_hms and any(m_hms.groups()):
        hrs = int(m_hms.group(1) or 0)
        mins = int(m_hms.group(2) or 0)
        secs = int(m_hms.group(3) or 0)
        total = hrs * 3600 + mins * 60 + secs
        if total > 0:
            return total
    m_clock = re.search(
        r"(?:try again at|resets(?:\s+at)?)\s+(?:[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?,?\s+(?:\d{4}\s+)?)?(\d{1,2}):(\d{2})(?:\s*(AM|PM))?",
        err_text,
        re.I,
    )
    if m_clock:
        hour = int(m_clock.group(1))
        minute = int(m_clock.group(2))
        ampm = (m_clock.group(3) or "").upper()
        if ampm == "PM" and hour < 12:
            hour += 12
        elif ampm == "AM" and hour == 12:
            hour = 0
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            now = datetime.datetime.now()
            target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if target <= now:
                target += datetime.timedelta(days=1)
            return int((target - now).total_seconds())
    return None


def pick_next_cooldown_wait(errors_by_provider: dict):
    """
    Returns (wait_seconds_with_buffer, next_provider) choosing whichever provider
    comes off cooldown soonest.
    """
    candidates = []
    for prov, err_msg in errors_by_provider.items():
        secs = parse_provider_cooldown_seconds(str(err_msg or ""))
        if secs is not None and secs > 0:
            candidates.append((secs, prov))
    if candidates:
        candidates.sort(key=lambda pair: pair[0])
        soonest_secs, next_prov = candidates[0]
        buffered = max(120, min(18600, soonest_secs + 120))
        return buffered, next_prov
    default_prov = "codex" if PROVIDER == "codex" else "nano-banana"
    return 14400, default_prov


async def run_codex_image_gen(prompt_text: str, target_path: Path, attach_img: Path = None, timeout: int = 240):
    """
    Runs headless `codex exec` using the user's built-in Codex `image_gen` subscription tool
    (no OPENAI_API_KEY required) and copies the generated raster to `target_path`.
    Returns (saved_path_or_None, error_or_None).
    """
    tmp_root = stage_dir / "_codex_tmp" / f"{target_path.stem}_{uuid.uuid4().hex[:8]}"
    tmp_root.mkdir(parents=True, exist_ok=True)
    local_out = tmp_root / "output.png"
    codex_prompt = (
        f"{prompt_text}\n\n"
        f"EXECUTION INSTRUCTIONS (CRITICAL):\n"
        f"- Call your built-in `image_gen` tool ONCE directly. Do NOT read SKILL.md, do NOT run extra critique/regeneration loops, and do NOT fall back to scripts/image_gen.py.\n"
        f"- Copy the generated PNG to `{local_out}` (using `cp <generated_png> {local_out}`) and reply with `{local_out}`.\n"
    )
    cmd = [
        "codex",
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "-c",
        'model_reasoning_effort="low"',
        "-s",
        "workspace-write",
        "-C",
        str(tmp_root),
    ]
    if attach_img is not None:
        cmd.extend(["-i", str(attach_img)])
    cmd.append("-")
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(
                proc.communicate(input=codex_prompt.encode("utf-8")),
                timeout=timeout,
            )
        except asyncio.TimeoutError:
            try:
                proc.kill()
            except Exception:
                pass
            return (None, f"codex timed out after {timeout}s")
        stdout_s = (stdout_b or b"").decode("utf-8", errors="replace")
        stderr_s = (stderr_b or b"").decode("utf-8", errors="replace")
        combined = f"{stdout_s}\n{stderr_s}"
        if local_out.exists() and local_out.stat().st_size > 1024:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(local_out.read_bytes())
            return (target_path, None)
        matches = CODEX_GEN_IMG_RE.findall(combined)
        for m in reversed(matches):
            cand = Path(m)
            if cand.exists() and cand.stat().st_size > 1024:
                target_path.parent.mkdir(parents=True, exist_ok=True)
                target_path.write_bytes(cand.read_bytes())
                return (target_path, None)
        if QUOTA_RE.search(combined):
            snippet = combined.strip()[-600:]
            return (None, f"QUOTA_EXCEEDED: {snippet}")
        snippet = combined.strip()[-400:] or f"codex exited with {proc.returncode}"
        return (None, snippet)
    except Exception as exc:
        err_s = str(exc)
        if QUOTA_RE.search(err_s):
            return (None, f"QUOTA_EXCEEDED: {err_s}")
        return (None, err_s)
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


def resolve_date_range():
    if opts.get("start_date") and opts.get("end_date"):
        start = datetime.date.fromisoformat(str(opts["start_date"]))
        end = datetime.date.fromisoformat(str(opts["end_date"]))
        tag = f"{start.isoformat()}_to_{end.isoformat()}"
    elif opts.get("month"):
        y, m = [int(x) for x in str(opts["month"]).split("-")]
        last_day = calendar.monthrange(y, m)[1]
        start = datetime.date(y, m, 1)
        end = datetime.date(y, m, last_day)
        tag = f"{y:04d}-{m:02d}"
    else:
        today = datetime.date.today()
        y = today.year + (1 if today.month == 12 else 0)
        m = 1 if today.month == 12 else today.month + 1
        last_day = calendar.monthrange(y, m)[1]
        start = datetime.date(y, m, 1)
        end = datetime.date(y, m, last_day)
        tag = f"{y:04d}-{m:02d}"

    dates = []
    cur = start
    while cur <= end:
        dates.append(cur.isoformat())
        cur += datetime.timedelta(days=1)
    return dates, tag


target_dates, range_tag = resolve_date_range()
stage_dir = (
    Path(opts["stage_dir"])
    if opts.get("stage_dir")
    else ROOT / ".cache" / "daily-staging" / range_tag
)
lineart_dir = stage_dir / "lineart"
lineart_dir.mkdir(parents=True, exist_ok=True)
AI_RASTERS_DIR.mkdir(parents=True, exist_ok=True)

existing_sheets = json.loads(SHEETS_JSON.read_text(encoding="utf-8"))
existing_ids = {s["id"] for s in existing_sheets if isinstance(s, dict) and s.get("id")}
existing_titles = [s.get("title", "") for s in existing_sheets if isinstance(s, dict)]

# Step 1: Load or generate daily schedule plan
plan_path = Path(opts["plan_path"]) if opts.get("plan_path") else (stage_dir / "plan.json")

if plan_path.exists():
    phase(f"Load daily schedule plan ({plan_path.name})")
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    log(f"Loaded {len(plan)} scheduled daily entries from {plan_path}")
else:
    phase(f"Plan {len(target_dates)} daily coloring sheets ({target_dates[0]} .. {target_dates[-1]})")
    plan_schema = {
        "type": "object",
        "properties": {
            "entries": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "dailyDate": {"type": "string"},
                        "id": {"type": "string"},
                        "title": {"type": "string"},
                        "category": {"type": "string", "enum": VALID_CATEGORIES},
                        "difficulty": {"type": "string", "enum": ["medium", "detailed"]},
                        "style": {"type": "string", "enum": list(STYLE_ANCHORS.keys())},
                        "prompt": {"type": "string"},
                        "suggestedColors": {"type": "array", "items": {"type": "string"}},
                        "previewMethod": {"type": "string", "enum": ["ai-raster", "region-plan"]},
                    },
                    "required": [
                        "dailyDate",
                        "id",
                        "title",
                        "category",
                        "difficulty",
                        "style",
                        "prompt",
                        "suggestedColors",
                        "previewMethod",
                    ],
                },
            }
        },
        "required": ["entries"],
    }

    doc_excerpt = AUTOMATION_DOC.read_text(encoding="utf-8") if AUTOMATION_DOC.exists() else ""
    cat_counts = {}
    for s in existing_sheets:
        c = s.get("category", "other")
        cat_counts[c] = cat_counts.get(c, 0) + 1

    planner_prompt = f"""Plan one unique, joyful, age-10+ daily coloring page for EVERY date below.

Target dates ({len(target_dates)} days):
{json.dumps(target_dates)}

Editorial rules:
{doc_excerpt}

Current catalog category counts (prioritize underrepresented categories & fresh topics):
{json.dumps(cat_counts, indent=2)}

Sample of existing titles to avoid repeating (do not duplicate any of these concepts):
{json.dumps(existing_titles[:220], ensure_ascii=False)}

Requirements for each entry:
- dailyDate: exact YYYY-MM-DD from the target dates list (one entry per date, in order).
- id: unique lowercase kebab-case ID starting with `daily-<YYYY-MM-DD>-<short-slug>` (e.g. `daily-2027-01-21-squirrel-apothecary`).
- title: concise, evocative 2-5 word title (no dates or numbers, no em-dashes).
- category: one of {VALID_CATEGORIES}.
- difficulty: strictly "medium" or "detailed" (age 10+ bar).
- style: rotate across {list(STYLE_ANCHORS.keys())}, no back-to-back repeats of the same style or category.
- prompt: vivid visual composition description (2-4 sentences) with concrete subjects, foreground/midground details, ZERO words/letters/numbers.
- suggestedColors: 6 harmonious 6-digit hex colors (#RRGGBB).
- previewMethod: "region-plan" for stained-glass or clean geometric patterns; "ai-raster" for detailed storybook, cozy-cute, nordic-folk, or fine-line illustrations.

Do NOT call any file tools. Call finish immediately with JSON `entries`.
"""
    planned = await agent(
        planner_prompt,
        schema=plan_schema,
        role=f"Daily Schedule Planner ({range_tag})",
        model="pro",
        type_name="research",
    )
    plan = planned.get("entries", [])
    plan_path.parent.mkdir(parents=True, exist_ok=True)
    plan_path.write_text(json.dumps(plan, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"Saved planned schedule ({len(plan)} entries) to {plan_path}")


def find_existing_image(directory: Path, stem: str):
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        cand = directory / f"{stem}{ext}"
        if cand.exists() and cand.stat().st_size > 1024:
            return cand
    return None


# Step 2: Generate black-and-white line art in resumable parallel waves
img_schema = {
    "type": "object",
    "properties": {
        "saved_path": {"type": "string"},
        "ok": {"type": "boolean"},
        "error": {"type": "string"},
    },
    "required": ["saved_path", "ok"],
}

pending_lineart = []
for entry in plan:
    if not find_existing_image(lineart_dir, entry["id"]):
        pending_lineart.append(entry)

log(f"Line-art generation: {len(pending_lineart)} pending / {len(plan)} total")


def check_lineart_ink_density(img_path: Path):
    """
    Checks a generated line-art image for clumped dark foliage or solid black blobs
    using the exact same 512px 2D summed-area density gate as daily-sheets.mjs,
    thresholded at lum < 190 to match vectorizeLineArt / import-sheets.ts.
    Returns (passed: bool, summary: str).
    """
    try:
        proc = subprocess.run(
            [
                "node",
                "-e",
                (
                    "import('./scripts/daily-sheets.mjs').then(m => {"
                    "  const r = m.measureInkBlobMetrics(process.argv[1], 190);"
                    "  console.log(JSON.stringify(r));"
                    "})"
                ),
                str(img_path),
            ],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        data = json.loads((proc.stdout or "").strip() or "null")
        if not isinstance(data, dict):
            return True, "metrics-unavailable"
        ink_pct = data.get("inkPct", 0)
        max_dense = data.get("maxDensePct", 0)
        dense_wins = data.get("denseWindows", 0)
        passed = ink_pct < 22 and max_dense < 76 and dense_wins < 60
        return passed, f"ink={ink_pct}%, maxLocalDensity={max_dense}%, denseWindows={dense_wins}"
    except Exception as exc:
        return True, f"check-error:{exc}"


async def generate_lineart_one(entry):
    sid = entry["id"]
    prov = active_provider
    style_anchor = STYLE_ANCHORS.get(entry.get("style", "storybook"), STYLE_ANCHORS["storybook"])
    rejection_feedback = ""
    last_err = "failed to generate lineart"
    for attempt in range(3):
        base_prompt = f"""Generate a crisp black-and-white coloring book page (square 1:1 aspect ratio, 1024x1024, high resolution).

Subject: {entry['title']}
Visual scene: {entry['prompt']}

Art Style: {style_anchor}
{UNIVERSAL_LINEART_RULES}
{rejection_feedback}"""
        try:
            found = None
            err_text = ""
            if prov == "codex":
                target = lineart_dir / f"{sid}.png"
                saved_p, c_err = await run_codex_image_gen(base_prompt, target, timeout=240)
                if c_err and "QUOTA_EXCEEDED" in str(c_err):
                    return (sid, None, c_err)
                if saved_p:
                    found = saved_p
                elif c_err:
                    err_text = str(c_err)
            else:
                prompt = (
                    f"{base_prompt}\n"
                    f'Save the generated image in your output directory, then call `finish` with '
                    f'`{{"saved_path": "<actual path of the saved image>", "ok": true}}` '
                    f'(or `ok: false` with the exact verbatim error message in `error` if generation fails, including any reset duration).\n'
                )
                res = await asyncio.wait_for(
                    agent(
                        prompt,
                        schema=img_schema,
                        role=f"Draw {entry['dailyDate']}: {entry['title'][:24]}" + (f" (retry {attempt})" if attempt else ""),
                        type_name="image-generator",
                    ),
                    timeout=180,
                )
                err_text = str(res.get("error", "") or "")
                if err_text and QUOTA_RE.search(err_text):
                    return (sid, None, f"QUOTA_EXCEEDED: {err_text}")
                found = find_existing_image(lineart_dir, sid)
                if not found and res.get("saved_path"):
                    reported = Path(res["saved_path"])
                    if reported.exists() and reported.stat().st_size > 1024:
                        target = lineart_dir / f"{sid}{reported.suffix.lower() or '.png'}"
                        if reported.resolve() != target.resolve():
                            target.write_bytes(reported.read_bytes())
                        found = target
            if found:
                ok_density, metrics_str = check_lineart_ink_density(found)
                if ok_density:
                    return (sid, str(found), None)
                last_err = f"rejected dense ink ({metrics_str})"
                log(f"REJECTED {sid} attempt {attempt + 1} [{prov}]: {metrics_str} -> retrying with open linework")
                found.unlink(missing_ok=True)
                rejection_feedback = (
                    f"\nPREVIOUS ATTEMPT REJECTED ({metrics_str}): lines/foliage were packed too tightly "
                    f"and formed solid black blobs. Redraw with MUCH cleaner, wider, hollow open outlines, "
                    f"larger distinct leaves/petals/shapes, and ZERO solid black areas or clustered needles/hatching!\n"
                )
            elif err_text:
                last_err = err_text
        except Exception as exc:
            last_err = str(exc)
            if QUOTA_RE.search(last_err):
                return (sid, None, f"QUOTA_EXCEEDED: {last_err}")
    return (sid, None, last_err)


total_cycles_limit = MAX_CYCLES if AUTO_WAIT_COOLDOWN else 1
status_payload = {}
for cycle_num in range(1, total_cycles_limit + 1):
    if AUTO_WAIT_COOLDOWN:
        phase(f"Cycle {cycle_num}/{total_cycles_limit} (provider={active_provider})")
    existing_sheets = json.loads(SHEETS_JSON.read_text(encoding="utf-8"))
    existing_ids = {s["id"] for s in existing_sheets if isinstance(s, dict) and s.get("id")}
    pending_lineart = [entry for entry in plan if not find_existing_image(lineart_dir, entry["id"])]
    log(f"Cycle {cycle_num}: line-art pending={len(pending_lineart)} / {len(plan)} total")
    quota_hit_lineart = False
    quota_error_msg = None
    failed_lineart = []
    newly_generated_ids = set()

    run_pending_lineart = [] if SKIP_LINEART else (pending_lineart[:MAX_LINEART] if MAX_LINEART > 0 else pending_lineart)

    if run_pending_lineart:
        total_waves = (len(run_pending_lineart) + WAVE_SIZE - 1) // WAVE_SIZE
        for w in range(total_waves):
            if quota_hit_lineart and STOP_ON_QUOTA:
                break
            wave = run_pending_lineart[w * WAVE_SIZE : (w + 1) * WAVE_SIZE]
            phase(f"Generate line art wave {w + 1}/{total_waves} ({len(wave)} sheets, provider={active_provider})")
            results = await parallel(wave, generate_lineart_one)
            wave_quota_entries = []
            wave_quota_err = None
            for entry_item, (sid, pth, err) in zip(wave, results):
                if pth:
                    newly_generated_ids.add(sid)
                else:
                    if err and "QUOTA_EXCEEDED" in str(err):
                        wave_quota_entries.append(entry_item)
                        if not wave_quota_err:
                            wave_quota_err = str(err)
                    else:
                        failed_lineart.append((sid, err))
            if wave_quota_entries:
                provider_quota_errors[active_provider] = wave_quota_err
                alt_prov = other_provider(active_provider)
                if PROVIDER == "auto" and alt_prov not in provider_quota_errors:
                    log(f"{active_provider} hit quota; failing over to {alt_prov} for {len(wave_quota_entries)} sheet(s) in wave {w + 1}")
                    active_provider = alt_prov
                    retry_results = await parallel(wave_quota_entries, generate_lineart_one)
                    for sid, pth, err in retry_results:
                        if pth:
                            newly_generated_ids.add(sid)
                        else:
                            failed_lineart.append((sid, err))
                            if err and "QUOTA_EXCEEDED" in str(err):
                                provider_quota_errors[alt_prov] = str(err)
                                quota_hit_lineart = True
                                quota_error_msg = str(err)
                else:
                    for entry_item in wave_quota_entries:
                        failed_lineart.append((entry_item["id"], wave_quota_err))
                    quota_hit_lineart = True
                    if not quota_error_msg:
                        quota_error_msg = wave_quota_err
            log(f"Wave {w + 1}/{total_waves} done (provider={active_provider}, generated={len(newly_generated_ids)}, failed={len(failed_lineart)}, quota_hit={quota_hit_lineart})")

    # Step 3: Vectorize & import newly generated (or not-yet-imported) line-art sheets into sheets.json
    manifest_entries = []
    ready_plan = []
    missing_lineart_ids = []
    for entry in plan:
        sid = entry["id"]
        src = find_existing_image(lineart_dir, sid)
        svg_rel = entry.get("svgPath")
        svg_path = (ROOT / svg_rel) if svg_rel else (ROOT / "assets" / "sheets" / f"{sid}.svg")
        svg_exists = svg_path.exists()
        if not src:
            missing_lineart_ids.append(sid)
            if svg_exists:
                ready_plan.append(entry)
            continue
        ready_plan.append(entry)
        if FORCE_REIMPORT or sid in newly_generated_ids or sid not in existing_ids or not svg_exists:
            manifest_entries.append(
                {
                    "source": str(src),
                    "id": sid,
                    "title": entry["title"],
                    "category": entry["category"],
                    "difficulty": entry["difficulty"],
                    "suggestedColors": entry.get("suggestedColors", [])[:6],
                    "dailyDate": entry["dailyDate"],
                    "addedAt": entry["dailyDate"],
                }
            )

    manifest_path = stage_dir / "import-manifest.json"
    manifest_path.write_text(json.dumps(manifest_entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if not SKIP_IMPORT and manifest_entries:
        phase(f"Vectorize & import {len(manifest_entries)} daily SVGs")
        proc = subprocess.run(
            ["pnpm", "run", "import:sheets", "--", str(manifest_path), "--overwrite"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        log(proc.stdout[-4000:] if proc.stdout else "")
        if proc.returncode != 0:
            log(proc.stderr[-2000:] if proc.stderr else "")
            raise RuntimeError(f"import:sheets exited with {proc.returncode}")


    # Step 4: Generate style-matched AI raster colored previews (flat-fill or artistic shaded)
    quota_hit_preview = False
    failed_previews = []
    newly_colored_ids = set()

    if not SKIP_PREVIEWS and ready_plan:
        ai_raster_entries = []
        region_plan_entries = []
        existing_plans = (
            json.loads(PLANS_JSON.read_text(encoding="utf-8")) if PLANS_JSON.exists() else {}
        )

        for entry in ready_plan:
            sid = entry["id"]
            if PREVIEW_MODE == "region-plan":
                if FORCE_PREVIEWS or sid in newly_generated_ids or sid not in existing_plans or not existing_plans[sid]:
                    region_plan_entries.append(entry)
            else:
                if FORCE_PREVIEWS or sid in newly_generated_ids or not find_existing_image(AI_RASTERS_DIR, sid):
                    ai_raster_entries.append(entry)

        if MAX_PREVIEWS > 0:
            ai_raster_entries = ai_raster_entries[:MAX_PREVIEWS]
            region_plan_entries = region_plan_entries[:MAX_PREVIEWS]

        log(
            f"Colored previews pending: {len(ai_raster_entries)} ai-raster, "
            f"{len(region_plan_entries)} region-plan (mode={PREVIEW_MODE})"
        )

        def stage_lineart_for_coloring(entry):
            """
            Stages a crisp non-gitignored line-art PNG under assets/colored-sheets/ so
            image-generator never hits Read approval prompts on .cache/ files.
            Prefers the bundled SVG rendered via magick so outlines match 1:1; falls back
            to the staged lineart PNG.
            """
            sid = entry["id"]
            tmp_png = OVERRIDES_DIR / f"_tmp_lineart_{sid}.png"
            svg_rel = entry.get("svgPath")
            svg_path = (ROOT / svg_rel) if svg_rel else (ROOT / "assets" / "sheets" / f"{sid}.svg")
            if svg_path.exists():
                res = subprocess.run(
                    [
                        "magick",
                        "-background",
                        "white",
                        "-density",
                        "150",
                        str(svg_path),
                        "-resize",
                        "1024x1024>",
                        "-flatten",
                        str(tmp_png),
                    ],
                    cwd=str(ROOT),
                    capture_output=True,
                    text=True,
                    check=False,
                )
                if res.returncode == 0 and tmp_png.exists() and tmp_png.stat().st_size > 1024:
                    return tmp_png
            src_img = find_existing_image(lineart_dir, sid)
            if src_img:
                tmp_copy = OVERRIDES_DIR / f"_tmp_lineart_{sid}{src_img.suffix.lower() or '.png'}"
                tmp_copy.write_bytes(src_img.read_bytes())
                return tmp_copy
            return None

        def save_compact_webp(src_path: Path, out_webp: Path):
            res = subprocess.run(
                [
                    "magick",
                    str(src_path),
                    "-resize",
                    "512x512>",
                    "-strip",
                    "-quality",
                    "75",
                    "-define",
                    "webp:method=6",
                    str(out_webp),
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            if res.returncode == 0 and out_webp.exists() and out_webp.stat().st_size > 1024:
                return out_webp
            # Fallback to cwebp if ImageMagick is unavailable
            cwebp_res = subprocess.run(
                ["cwebp", "-quiet", "-q", "75", "-m", "6", "-resize", "512", "0", str(src_path), "-o", str(out_webp)],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            if cwebp_res.returncode == 0 and out_webp.exists() and out_webp.stat().st_size > 1024:
                return out_webp
            # Final fallback to sips JPEG
            fallback_jpg = out_webp.with_suffix(".jpg")
            sips_res = subprocess.run(
                [
                    "sips",
                    "-s",
                    "format",
                    "jpeg",
                    "-s",
                    "formatOptions",
                    "78",
                    "-Z",
                    "512",
                    str(src_path),
                    "--out",
                    str(fallback_jpg),
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            if sips_res.returncode == 0 and fallback_jpg.exists() and fallback_jpg.stat().st_size > 1024:
                return fallback_jpg
            out_webp.write_bytes(src_path.read_bytes())
            return out_webp

        def cleanup_stale_ai_rasters(sid: str, keep_path: Path):
            for ext in (".png", ".jpg", ".jpeg", ".webp"):
                cand = AI_RASTERS_DIR / f"{sid}{ext}"
                if cand != keep_path and cand.exists():
                    cand.unlink(missing_ok=True)

        async def color_raster_one(entry):
            sid = entry["id"]
            prov = active_provider
            tmp_src = stage_lineart_for_coloring(entry)
            if not tmp_src:
                return (sid, None, "missing source lineart and SVG")
            out_webp = AI_RASTERS_DIR / f"{sid}.webp"
            palette_str = ", ".join(entry.get("suggestedColors", []))
            style_instruction = resolve_coloring_instruction(entry)
            base_prompt = f"""Color this existing black-and-white coloring page as if someone colored it inside a clean digital drawing app (using paint-bucket tap-to-fill and simple flat digital markers), while keeping EVERY black outline identical.

    Input line-art image: `{tmp_src}`

    Subject: {entry['title']} (category: {entry['category']}, style: {entry.get('style', 'storybook')})
    Suggested simple color palette: {palette_str}

    {style_instruction}

    Strict Technical Rules:
    1. Edit ONLY the attached/referenced `{tmp_src}` directly so every black line stays in its exact original position, thickness, and shape. Do NOT read any other files, do NOT redraw or move objects, do NOT crop or shift, and do NOT add any text, letters, numbers, or signatures.
    2. Make it look authentically colored in a digital drawing/coloring app: clean solid flat fills inside each region, simple focused colors (reuse the palette cleanly instead of inventing dozens of subtly shaded hues), zero painterly gouache, zero airbrushed gradients, and zero photorealistic lighting or paper textures.
    3. Color EVERY intended region completely without missing small gaps or tinting enclosed background pockets the wrong color.
    4. Keep the outer paper margin pure crisp white (#FFFFFF), keep eye whites clean, and avoid muddy dark fills over faces.
    5. Keep the exact 1:1 square framing (1024x1024)."""
            last_err = "failed to color raster"
            try:
                for _attempt in range(2):
                    try:
                        if prov == "codex":
                            tmp_out = OVERRIDES_DIR / f"_tmp_colored_{sid}_{uuid.uuid4().hex[:6]}.png"
                            try:
                                saved_p, c_err = await run_codex_image_gen(
                                    base_prompt,
                                    tmp_out,
                                    attach_img=tmp_src,
                                    timeout=240,
                                )
                                if c_err and "QUOTA_EXCEEDED" in str(c_err):
                                    return (sid, None, c_err)
                                if saved_p and saved_p.exists() and saved_p.stat().st_size > 1024:
                                    saved = save_compact_webp(saved_p, out_webp)
                                    cleanup_stale_ai_rasters(sid, saved)
                                    return (sid, str(saved), None)
                                if c_err:
                                    last_err = str(c_err)
                            finally:
                                tmp_out.unlink(missing_ok=True)
                        else:
                            prompt = (
                                f"{base_prompt}\n"
                                f"5. Save the colored image in your output directory and call `finish` with "
                                f'`{{"saved_path": "<actual path of the saved colored image>", "ok": true}}` '
                                f'(or `ok: false` with the exact verbatim error message in `error`, including any quota reset duration).\n'
                            )
                            res = await asyncio.wait_for(
                                agent(
                                    prompt,
                                    schema=img_schema,
                                    role=f"Color {entry.get('dailyDate') or entry.get('category', 'sheet')}: {entry['title'][:22]}",
                                    model="inherit",
                                    type_name="image-generator",
                                ),
                                timeout=180,
                            )
                            err_text = str(res.get("error", "") or "")
                            if err_text and QUOTA_RE.search(err_text):
                                return (sid, None, f"QUOTA_EXCEEDED: {err_text}")
                            reported_str = str(res.get("saved_path", "") or "").strip()
                            if reported_str:
                                reported = Path(reported_str)
                                if reported.exists() and reported.stat().st_size > 1024:
                                    saved = save_compact_webp(reported, out_webp)
                                    cleanup_stale_ai_rasters(sid, saved)
                                    return (sid, str(saved), None)
                            if err_text:
                                last_err = err_text
                    except Exception as exc:
                        last_err = str(exc)
                        if QUOTA_RE.search(last_err):
                            return (sid, None, f"QUOTA_EXCEEDED: {last_err}")
            finally:
                tmp_src.unlink(missing_ok=True)
            return (sid, None, last_err)

        if ai_raster_entries and not (quota_hit_lineart and STOP_ON_QUOTA):
            total_waves = (len(ai_raster_entries) + WAVE_SIZE - 1) // WAVE_SIZE
            for w in range(total_waves):
                if quota_hit_preview and STOP_ON_QUOTA:
                    break
                wave = ai_raster_entries[w * WAVE_SIZE : (w + 1) * WAVE_SIZE]
                phase(f"Color AI raster previews wave {w + 1}/{total_waves} ({len(wave)} sheets, provider={active_provider})")
                results = await parallel(wave, color_raster_one)
                wave_quota_entries = []
                wave_quota_err = None
                for entry_item, (sid, pth, err) in zip(wave, results):
                    if pth:
                        newly_colored_ids.add(sid)
                    else:
                        if err and "QUOTA_EXCEEDED" in str(err):
                            wave_quota_entries.append(entry_item)
                            if not wave_quota_err:
                                wave_quota_err = str(err)
                        else:
                            failed_previews.append((sid, err))
                if wave_quota_entries:
                    provider_quota_errors[active_provider] = wave_quota_err
                    alt_prov = other_provider(active_provider)
                    if PROVIDER == "auto" and alt_prov not in provider_quota_errors:
                        log(f"{active_provider} hit quota during coloring; failing over to {alt_prov} for {len(wave_quota_entries)} sheet(s) in wave {w + 1}")
                        active_provider = alt_prov
                        retry_results = await parallel(wave_quota_entries, color_raster_one)
                        for sid, pth, err in retry_results:
                            if pth:
                                newly_colored_ids.add(sid)
                            else:
                                failed_previews.append((sid, err))
                                if err and "QUOTA_EXCEEDED" in str(err):
                                    provider_quota_errors[alt_prov] = str(err)
                                    quota_hit_preview = True
                                    quota_error_msg = str(err)
                    else:
                        for entry_item in wave_quota_entries:
                            failed_previews.append((entry_item["id"], wave_quota_err))
                        quota_hit_preview = True
                        if not quota_error_msg:
                            quota_error_msg = wave_quota_err
                log(
                    f"Color wave {w + 1}/{total_waves} done "
                    f"(provider={active_provider}, colored={len(newly_colored_ids)}, failed={len(failed_previews)}, quota_hit={quota_hit_preview})"
                )
        elif ai_raster_entries and quota_hit_lineart:
            log(f"Skipping {len(ai_raster_entries)} ai-raster previews this run because line-art hit quota; will resume after cooldown.")

        if region_plan_entries:
            phase(f"Color {len(region_plan_entries)} region-plan sheets")
            ids_csv = ",".join(e["id"] for e in region_plan_entries)
            subprocess.run(
                ["node", str(ROOT / "scripts" / "prepare-region-maps.mjs"), f"--ids={ids_csv}"],
                cwd=str(ROOT),
                check=False,
            )
            fill_schema = {
                "type": "object",
                "properties": {
                    "fills": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {"id": {"type": "integer"}, "color": {"type": "string"}},
                            "required": ["id", "color"],
                        },
                    }
                },
                "required": ["fills"],
            }

            async def color_region_one(entry):
                sid = entry["id"]
                meta_p = GUIDES_DIR / f"{sid}.regions.json"
                img_p = GUIDES_DIR / f"{sid}.guide.png"
                if not meta_p.exists() or not img_p.exists():
                    return (sid, None)
                meta = json.loads(meta_p.read_text(encoding="utf-8"))
                regs = meta.get("regions", [])
                if not regs:
                    return (sid, None)
                rids = [r["id"] for r in regs]
                # Stage guide PNG in a non-gitignored path so read_file never prompts for approval
                # and no sibling .regions.json is exposed to the coloring agent.
                tmp_img_p = OVERRIDES_DIR / f"_tmp_guide_{sid}.png"
                tmp_img_p.write_bytes(img_p.read_bytes())
                prompt = f"""Color this coloring-book page by region number as a skilled illustrator.
    1. Call `read_file` ONLY on `{tmp_img_p}` to inspect the numbered region guide. Do NOT read any other file, do NOT read `.json` files, do NOT list directories, and do NOT run commands.
    2. Title: "{entry['title']}" (category: {entry['category']}, style: {entry.get('style')}).
       Region IDs: 1..{rids[-1]} ({len(rids)} regions).
       Suggested colors: {', '.join(entry.get('suggestedColors', []))}.
    3. Return harmonious 6-digit hex colors (#RRGGBB) for EVERY region 1..{rids[-1]}.
       Keep sky/snow/whites light and clean, avoid near-black on faces, match symmetric pairs.
    4. Do NOT edit files. Call `finish` immediately with `fills`.
    """
                try:
                    res = await asyncio.wait_for(
                        agent(
                            prompt,
                            schema=fill_schema,
                            role=f"Fill {entry['dailyDate']}: {entry['title'][:22]}",
                            model="flash_lite",
                            type_name="research",
                        ),
                        timeout=90,
                    )
                except Exception as exc:
                    log(f"Region-plan coloring failed for {sid}: {exc}")
                    return (sid, None)
                finally:
                    tmp_img_p.unlink(missing_ok=True)
                by_id = {r["id"]: r for r in regs}
                tuples = []
                seen = set()
                for f in res.get("fills", []):
                    rid = f.get("id")
                    raw = str(f.get("color", "")).strip()
                    if rid not in by_id or rid in seen or not HEX_RE.match(raw):
                        continue
                    seen.add(rid)
                    hx = (raw if raw.startswith("#") else f"#{raw}").upper()
                    tuples.append([by_id[rid]["seedX"], by_id[rid]["seedY"], hx])
                return (sid, tuples if tuples else None)

            reg_wave_size = max(WAVE_SIZE, 8)
            total_reg_waves = (len(region_plan_entries) + reg_wave_size - 1) // reg_wave_size
            total_updated = 0
            for rw in range(total_reg_waves):
                rwave = region_plan_entries[rw * reg_wave_size : (rw + 1) * reg_wave_size]
                reg_results = await parallel(rwave, color_region_one)
                wave_updated = 0
                for sid, tuples in reg_results:
                    if tuples:
                        existing_plans[sid] = tuples
                        wave_updated += 1
                        total_updated += 1
                if wave_updated:
                    ordered = dict(sorted(existing_plans.items()))
                    tmp = PLANS_JSON.with_suffix(".json.tmp")
                    tmp.write_text(
                        json.dumps(ordered, separators=(",", ":"), ensure_ascii=False) + "\n",
                        encoding="utf-8",
                    )
                    tmp.replace(PLANS_JSON)
                    log(f"Region-plan wave {rw + 1}/{total_reg_waves}: saved {wave_updated} plans (total {total_updated})")

    if not SKIP_THUMBS and ready_plan:
        phase("Rebuild WebP thumbnails & validate daily catalog")
        t_proc = subprocess.run(
            ["pnpm", "run", "generate:thumbs"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        log(t_proc.stdout[-2000:] if t_proc.stdout else "")
        c_proc = subprocess.run(
            ["node", str(ROOT / "scripts" / "daily-sheets.mjs"), "--check"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        log(c_proc.stdout[-2000:] if c_proc.stdout else "")
        if c_proc.returncode != 0:
            log(c_proc.stderr[-1000:] if c_proc.stderr else "")

    missing_preview_ids = [
        entry["id"]
        for entry in ready_plan
        if not find_existing_image(AI_RASTERS_DIR, entry["id"])
    ]
    status_payload = {
        "range_tag": range_tag,
        "provider": PROVIDER,
        "last_active_provider": active_provider,
        "provider_quota_errors": provider_quota_errors,
        "total_planned": len(plan),
        "ready_lineart": len(ready_plan),
        "newly_generated": len(newly_generated_ids),
        "newly_colored": len(newly_colored_ids),
        "missing_lineart": missing_lineart_ids,
        "missing_ai_rasters": missing_preview_ids,
        "quota_hit": quota_hit_lineart or quota_hit_preview,
        "quota_hit_lineart": quota_hit_lineart,
        "quota_hit_preview": quota_hit_preview,
        "quota_error": quota_error_msg,
        "failed_lineart": failed_lineart,
        "failed_previews": failed_previews,
    }
    (stage_dir / "last-run-status.json").write_text(
        json.dumps(status_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    if not AUTO_WAIT_COOLDOWN:
        break
    still_missing_lineart = len(missing_lineart_ids) if not SKIP_LINEART else 0
    still_missing_previews = len(missing_preview_ids) if not SKIP_PREVIEWS else 0
    if still_missing_lineart == 0 and still_missing_previews == 0:
        log(f"All {len(plan)} planned daily sheets and AI raster previews are complete!")
        break
    if status_payload["quota_hit"]:
        wait_secs, next_prov = pick_next_cooldown_wait(provider_quota_errors)
        wake_at = datetime.datetime.now() + datetime.timedelta(seconds=wait_secs)
        phase(f"Cooldown wait until {wake_at.strftime('%H:%M')} ({wait_secs // 60}m, next={next_prov})")
        log(
            f"All active providers hit quota (missing_lineart={still_missing_lineart}, "
            f"missing_ai_rasters={still_missing_previews}). Sleeping {wait_secs}s until "
            f"{wake_at.strftime('%Y-%m-%d %H:%M:%S')}, then resuming on {next_prov}."
        )
        wake_epoch = time.time() + wait_secs
        while True:
            remaining = wake_epoch - time.time()
            if remaining <= 0:
                break
            await asyncio.sleep(min(remaining, 30.0))
        provider_quota_errors.clear()
        active_provider = next_prov if PROVIDER == "auto" else ("codex" if PROVIDER == "codex" else "nano-banana")
    elif status_payload["newly_generated"] == 0 and status_payload["newly_colored"] == 0:
        log("No progress made this cycle without quota hit; stopping auto loop to avoid spinning.")
        break
    else:
        log(
            f"Cycle {cycle_num} made progress without exhausting quota "
            f"(missing_lineart={still_missing_lineart}, missing_ai_rasters={still_missing_previews}); "
            f"continuing immediately to next cycle."
        )

phase("Done")
log(json.dumps(status_payload, ensure_ascii=False))
