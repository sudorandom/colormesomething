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
import subprocess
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
SKIP_IMPORT = bool(opts.get("skip_import", False))
SKIP_PREVIEWS = bool(opts.get("skip_previews", False))
SKIP_THUMBS = bool(opts.get("skip_thumbs", False))
PREVIEW_MODE = str(opts.get("preview_mode", "auto"))
MAX_LINEART = int(opts.get("max_lineart", 0))
STOP_ON_QUOTA = bool(opts.get("stop_on_quota", True))
QUOTA_RE = re.compile(r"(429|RESOURCE_EXHAUSTED|quota|resets after)", re.I)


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
        passed = ink_pct < 24 and max_dense < 82 and dense_wins < 95
        return passed, f"ink={ink_pct}%, maxLocalDensity={max_dense}%, denseWindows={dense_wins}"
    except Exception as exc:
        return True, f"check-error:{exc}"


async def generate_lineart_one(entry):
    sid = entry["id"]
    style_anchor = STYLE_ANCHORS.get(entry.get("style", "storybook"), STYLE_ANCHORS["storybook"])
    rejection_feedback = ""
    last_err = "failed to generate lineart"
    for attempt in range(3):
        prompt = f"""Generate a crisp black-and-white coloring book page (square 1:1 aspect ratio, high resolution).

Subject: {entry['title']}
Visual scene: {entry['prompt']}

Art Style: {style_anchor}
{UNIVERSAL_LINEART_RULES}
{rejection_feedback}
Save the generated image in your output directory, then call `finish` with `{{"saved_path": "<actual path of the saved image>", "ok": true}}` (or `ok: false` with the exact verbatim error message in `error` if generation fails, including any reset duration).
"""
        try:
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
                log(f"REJECTED {sid} attempt {attempt + 1}: {metrics_str} -> retrying with open linework")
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


quota_hit_lineart = False
quota_error_msg = None
failed_lineart = []

run_pending_lineart = pending_lineart[:MAX_LINEART] if MAX_LINEART > 0 else pending_lineart

if run_pending_lineart:
    total_waves = (len(run_pending_lineart) + WAVE_SIZE - 1) // WAVE_SIZE
    for w in range(total_waves):
        if quota_hit_lineart and STOP_ON_QUOTA:
            break
        wave = run_pending_lineart[w * WAVE_SIZE : (w + 1) * WAVE_SIZE]
        phase(f"Generate line art wave {w + 1}/{total_waves} ({len(wave)} sheets)")
        results = await parallel(wave, generate_lineart_one)
        for sid, pth, err in results:
            if not pth:
                failed_lineart.append((sid, err))
                if err and "QUOTA_EXCEEDED" in str(err):
                    quota_hit_lineart = True
                    if not quota_error_msg:
                        quota_error_msg = str(err)
        log(f"Wave {w + 1}/{total_waves} done (failed so far: {len(failed_lineart)}, quota_hit={quota_hit_lineart})")

# Step 3: Vectorize & import available line-art sheets into sheets.json via import-sheets.ts
manifest_entries = []
ready_plan = []
missing_lineart_ids = []
for entry in plan:
    src = find_existing_image(lineart_dir, entry["id"])
    if not src:
        missing_lineart_ids.append(entry["id"])
        continue
    ready_plan.append(entry)
    manifest_entries.append(
        {
            "source": str(src),
            "id": entry["id"],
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


# Step 4: Generate colored previews (AI raster coloring for complex scenes, region plans for stained glass)
if not SKIP_PREVIEWS and ready_plan:
    ai_raster_entries = []
    region_plan_entries = []
    existing_plans = (
        json.loads(PLANS_JSON.read_text(encoding="utf-8")) if PLANS_JSON.exists() else {}
    )

    for entry in ready_plan:
        sid = entry["id"]
        method = "region-plan" if (PREVIEW_MODE == "region-plan" or quota_hit_lineart) else entry.get("previewMethod", "ai-raster")
        if method == "region-plan":
            if sid not in existing_plans or not existing_plans[sid]:
                region_plan_entries.append(entry)
        else:
            if not find_existing_image(AI_RASTERS_DIR, sid):
                ai_raster_entries.append(entry)

    log(
        f"Colored previews pending: {len(ai_raster_entries)} ai-raster, "
        f"{len(region_plan_entries)} region-plan"
    )

    async def color_raster_one(entry):
        sid = entry["id"]
        src_img = find_existing_image(lineart_dir, sid)
        out_jpg = AI_RASTERS_DIR / f"{sid}.jpg"
        palette_str = ", ".join(entry.get("suggestedColors", []))
        prompt = f"""Color this existing black-and-white coloring page while keeping EVERY black outline identical.

Input line-art image: `{src_img}`

Subject: {entry['title']} ({entry['category']})
Suggested color harmony: {palette_str}

Instructions:
1. Edit `{src_img}` directly so every black line stays in its exact original position, thickness, and shape. Do NOT redraw, add objects, crop, shift, or add any text/words.
2. Fill the interior regions with rich, tasteful colored-pencil and soft marker/gouache shading appropriate for a finished coloring-book showcase page.
3. Keep the outer white paper margin crisp pure white (#FFFFFF), keep eye whites and snow/clouds clean, and avoid muddy dark fills over faces.
4. Keep the exact 1:1 square framing of `{src_img}` and save the colored image in your output directory.
5. Call `finish` with `{{"saved_path": "<actual path of the saved colored image>", "ok": true}}`.
"""
        last_err = "failed to color raster"
        for _attempt in range(2):
            try:
                res = await asyncio.wait_for(
                    agent(
                        prompt,
                        schema=img_schema,
                        role=f"Color {entry['dailyDate']}: {entry['title'][:22]}",
                        type_name="image-generator",
                    ),
                    timeout=180,
                )
                err_text = str(res.get("error", ""))
                if "429" in err_text or "RESOURCE_EXHAUSTED" in err_text or "quota" in err_text.lower():
                    return (sid, None, "quota_exceeded")
                found = find_existing_image(AI_RASTERS_DIR, sid)
                if not found and res.get("saved_path"):
                    reported = Path(res["saved_path"])
                    if reported.exists() and reported.stat().st_size > 1024:
                        target = AI_RASTERS_DIR / f"{sid}{reported.suffix.lower() or '.jpg'}"
                        if reported.resolve() != target.resolve():
                            target.write_bytes(reported.read_bytes())
                        found = target
                if found:
                    return (sid, str(found), None)
            except Exception as exc:
                last_err = str(exc)
                if "429" in last_err or "RESOURCE_EXHAUSTED" in last_err:
                    return (sid, None, "quota_exceeded")
        return (sid, None, last_err)

    if ai_raster_entries:
        total_waves = (len(ai_raster_entries) + WAVE_SIZE - 1) // WAVE_SIZE
        failed_color = []
        quota_hit = False
        for w in range(total_waves):
            wave = ai_raster_entries[w * WAVE_SIZE : (w + 1) * WAVE_SIZE]
            if quota_hit:
                region_plan_entries.extend(wave)
                continue
            phase(f"Color AI raster previews wave {w + 1}/{total_waves} ({len(wave)} sheets)")
            results = await parallel(wave, color_raster_one)
            for entry_item, (sid, pth, err) in zip(wave, results):
                if not pth:
                    failed_color.append((sid, err))
                    region_plan_entries.append(entry_item)
                    if err == "quota_exceeded":
                        quota_hit = True
            log(f"Color wave {w + 1}/{total_waves} done (fallback to region-plan: {len(failed_color)})")
        if quota_hit:
            log("Image-generation quota hit during preview coloring; routed remaining sheets to semantic region-plan flood fill.")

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
            prompt = f"""Color this coloring-book page by region number as a skilled illustrator.
1. Call `read_file` on `{img_p}` to inspect the numbered region guide.
2. Title: "{entry['title']}" (category: {entry['category']}, style: {entry.get('style')}).
   Region IDs: 1..{rids[-1]} ({len(rids)} regions).
   Suggested colors: {', '.join(entry.get('suggestedColors', []))}.
3. Return harmonious 6-digit hex colors (#RRGGBB) for EVERY region 1..{rids[-1]}.
   Keep sky/snow/whites light and clean, avoid near-black on faces, match symmetric pairs.
4. Do NOT edit files. Call `finish` immediately with `fills`.
"""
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

        reg_results = await parallel(region_plan_entries, color_region_one)
        updated = 0
        for sid, tuples in reg_results:
            if tuples:
                existing_plans[sid] = tuples
                updated += 1
        if updated:
            ordered = dict(sorted(existing_plans.items()))
            tmp = PLANS_JSON.with_suffix(".json.tmp")
            tmp.write_text(
                json.dumps(ordered, separators=(",", ":"), ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            tmp.replace(PLANS_JSON)
            log(f"Saved {updated} new region plans to {PLANS_JSON}")

    if not SKIP_THUMBS:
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

status_payload = {
    "range_tag": range_tag,
    "total_planned": len(plan),
    "ready_lineart": len(ready_plan),
    "missing_lineart": missing_lineart_ids,
    "quota_hit": quota_hit_lineart,
    "quota_error": quota_error_msg,
    "failed_lineart": failed_lineart,
}
(stage_dir / "last-run-status.json").write_text(
    json.dumps(status_payload, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8",
)
phase("Done")
log(json.dumps(status_payload, ensure_ascii=False))
