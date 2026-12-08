#!/usr/bin/env python3
"""Draw Speak Friend PWA icons with PIL (no AI image, no trademarked logo).

Design: brand blue (#2563eb) rounded square, white speech bubble with a
smiling face inside. Simple shapes stay readable at small sizes.
Outputs (into prototype/icons/):
  icon-192.png, icon-512.png        rounded-square on transparent bg
  icon-maskable-512.png             full-bleed blue, art inside safe zone
  apple-touch-icon.png (180x180)    full square blue (iOS needs no transparency)
"""
import math
from PIL import Image, ImageDraw

BLUE = (37, 99, 235, 255)
WHITE = (255, 255, 255, 255)
OUT = "/home/hatch/workspace/spoken-english-app/prototype/icons"


def draw_bubble(d, s, cx, cy, w, h, r):
    """White speech bubble (rounded rect + tail) centred at (cx, cy)."""
    x0, y0, x1, y1 = cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2
    d.rounded_rectangle([x0, y0, x1, y1], radius=r, fill=WHITE)
    # tail: small triangle at the bottom-left of the bubble
    tx = cx - w * 0.22
    d.polygon([(tx, y1 - 2), (tx + w * 0.16, y1 - 2), (tx - w * 0.02, y1 + h * 0.28)], fill=WHITE)


def draw_face(d, s, cx, cy, w, h):
    """Two eyes + smile inside the bubble, in brand blue."""
    eye_r = w * 0.055
    eye_y = cy - h * 0.08
    for dx in (-w * 0.16, w * 0.16):
        d.ellipse([cx + dx - eye_r, eye_y - eye_r, cx + dx + eye_r, eye_y + eye_r], fill=BLUE)
    # smile: arc, open upward
    sw, sh = w * 0.42, h * 0.34
    d.arc([cx - sw / 2, cy - h * 0.02, cx + sw / 2, cy - h * 0.02 + sh],
          start=15, end=165, fill=BLUE, width=max(3, int(s * 0.028)))


def make_icon(size, kind):
    """kind: 'rounded' | 'maskable' | 'apple'"""
    SS = 4  # supersample for smooth edges
    S = size * SS
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if kind == "rounded":
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=BLUE)
        bw, bh = S * 0.62, S * 0.50
        draw_bubble(d, S, S / 2, S * 0.46, bw, bh, bh * 0.24)
        draw_face(d, S, S / 2, S * 0.46, bw, bh)
    elif kind == "maskable":
        d.rectangle([0, 0, S - 1, S - 1], fill=BLUE)
        # safe zone: keep art inside the central 80% circle
        bw, bh = S * 0.52, S * 0.42
        draw_bubble(d, S, S / 2, S * 0.48, bw, bh, bh * 0.24)
        draw_face(d, S, S / 2, S * 0.48, bw, bh)
    else:  # apple: full square, no transparency
        d.rectangle([0, 0, S - 1, S - 1], fill=BLUE)
        bw, bh = S * 0.62, S * 0.50
        draw_bubble(d, S, S / 2, S * 0.46, bw, bh, bh * 0.24)
        draw_face(d, S, S / 2, S * 0.46, bw, bh)
    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    import os
    os.makedirs(OUT, exist_ok=True)
    jobs = [
        ("icon-192.png", 192, "rounded"),
        ("icon-512.png", 512, "rounded"),
        ("icon-maskable-512.png", 512, "maskable"),
        ("apple-touch-icon.png", 180, "apple"),
    ]
    for name, size, kind in jobs:
        img = make_icon(size, kind)
        p = os.path.join(OUT, name)
        img.save(p, optimize=True)
        print(name, img.size, os.path.getsize(p), "bytes")
