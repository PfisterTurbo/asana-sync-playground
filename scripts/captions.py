#!/usr/bin/env python3
"""Draws the caption bars and the title card for `npm run video` (Pillow).

This ffmpeg build has no text filter (drawtext), so captions are PNG images
that ffmpeg stacks under the video. Usage: captions.py jobs.json
Each job: {"out": path, "kind": "bar" | "title", ...}
  bar:   width, height, step ("Step 2 of 7" or ""), text, speed (1 = normal)
  title: width, height, title, subtitle, footer
"""
import json
import sys

from PIL import Image, ImageDraw, ImageFont

AVENIR = '/System/Library/Fonts/Avenir Next.ttc'  # 0 Bold, 2 Demi Bold, 5 Medium, 7 Regular
SYMBOLS = '/System/Library/Fonts/Supplemental/Arial Unicode.ttf'  # has the arrows Avenir lacks
FALLBACK_CHARS = set('↔→←↗✓')

BG = (13, 17, 23)
CORAL = (240, 106, 106)
WHITE = (240, 246, 252)
GRAY = (139, 148, 158)


def font(size, weight=5):
    return ImageFont.truetype(AVENIR, size, index=weight)


def runs(text):
    """Split text into (chunk, use_fallback) runs."""
    out = []
    for ch in text:
        fb = ch in FALLBACK_CHARS
        if out and out[-1][1] == fb:
            out[-1][0] += ch
        else:
            out.append([ch, fb])
    return out


def text_width(text, f, sym):
    return sum((sym if fb else f).getlength(chunk) for chunk, fb in runs(text))


def draw_text(d, xy, text, f, sym, fill):
    """Draw text on a baseline at xy (left, baseline), switching to the symbol font for arrows."""
    x, y = xy
    for chunk, fb in runs(text):
        g = sym if fb else f
        d.text((x, y), chunk, font=g, fill=fill, anchor='ls')
        x += g.getlength(chunk)
    return x


def fit(text, max_w, size, weight):
    while size > 18:
        f, sym = font(size, weight), ImageFont.truetype(SYMBOLS, int(size * 1.1))
        if text_width(text, f, sym) <= max_w:
            return f, sym
        size -= 2
    return font(size, weight), ImageFont.truetype(SYMBOLS, size)


def fast_forward_icon(d, x, cy, h, fill):
    w = h * 0.62
    for i in range(2):
        x0 = x + i * w * 0.9
        d.polygon([(x0, cy - h / 2), (x0 + w, cy), (x0, cy + h / 2)], fill=fill)
    return x + w * 1.9


def bar(job):
    W, H = job['width'], job['height']
    img = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 3], fill=CORAL)
    pad = int(H * 0.30)
    x = pad
    base = int(H * 0.64)

    step = job.get('step') or ''
    if step:
        sf = font(int(H * 0.27), 0)
        tw = sf.getlength(step)
        ph = int(H * 0.46)
        top = (H - ph) // 2 + 2
        d.rounded_rectangle([x, top, x + tw + 2 * int(H * 0.14), top + ph], radius=ph // 2, fill=CORAL)
        d.text((x + int(H * 0.14), top + ph // 2 + 1), step, font=sf, fill=(255, 255, 255), anchor='lm')
        x += tw + 2 * int(H * 0.14) + int(H * 0.22)

    right = W - pad
    speed = job.get('speed', 1)
    if speed and speed > 1.01:
        label = f'{speed:g}×'
        lf = font(int(H * 0.27), 2)
        lw = lf.getlength(label)
        bw = int(H * 0.34) + lw + int(H * 0.36)
        bh = int(H * 0.46)
        top = (H - bh) // 2 + 2
        d.rounded_rectangle([right - bw, top, right, top + bh], radius=bh // 2, outline=GRAY, width=2)
        ix = fast_forward_icon(d, right - bw + int(H * 0.15), top + bh / 2, bh * 0.42, GRAY)
        d.text((ix + int(H * 0.05), top + bh / 2 + 1), label, font=lf, fill=GRAY, anchor='lm')
        right -= bw + int(H * 0.25)

    f, sym = fit(job['text'], right - x, int(H * 0.33), 2)
    draw_text(d, (x, base), job['text'], f, sym, WHITE)
    img.save(job['out'])


def title(job):
    W, H = job['width'], job['height']
    img = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(img)
    f, sym = fit(job['title'], W * 0.85, int(H * 0.085), 0)
    w = text_width(job['title'], f, sym)
    draw_text(d, ((W - w) / 2, H * 0.47), job['title'], f, sym, WHITE)
    d.rectangle([(W - 160) / 2, H * 0.47 + 52, (W + 160) / 2, H * 0.47 + 58], fill=CORAL)
    if job.get('subtitle'):
        f2, sym2 = fit(job['subtitle'], W * 0.85, int(H * 0.034), 5)
        w2 = text_width(job['subtitle'], f2, sym2)
        draw_text(d, ((W - w2) / 2, H * 0.47 + 110), job['subtitle'], f2, sym2, GRAY)
    if job.get('footer'):
        f3, sym3 = fit(job['footer'], W * 0.85, int(H * 0.024), 7)
        w3 = text_width(job['footer'], f3, sym3)
        draw_text(d, ((W - w3) / 2, H * 0.92), job['footer'], f3, sym3, GRAY)
    img.save(job['out'])


if __name__ == '__main__':
    for job in json.load(open(sys.argv[1])):
        (bar if job['kind'] == 'bar' else title)(job)
