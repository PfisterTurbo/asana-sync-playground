#!/usr/bin/env python3
"""Builds the short side-by-side demo: GitHub window (left) and Asana window (right).

Input: a folder of window captures named <epoch ms>_0.jpg (GitHub) and <epoch ms>_1.jpg (Asana),
taken by demo/raw2/capture2.py. Usage: split_video.py <frames dir> <out.mp4>
"""
import os, subprocess, sys
from PIL import Image, ImageChops, ImageDraw, ImageStat
sys.path.insert(0, os.path.dirname(__file__))
import captions as C

SRC, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
WORK = os.path.join(SRC, '_work'); os.makedirs(WORK, exist_ok=True)
W, H, BAR, TOP, GAP = 1920, 1080, 120, 64, 16
PW = (W - 3 * GAP) // 2  # pane width

times = sorted({int(f[:13]) for f in os.listdir(SRC) if f.endswith('_0.jpg')})

def content(path):
    """Window capture without the title bar and Chrome's 'started debugging' bar; URL bar kept."""
    im = Image.open(path).convert('RGB')
    g = im.convert('L')
    y = 136
    while y < 300 and all(55 <= g.getpixel((x, y)) <= 65 for x in (40, 1690)):
        y += 1
    url = im.crop((0, 56, 1728, 136))
    body = im.crop((0, y, 1728, y + 1544))
    out = Image.new('RGB', (1728, 80 + 1544)); out.paste(url, (0, 0)); out.paste(body, (0, 80))
    return out.resize((PW, round(1624 * PW / 1728)), Image.LANCZOS)

def label(d, cx, text, sub, active):
    f, fs = C.font(30, 0), C.font(24, 5)
    w = f.getlength(text) + 14 + fs.getlength(sub)
    x = cx - w / 2
    d.text((x, 44), text, font=f, fill=C.CORAL if active else C.WHITE, anchor='ls')
    d.text((x + f.getlength(text) + 14, 44), sub, font=fs, fill=C.GRAY, anchor='ls')

bar_cache = {}
def bar_img(step, text, speed):
    key = (step, text, speed)
    if key not in bar_cache:
        p = os.path.join(WORK, f'bar{len(bar_cache)}.png')
        C.bar({'out': p, 'width': W, 'height': BAR, 'step': step, 'text': text, 'speed': speed})
        bar_cache[key] = Image.open(p).convert('RGB')
    return bar_cache[key]

def frame(t, step, text, speed, active, n):
    img = Image.new('RGB', (W, H), C.BG)
    d = ImageDraw.Draw(img)
    for k, (name, sub) in enumerate([('GitHub', 'a developer makes a change'), ('Asana', 'nobody touches it')]):
        x = GAP + k * (PW + GAP)
        pane = content(os.path.join(SRC, f'{t}_{k}.jpg'))
        img.paste(pane, (x, TOP))
        label(d, x + PW / 2, name, sub, active == k)
        if active == k:
            d.rectangle([x - 5, TOP - 5, x + PW + 4, TOP + pane.height + 4], outline=C.CORAL, width=5)
    img.paste(bar_img(step, text, speed), (0, H - BAR))
    p = os.path.join(WORK, f'f{n:05d}.jpg'); img.save(p, quality=90)
    return p

def changed_at(k, a, b, box):
    """First capture time in [a, b) where window k changes inside box (fractions of the pane)."""
    prev = None
    for t in times:
        if not a <= t < b: continue
        im = content(os.path.join(SRC, f'{t}_{k}.jpg'))
        x0, y0, x1, y1 = [round(v * s) for v, s in zip(box, (im.width, im.height) * 2)]
        im = im.crop((x0, y0, x1, y1)).convert('L')
        if prev is not None and ImageStat.Stat(ImageChops.difference(im, prev)).mean[0] > 1.5: return t
        prev = im
    return None

A = lambda s: 1797003728134 + int(s * 1000)  # seconds into the capture → epoch ms
t_pass = changed_at(1, A(32), A(80), (0.15, 0.30, 0.6, 0.50)) or A(45)
t_done = changed_at(1, A(110), A(130), (0.0, 0.0, 1.0, 0.5)) or A(124)
print('tests passing at', (t_pass - A(0)) / 1000, 's; done at', (t_done - A(0)) / 1000, 's')

GH, AS = 0, 1
segs = [  # start, end, speed, step label, caption, highlighted pane
    (A(1), A(14), 1, 'On GitHub', 'A developer opens a pull request for the task “Add Excel export”', GH),
    (A(14), A(23.5), 6, 'Waiting', 'The GitHub Action runs (about 15 seconds). Nobody touches Asana', None),
    (A(23.5), A(30), 1, 'In Asana', 'Asana updates by itself → moved to In review, PR status, PR link, Tests: Running', AS),
    (A(30), t_pass - 1500, 6, 'Waiting', 'The automatic tests run on GitHub', None),
    (t_pass - 1500, t_pass + 3500, 1, 'In Asana', 'Tests pass on GitHub → Asana shows Tests: Passing', AS),
    (t_pass + 3500, A(86.5), 8, 'Later', 'Later, the pull request is approved', None),
    (A(86.5), A(100), 1, 'On GitHub', 'The developer merges the pull request', GH),
    (A(100), t_done - 1500, 6, 'Waiting', 'The GitHub Action runs. Still nobody touches Asana', None),
    (t_done - 1500, t_done + 6000, 1, 'In Asana', 'Asana updates by itself → moved to Done, marked complete, PR status: Merged', AS),
    (t_done + 6000, A(141), 8, 'In Asana', '…and a comment in Asana links back to the merged pull request', AS),
    (A(141), A(149.2), 1, 'In Asana', '…and a comment in Asana links back to the merged pull request', AS),
]

title = os.path.join(WORK, 'title.png')
C.title({'out': title, 'width': W, 'height': H, 'title': 'Asana ↔ GitHub sync',
         'subtitle': 'Change something on GitHub → the Asana task updates itself',
         'footer': 'Real recording · GitHub on the left, Asana on the right'})
title_jpg = title[:-4] + '.jpg'; Image.open(title).convert('RGB').save(title_jpg, quality=95)
lines = [f"file '{title_jpg}'", 'duration 3.5']
n = 0; total = 3.5
for a, b, speed, step, text, active in segs:
    ts = [t for t in times if a <= t < b]
    for i, t in enumerate(ts):
        nxt = ts[i + 1] if i + 1 < len(ts) else b
        dur = (nxt - t) / 1000 / speed
        lines += [f"file '{frame(t, step, text, speed, active, n)}'", f'duration {dur:.4f}']
        n += 1; total += dur
lines.append(lines[-2])
lst = os.path.join(WORK, 'list.txt'); open(lst, 'w').write('\n'.join(lines) + '\n')
print(f'{n} frames, about {total:.1f} s')
subprocess.run(['ffmpeg', '-y', '-v', 'error', '-xerror', '-f', 'concat', '-safe', '0', '-i', lst,
                '-vf', 'fps=30,fade=t=in:st=0:d=0.6,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow',
                '-crf', '22', '-movflags', '+faststart', OUT], check=True)
