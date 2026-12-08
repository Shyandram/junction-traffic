#!/usr/bin/env python3
"""Copy the screenshots that docs/studio-guide.md shows into docs/studio-guide/, keeping each file a few hundred KB at most.

  python3 scripts/demo-manim/export-guide-shots.py <shots dir from capture.mjs> docs/studio-guide
"""
import sys
from pathlib import Path

from PIL import Image

NAMES = ["01-home", "05-sheet", "06-preview", "07-traffic-form", "09-replay", "10-inspector", "16-region-box",
         "20-builder-empty", "23-builder-ready", "27-lab-results"]
LIMIT = 330 * 1024


def main(source, target):
    target = Path(target)
    target.mkdir(parents=True, exist_ok=True)
    for name in NAMES:
        image = Image.open(Path(source) / f"{name}.png").convert("RGB")
        out = target / f"{name}.png"
        image.save(out, optimize=True)
        colors = 256
        while out.stat().st_size > LIMIT and colors >= 32:
            image.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(out, optimize=True)
            colors //= 2
        print(f"{name}: {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main(*sys.argv[1:3])
