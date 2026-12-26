#!/usr/bin/env python3
"""Draws the iPhone app's icon from docs/brand/app-icon.svg, the Mac icon's drawing.

iOS rounds the corners itself and wants the square filled to its edges with no transparency, so the Mac's rounded tile
(824 inset 100) is scaled up to the whole canvas. The PNG is committed (App/Assets.xcassets/AppIcon.appiconset), so a
build needs nothing for it: run this only after the drawing changes. Needs Google Chrome or Chromium, for the SVG's
filters, and Pillow, to drop the alpha channel.

  iosapp/make-icon.py [chrome]
"""
import pathlib, shutil, subprocess, sys, tempfile
from PIL import Image

root = pathlib.Path(__file__).resolve().parent.parent
svg = (root / "docs/brand/app-icon.svg").read_text()
tile = '<rect x="100" y="100" width="824" height="824" rx="185"/>'
assert svg.count(tile) == 1, "the tile in app-icon.svg changed: update this script"
svg = svg.replace(tile, '<rect x="100" y="100" width="824" height="824"/>')
svg = svg.replace('viewBox="0 0 1024 1024" width="1024" height="1024"', 'viewBox="100 100 824 824" width="1024" height="1024"')

chrome = sys.argv[1] if len(sys.argv) > 1 else next(
    c for c in ("google-chrome", "chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") if shutil.which(c))
out = root / "iosapp/App/Assets.xcassets/AppIcon.appiconset/icon-1024.png"
with tempfile.TemporaryDirectory() as tmp:
    page, shot = pathlib.Path(tmp, "icon.html"), pathlib.Path(tmp, "icon.png")
    page.write_text(f"<!doctype html><style>html,body{{margin:0;background:#2B3148}}svg{{display:block}}</style>{svg}")
    subprocess.run([chrome, "--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--window-size=1024,1024",
                    f"--screenshot={shot}", page.as_uri()], check=True, capture_output=True)
    icon = Image.open(shot).convert("RGB")
    assert icon.size == (1024, 1024), icon.size
    icon.save(out, optimize=True)
print(f"wrote {out}")
