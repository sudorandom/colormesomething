"""
Reusable Antigravity workflow (`run_workflow`) for assigning curated palettes and
semantic per-region AI colors to any newly added bundled coloring sheets.

Prerequisite:
    pnpm run prepare:region-maps

Then execute via `run_workflow(ScriptPath="<repo>/scripts/color-sheets-workflow.py")`,
followed by:
    pnpm run generate:thumbs

Supports optional `Args`:
    - `ids`: list of specific sheet IDs to re-color even if already in `region-plans.json`
    - `wave_size`: concurrent `flash_lite` vision agents per wave (default: 24)
"""
import asyncio
import json
import re
from pathlib import Path

ROOT = Path(WORKSPACES[0]) if WORKSPACES else Path.cwd()
for _cand in WORKSPACES:
    _p = Path(_cand)
    if (_p / "src" / "data" / "sheets.json").exists():
        ROOT = _p
        break
SHEETS_PATH = ROOT / "src" / "data" / "sheets.json"
PALETTES_PATH = ROOT / "src" / "data" / "coloringPalettes.json"
OVERRIDES_DIR = ROOT / "assets" / "colored-sheets"
PALETTE_MAP_PATH = OVERRIDES_DIR / "palettes.json"
PLANS_PATH = OVERRIDES_DIR / "region-plans.json"
GUIDES_DIR = ROOT / ".cache" / "region-guides"

HEX_RE = re.compile(r"^#?[0-9a-fA-F]{6}$")
FORCE_IDS = set(args.get("ids", [])) if isinstance(args, dict) and args.get("ids") else set()
WAVE_SIZE = int(args.get("wave_size", 24)) if isinstance(args, dict) else 24
SOURCE_COLORED_IDS = {"color-me-something-logo"}

phase("Discover sheets missing palettes or AI region plans")
sheets = json.loads(SHEETS_PATH.read_text(encoding="utf-8"))
palettes_list = json.loads(PALETTES_PATH.read_text(encoding="utf-8"))
palettes_by_id = {p["id"]: p for p in palettes_list}
valid_palette_ids = set(palettes_by_id.keys())
palette_map = (
    json.loads(PALETTE_MAP_PATH.read_text(encoding="utf-8"))
    if PALETTE_MAP_PATH.exists()
    else {}
)
existing_plans = (
    json.loads(PLANS_PATH.read_text(encoding="utf-8"))
    if PLANS_PATH.exists()
    else {}
)

manual_stems = set()
if OVERRIDES_DIR.exists():
    for p in OVERRIDES_DIR.iterdir():
        if p.suffix.lower() in {".png", ".webp", ".jpg", ".jpeg"}:
            stem = p.stem.lower()
            manual_stems.add(stem)
            stripped = re.sub(r"-(?:colored|my-drawing|drawing|final)$", "", stem)
            if stripped:
                manual_stems.add(stripped)

# Step 1: Assign curated palettes for any newly added sheets missing from palettes.json
missing_palettes = [
    {"id": s["id"], "title": s.get("title", s["id"]), "category": s.get("category", "other")}
    for s in sheets
    if s.get("id")
    and re.search(r"/sheets/[^/?#]+\.svg$", s.get("svgUrl", ""), re.I)
    and (s["id"] not in palette_map or s["id"] in FORCE_IDS)
]

if missing_palettes:
    phase(f"Assign curated palettes ({len(missing_palettes)} sheets)")
    palette_guide = "\n".join(
        f'- "{p["id"]}" ({p["name"]}): {p["mood"]}' for p in palettes_list
    )
    palette_schema = {
        "type": "object",
        "properties": {
            "assignments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "paletteId": {"type": "string"},
                    },
                    "required": ["id", "paletteId"],
                },
            }
        },
        "required": ["assignments"],
    }
    batches = [
        missing_palettes[i : i + 60] for i in range(0, len(missing_palettes), 60)
    ]

    async def pick_palette_batch(chunk):
        prompt = f"""Assign one curated coloring-book paletteId to each sheet below.

Available palette IDs:
{palette_guide}

Rules:
1. Return one assignment for EVERY id in the input list using ONLY exact palette IDs above.
2. Match each sheet's subject, setting, and mood, varying palettes across similar sheets.
3. Do NOT call any file tools. Call finish immediately with JSON assignments.

Sheets:
{json.dumps(chunk, ensure_ascii=False)}
"""
        return await agent(
            prompt,
            schema=palette_schema,
            role=f"Palette Picker ({len(chunk)} sheets)",
            model="flash_lite",
            type_name="research",
        )

    batch_results = await parallel(batches, pick_palette_batch)
    for chunk, res in zip(batches, batch_results):
        by_id = {
            a["id"]: a["paletteId"]
            for a in res.get("assignments", [])
            if isinstance(a, dict)
        }
        for item in chunk:
            sid = item["id"]
            pid = by_id.get(sid)
            if pid in valid_palette_ids:
                palette_map[sid] = pid
            else:
                palette_map[sid] = palettes_list[abs(hash(sid)) % len(palettes_list)]["id"]
    PALETTE_MAP_PATH.write_text(
        json.dumps(dict(sorted(palette_map.items())), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    log(f"Updated {PALETTE_MAP_PATH} (+{len(missing_palettes)} sheets).")

# Step 2: Run semantic per-region vision coloring for sheets missing from region-plans.json
todo = []
missing_guides = []
for s in sheets:
    sid = s.get("id")
    if not sid or sid in SOURCE_COLORED_IDS:
        continue
    svg_url = s.get("svgUrl", "")
    m = re.search(r"/sheets/([^/?#]+)\.svg$", svg_url, re.I)
    if not m:
        continue
    if FORCE_IDS and sid not in FORCE_IDS:
        continue
    svg_stem = m.group(1).lower()
    if not FORCE_IDS and (sid.lower() in manual_stems or svg_stem in manual_stems):
        continue
    if not FORCE_IDS and sid in existing_plans and len(existing_plans[sid]) > 0:
        continue
    meta_path = GUIDES_DIR / f"{sid}.regions.json"
    img_path = GUIDES_DIR / f"{sid}.guide.png"
    if not meta_path.exists() or not img_path.exists():
        missing_guides.append(sid)
        continue
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("regions"):
        todo.append((sid, meta, str(img_path)))

log(
    f"Sheets to color with flash_lite vision: {len(todo)} | "
    f"missing guides (run pnpm run prepare:region-maps first): {len(missing_guides)}"
)
if missing_guides:
    log(f"Missing guides for: {missing_guides[:20]}")

fill_schema = {
    "type": "object",
    "properties": {
        "fills": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "color": {"type": "string"},
                },
                "required": ["id", "color"],
            },
        }
    },
    "required": ["fills"],
}


def build_prompt(sid, meta, img_path):
    region_ids = [r["id"] for r in meta["regions"]]
    mirrors = [
        f"{r['id']}<->{r['mirrorOf']}"
        for r in meta["regions"]
        if r.get("mirrorOf") and r["id"] < r["mirrorOf"]
    ]
    mirror_line = (
        f"Symmetric pairs (give matching colors): {', '.join(mirrors[:28])}."
        if mirrors
        else ""
    )
    pid = palette_map.get(sid)
    pal = palettes_by_id.get(pid) if pid else None
    mood_line = (
        f"Suggested mood/palette direction ({pal['name']}): {', '.join(pal['colors'])} "
        f"(adapt freely to natural real-world colors whenever subjects need them)."
        if pal
        else ""
    )
    return f"""Color this coloring-book page by region number so it looks cleanly colored in a digital drawing/coloring app.

1. Call `read_file` on `{img_path}` to inspect the numbered region guide image.
   (Ignore the faint pastel placeholder tints in the guide; they only show region boundaries.)
2. Page info:
   - title: "{meta['title']}" (category: {meta['category']})
   - region IDs to color: 1 through {region_ids[-1]} ({len(region_ids)} regions)
   {mood_line}
   {mirror_line}
3. Color EVERY region 1..{region_ids[-1]} with 6-digit hex codes (`#RRGGBB`):
   - Keep the color palette simple and cohesive (aim for roughly 6-9 clean, distinct colors reused consistently across the page rather than inventing a different shade for every region).
   - Use simple, recognizable digital-app colors (clean greens for leaves/grass, clear sky/water blues, warm browns, bright cheerful reds/yellows/oranges, soft skin/fur tones) as if filled with a drawing app's paint bucket.
   - Keep faces and characters readable: never use near-black (`#000000`-`#383838`) on faces or bodies; even for black cats, penguins, or dark fur use readable charcoal-navy (`#3B465E` or `#454A59`) so facial features stay crisp.
   - Keep clouds, snow, eye whites, chef hats, foam, and paper-like areas crisp `#FFFFFF` or very soft `#F5F8FC` / `#FFFDF5`.
   - Give repeating details (bricks, scarf stripes, petals, roof tiles, stained-glass panes) clean alternating colors from the same small palette, and match symmetric left/right pairs.
   - For huge backdrop/sky/water regions, use a simple light tint so the foreground subject pops.
4. Do NOT edit files. Call `finish` immediately with `fills` containing `id` and `color` for every region.
"""


async def color_one(entry):
    sid, meta, img_path = entry
    prompt = build_prompt(sid, meta, img_path)
    last_err = None
    for _attempt in range(2):
        try:
            res = await asyncio.wait_for(
                agent(
                    prompt,
                    schema=fill_schema,
                    role=f"Color: {meta['title'][:26]}",
                    model="flash_lite",
                    type_name="research",
                ),
                timeout=90,
            )
            by_id = {r["id"]: r for r in meta["regions"]}
            tuples = []
            seen = set()
            for f in res.get("fills", []):
                rid = f.get("id")
                raw_col = str(f.get("color", "")).strip()
                if rid not in by_id or rid in seen or not HEX_RE.match(raw_col):
                    continue
                hex_col = (raw_col if raw_col.startswith("#") else f"#{raw_col}").upper()
                seen.add(rid)
                reg = by_id[rid]
                tuples.append([reg["seedX"], reg["seedY"], hex_col])
            if len(tuples) > 0:
                return (sid, tuples, None)
            last_err = "empty fills"
        except Exception as exc:
            last_err = str(exc)
    return (sid, None, last_err)


def save_plans(plans_dict):
    ordered = dict(sorted(plans_dict.items()))
    tmp = PLANS_PATH.with_suffix(".json.tmp")
    tmp.write_text(
        json.dumps(ordered, separators=(",", ":"), ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(PLANS_PATH)


total_waves = (len(todo) + WAVE_SIZE - 1) // WAVE_SIZE
succeeded = 0
failed_ids = []

for w_idx in range(total_waves):
    wave = todo[w_idx * WAVE_SIZE : (w_idx + 1) * WAVE_SIZE]
    phase(f"Wave {w_idx + 1}/{total_waves} ({len(wave)} sheets)")
    results = await parallel(wave, color_one)
    wave_ok = 0
    for sid, tuples, err in results:
        if tuples:
            existing_plans[sid] = tuples
            wave_ok += 1
            succeeded += 1
        else:
            failed_ids.append((sid, err))
    save_plans(existing_plans)
    log(
        f"Wave {w_idx + 1}/{total_waves} saved: +{wave_ok}/{len(wave)} "
        f"(total plans: {len(existing_plans)}, failed: {len(failed_ids)})"
    )

phase("Done")
log(
    f"Newly colored: {succeeded}/{len(todo)} | Total plans in region-plans.json: {len(existing_plans)}. "
    "Next: run `pnpm run generate:thumbs` to refresh WebP previews."
)
if failed_ids:
    log(f"Failed ({len(failed_ids)}): {failed_ids[:20]}")
