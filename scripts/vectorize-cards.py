#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "opencv-python-headless>=4.10",
#   "numpy>=1.26",
#   "pillow>=10.4",
#   "vtracer>=0.6.11",
# ]
# ///
"""
Pokemon Card Art Vectorization Pipeline for colormesomething.com.

Downloads hi-res Pokemon TCG card images via PokemonTCG/pokemon-tcg-data metadata
(or reads local PNG/JPG card images), crops the illustration art window, extracts
clean fillable coloring-book line art (bilateral smoothing + dark-ridge XDoG +
CIE Lab color-edge detection + despeckling), vectorizes smooth Bezier paths via
VTracer, and extracts a matching hero color palette from the original card art.

Usage:
  # Vectorize all curated cards defined in scripts/card-sheets.json
  uv run scripts/vectorize-cards.py

  # Vectorize a single card by Pokemon TCG card ID (e.g. base1-58, swsh7-125, sv8pt5-25)
  uv run scripts/vectorize-cards.py --card sv8pt5-25 --title "Glaceon (Prismatic Card)"

  # Vectorize a local image file
  uv run scripts/vectorize-cards.py --file ./my-card.png --id card-custom --title "Custom Card" --crop art
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import json
import math
import os
import re
import ssl
import tempfile
import threading
import urllib.request
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image
import vtracer

ROOT = Path(__file__).resolve().parent.parent
SHEETS_DIR = ROOT / "public" / "sheets"
CARD_CONFIG_PATH = ROOT / "scripts" / "card-sheets.json"
CARD_MANIFEST_PATH = ROOT / "src" / "data" / "card-sheets.json"
CACHE_DIR = ROOT / ".cache" / "pokemon-cards"

TCG_DATA_BASE = "https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/cards/en"

# Art window crop fractions (left, top, right, bottom) for standard Pokemon TCG card eras
# Cropped strictly inside the illustration frame so zero card text or Pokedex caption bars appear.
CROP_PRESETS: dict[str, tuple[float, float, float, float]] = {
    # Classic Wizards of the Coast (Base / Jungle / Fossil / Neo)
    "wotc": (0.108, 0.128, 0.892, 0.512),
    # Diamond & Pearl / Platinum / Black & White / XY / Sun & Moon
    "classic_modern": (0.096, 0.132, 0.904, 0.474),
    # Sword & Shield standard frame (stops above the Pokedex stat bar)
    "swsh": (0.088, 0.128, 0.912, 0.474),
    # Scarlet & Violet standard frame (stops above the Pokedex stat bar)
    "sv": (0.088, 0.128, 0.912, 0.472),
    # Full-art / Illustration Rare (crops outer border only)
    "fullart": (0.050, 0.050, 0.950, 0.950),
    # No crop (already-cropped artwork)
    "none": (0.0, 0.0, 1.0, 1.0),
}

_SET_LOCKS: dict[str, threading.Lock] = {}
_SET_LOCKS_GUARD = threading.Lock()

BASE_CLASSIC_COLORS = [
    "#E63946",
    "#F77F00",
    "#FFE14D",
    "#2B9348",
    "#38BDF8",
    "#2563EB",
    "#9333EA",
    "#EC4899",
    "#B4693E",
    "#2B2D42",
    "#FFFFFF",
]


def http_get_bytes(url: str) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "ColorMeSomething/1.0 (+https://colormesomething.com)",
            "Accept": "*/*",
        },
    )
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=30, context=ctx) as resp:
        return resp.read()


def fetch_card_metadata(card_id: str) -> dict[str, Any]:
    set_id = card_id.split("-")[0]
    with _SET_LOCKS_GUARD:
        lock = _SET_LOCKS.setdefault(set_id, threading.Lock())

    with lock:
        cache_file = CACHE_DIR / f"set-{set_id}.json"
        if cache_file.exists():
            cards = json.loads(cache_file.read_text("utf-8"))
        else:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            raw = http_get_bytes(f"{TCG_DATA_BASE}/{set_id}.json")
            cards = json.loads(raw.decode("utf-8"))
            cache_file.write_text(json.dumps(cards), "utf-8")

    for card in cards:
        if card.get("id") == card_id:
            return card
    raise ValueError(f"Card ID '{card_id}' not found in set '{set_id}'")


def fetch_card_image(card_id: str, image_url: str) -> Image.Image:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_img = CACHE_DIR / f"{card_id}.png"
    if cache_img.exists():
        return Image.open(cache_img).convert("RGB")

    data = http_get_bytes(image_url)
    cache_img.write_bytes(data)
    return Image.open(io.BytesIO(data)).convert("RGB")


def infer_crop_preset(card_id: str, explicit_crop: str | None) -> tuple[float, float, float, float]:
    if explicit_crop and explicit_crop in CROP_PRESETS:
        return CROP_PRESETS[explicit_crop]
    if explicit_crop and "," in explicit_crop:
        vals = [float(x.strip()) for x in explicit_crop.split(",")]
        if len(vals) == 4:
            return (vals[0], vals[1], vals[2], vals[3])
    set_id = card_id.split("-")[0].lower()
    if set_id.startswith(("base", "jungle", "fossil", "neo", "gym")):
        return CROP_PRESETS["wotc"]
    if set_id.startswith(("dp", "pl", "hgss", "bw", "xy", "sm")):
        return CROP_PRESETS["classic_modern"]
    if set_id.startswith(("sv", "me", "rsv", "zsv")):
        return CROP_PRESETS["sv"]
    return CROP_PRESETS["swsh"]


def color_distance(hex_a: str, hex_b: str) -> float:
    ra, ga, ba = int(hex_a[1:3], 16), int(hex_a[3:5], 16), int(hex_a[5:7], 16)
    rb, gb, bb = int(hex_b[1:3], 16), int(hex_b[3:5], 16), int(hex_b[5:7], 16)
    r_mean = (ra + rb) / 2.0
    dr, dg, db = ra - rb, ga - gb, ba - bb
    return math.sqrt(
        (2.0 + r_mean / 256.0) * dr * dr
        + 4.0 * dg * dg
        + (2.0 + (255.0 - r_mean) / 256.0) * db * db
    )


def extract_hero_palette(rgb_img: np.ndarray, max_hero: int = 6, target_size: int = 6) -> list[str]:
    """Extracts distinct, vibrant hero colors from the cropped card illustration using k-means."""
    small = cv2.resize(rgb_img, (120, 90), interpolation=cv2.INTER_AREA)
    pixels = small.reshape(-1, 3).astype(np.float32)

    k = 12
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 25, 1.0)
    _, labels, centers = cv2.kmeans(pixels, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)

    counts = np.bincount(labels.flatten(), minlength=k)
    ranked: list[tuple[float, str]] = []
    for idx in range(k):
        r, g, b = [int(np.clip(round(v), 0, 255)) for v in centers[idx]]
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        # Skip near-black ink and near-white highlights as hero colors
        if lum < 32 or lum > 246:
            continue
        mx, mn = max(r, g, b), min(r, g, b)
        sat = (mx - mn) / mx if mx > 0 else 0.0
        # Balance area dominance with color saturation so character accents surface cleanly
        score = float(counts[idx]) * (0.65 + sat * 1.35)
        hex_code = f"#{r:02X}{g:02X}{b:02X}"
        ranked.append((score, hex_code))

    ranked.sort(key=lambda t: t[0], reverse=True)
    hero: list[str] = []
    for _, hx in ranked:
        if len(hero) >= max_hero:
            break
        if not any(color_distance(existing, hx) < 68.0 for existing in hero):
            hero.append(hx)

    palette = list(hero)
    for classic in BASE_CLASSIC_COLORS:
        if len(palette) >= target_size:
            break
        if not any(color_distance(existing, classic) < 64.0 for existing in palette):
            palette.append(classic)
    return palette


def extract_coloring_line_art(
    rgb_img: np.ndarray,
    *,
    detail: str = "balanced",
) -> np.ndarray:
    """
    Converts a painted Pokemon TCG card illustration into crisp, clean binary line art
    (0 = black ink line, 255 = white fillable paper) suitable for SVG vectorization.

    Combines:
      1. Lanczos upscaling + multi-pass bilateral smoothing to flatten print halftones & shading.
      2. Morphological dark-ridge / XDoG extraction to capture the artist's real ink outlines.
      3. Perceptual CIE Lab chroma + luminance gradient edges to separate bright color regions.
      4. Connected-component despeckling and gentle gap closing for Flood Fill friendliness.
    """
    h, w = rgb_img.shape[:2]
    target_w = 1100
    scale = target_w / max(w, 1)
    target_h = max(1, int(round(h * scale)))
    up = cv2.resize(rgb_img, (target_w, target_h), interpolation=cv2.INTER_LANCZOS4)

    # Multi-pass bilateral filter preserves sharp anime contours while flattening painterly texture
    smooth = up.copy()
    for _ in range(3):
        smooth = cv2.bilateralFilter(smooth, d=7, sigmaColor=42, sigmaSpace=42)

    # 1. Dark-ink line detector via Difference-of-Gaussians on luminance
    gray = cv2.cvtColor(smooth, cv2.COLOR_RGB2GRAY).astype(np.float32)
    g_small = cv2.GaussianBlur(gray, (0, 0), sigmaX=1.0)
    g_large = cv2.GaussianBlur(gray, (0, 0), sigmaX=2.6)
    # Positive where pixel is darker than its local neighborhood (ink line!)
    dark_ridge = g_large - g_small

    ridge_thresh = 7.5 if detail == "clean" else (5.8 if detail == "balanced" else 4.5)
    ink_mask = (dark_ridge > ridge_thresh).astype(np.uint8) * 255

    # Also capture genuinely deep dark strokes (eyes, pupils, bold outlines)
    deep_ink = (gray < 46).astype(np.uint8) * 255
    # Avoid turning large dark background patches into huge solid blobs: keep only thin dark structures
    # via morphological black-hat on gray
    kernel_bh = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    blackhat = cv2.morphologyEx(gray.astype(np.uint8), cv2.MORPH_BLACKHAT, kernel_bh)
    thin_dark = cv2.bitwise_and(deep_ink, (blackhat > 24).astype(np.uint8) * 255)
    ink_mask = cv2.bitwise_or(ink_mask, thin_dark)

    # 2. Perceptual CIE Lab color-boundary detector (catches borderless color transitions like cheeks/snow)
    lab = cv2.cvtColor(smooth, cv2.COLOR_RGB2LAB).astype(np.float32)
    l_ch, a_ch, b_ch = cv2.split(lab)

    def sobel_mag(ch: np.ndarray) -> np.ndarray:
        gx = cv2.Sobel(ch, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(ch, cv2.CV_32F, 0, 1, ksize=3)
        return cv2.magnitude(gx, gy)

    mag_l = sobel_mag(l_ch)
    mag_a = sobel_mag(a_ch)
    mag_b = sobel_mag(b_ch)
    # Weight chroma gradients strongly so color boundaries stand out without picking up soft lighting
    combined_grad = np.sqrt((mag_l * 0.65) ** 2 + (mag_a * 1.45) ** 2 + (mag_b * 1.45) ** 2)

    edge_thresh = 58.0 if detail == "clean" else (46.0 if detail == "balanced" else 36.0)
    color_edges = (combined_grad > edge_thresh).astype(np.uint8) * 255

    # Combine dark ink lines + crisp color edges
    lines = cv2.bitwise_or(ink_mask, color_edges)

    # Close tiny 1-2px breaks so Flood Fill stays contained
    close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    lines = cv2.morphologyEx(lines, cv2.MORPH_CLOSE, close_k, iterations=1)

    # Remove tiny isolated speckle noise components
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(lines, connectivity=8)
    min_area = 42 if detail == "clean" else (28 if detail == "balanced" else 18)
    cleaned = np.zeros_like(lines)
    for lbl in range(1, num_labels):
        area = stats[lbl, cv2.CC_STAT_AREA]
        bw = stats[lbl, cv2.CC_STAT_WIDTH]
        bh = stats[lbl, cv2.CC_STAT_HEIGHT]
        if area >= min_area or max(bw, bh) >= 16:
            cleaned[labels == lbl] = 255

    # Smooth edges slightly before vectorizing so VTracer creates clean curves
    cleaned = cv2.GaussianBlur(cleaned, (3, 3), 0.7)
    _, cleaned = cv2.threshold(cleaned, 115, 255, cv2.THRESH_BINARY)

    # Invert: 0 = crisp black ink line, 255 = white paper
    paper = 255 - cleaned
    return paper


def vectorize_line_art_to_svg(paper_gray: np.ndarray) -> str:
    """Traces binary line art (0=ink, 255=white) into a crisp smooth Bezier SVG via VTracer."""
    h, w = paper_gray.shape[:2]

    # Add a crisp 4px black border around the art scene so Fill mode stays cleanly inside the edges
    framed = paper_gray.copy()
    cv2.rectangle(framed, (2, 2), (w - 3, h - 3), 0, thickness=5)

    with tempfile.TemporaryDirectory() as tmpdir:
        in_png = os.path.join(tmpdir, "lines.png")
        out_svg = os.path.join(tmpdir, "lines.svg")
        Image.fromarray(framed, mode="L").convert("RGB").save(in_png)

        cfg = vtracer.Config.bw()
        cfg.mode = "spline"
        cfg.filter_speckle = 10
        cfg.corner_threshold = 55
        cfg.length_threshold = 4.0
        cfg.max_iterations = 10
        cfg.splice_threshold = 45
        cfg.path_precision = 2
        cfg.convert_file(in_png, out_svg)
        raw_svg = Path(out_svg).read_text("utf-8")

    # Normalize ink color to #18181B and wrap with comfortable page padding
    paths = re.findall(r"<path\b[^>]*/>", raw_svg)
    cleaned_paths: list[str] = []
    for p in paths:
        # Skip any white background paths VTracer may emit
        if re.search(r'fill="#(?:fff|ffffff|fefefe)"', p, re.IGNORECASE):
            continue
        p = re.sub(r'fill="[^"]+"', 'fill="#18181B"', p)
        cleaned_paths.append(p)

    pad = round(max(w, h) * 0.04)
    vb_w = w + pad * 2
    vb_h = h + pad * 2
    inner = "\n    ".join(cleaned_paths)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{vb_w}" height="{vb_h}" viewBox="0 0 {vb_w} {vb_h}">\n'
        f'  <g transform="translate({pad}, {pad})">\n'
        f"    {inner}\n"
        f"  </g>\n"
        f"</svg>\n"
    )


def process_card_entry(entry: dict[str, Any]) -> dict[str, Any]:
    card_id = entry["cardId"]
    meta = fetch_card_metadata(card_id)
    image_url = entry.get("imageUrl") or meta["images"]["large"]
    img = fetch_card_image(card_id, image_url)

    left, top, right, bottom = infer_crop_preset(card_id, entry.get("crop"))
    w, h = img.size
    crop_box = (int(w * left), int(h * top), int(w * right), int(h * bottom))
    art_img = img.crop(crop_box)
    rgb = np.array(art_img)

    suggested_colors = extract_hero_palette(rgb, max_hero=6, target_size=6)
    line_art = extract_coloring_line_art(rgb, detail=entry.get("detail", "balanced"))

    # Stage 1 / Stage 2 cards from DP onward have a small "Evolves from" oval overlapping
    # the very top-left corner of the art box; clear that corner automatically.
    subtypes = meta.get("subtypes") or []
    set_id = card_id.split("-")[0].lower()
    is_modern_stage = (
        ("Stage 1" in subtypes or "Stage 2" in subtypes)
        and not set_id.startswith(("base", "jungle", "fossil", "neo", "gym"))
    )
    if entry.get("maskStageCorner", is_modern_stage):
        lh, lw = line_art.shape[:2]
        cv2.ellipse(
            line_art,
            center=(0, 0),
            axes=(int(lw * 0.12), int(lh * 0.21)),
            angle=0,
            startAngle=0,
            endAngle=360,
            color=255,
            thickness=-1,
        )

    svg_text = vectorize_line_art_to_svg(line_art)

    sheet_id = entry["id"]
    SHEETS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = SHEETS_DIR / f"{sheet_id}.svg"
    out_path.write_text(svg_text, "utf-8")

    artist = meta.get("artist") or "Pokémon TCG Illustrator"
    return {
        "id": sheet_id,
        "title": entry["title"],
        "category": entry.get("category", "pokemon-cards"),
        "difficulty": entry.get("difficulty", "medium"),
        "svgUrl": f"/sheets/{sheet_id}.svg",
        "suggestedColors": suggested_colors,
        "sourceName": f"Pokémon TCG Card ({card_id})",
        "author": f"{artist} / The Pokémon Company",
        "license": "Fan / Non-Commercial",
        "licenseUrl": "https://github.com/PokemonTCG/pokemon-tcg-data",
        "sourceUrl": image_url,
        "adapted": True,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Vectorize Pokemon TCG cards into SVG coloring sheets")
    parser.add_argument("--card", help="Single Pokemon TCG card ID (e.g. sv8pt5-25)")
    parser.add_argument("--file", help="Local image path to vectorize")
    parser.add_argument("--id", help="Output sheet ID (used with --card or --file)")
    parser.add_argument("--title", help="Display title (used with --card or --file)")
    parser.add_argument("--crop", default=None, help="Crop preset: wotc, swsh, sv, fullart, none, or l,t,r,b")
    parser.add_argument("--detail", default="balanced", choices=["clean", "balanced", "detailed"])
    args = parser.parse_args()

    if args.file:
        img = Image.open(args.file).convert("RGB")
        left, top, right, bottom = CROP_PRESETS.get(args.crop or "none", CROP_PRESETS["none"])
        w, h = img.size
        art = img.crop((int(w * left), int(h * top), int(w * right), int(h * bottom)))
        rgb = np.array(art)
        palette = extract_hero_palette(rgb)
        lines = extract_coloring_line_art(rgb, detail=args.detail)
        svg = vectorize_line_art_to_svg(lines)
        out_id = args.id or Path(args.file).stem
        out_path = SHEETS_DIR / f"{out_id}.svg"
        out_path.write_text(svg, "utf-8")
        print(f"Wrote {out_path} ({len(svg)} bytes), palette={palette[:6]}")
        return

    if args.card:
        entry = {
            "id": args.id or f"card-{args.card}",
            "cardId": args.card,
            "title": args.title or args.card,
            "crop": args.crop,
            "detail": args.detail,
        }
        result = process_card_entry(entry)
        print(json.dumps(result, indent=2))
        return

    if not CARD_CONFIG_PATH.exists():
        raise FileNotFoundError(f"Missing {CARD_CONFIG_PATH}")

    config_entries = json.loads(CARD_CONFIG_PATH.read_text("utf-8"))
    print(f"Vectorizing {len(config_entries)} Pokemon cards in parallel...")

    def run_one(entry: dict[str, Any]) -> dict[str, Any]:
        res = process_card_entry(entry)
        print(f"  Done: {entry['cardId']:12} -> {entry['id']} ({entry['title']})")
        return res

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(run_one, config_entries))

    CARD_MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    CARD_MANIFEST_PATH.write_text(json.dumps(results, indent=2) + "\n", "utf-8")
    print(f"Done! Vectorized {len(results)} Pokemon card sheets into {CARD_MANIFEST_PATH}")


if __name__ == "__main__":
    main()
