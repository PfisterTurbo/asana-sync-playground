# Captures several windows (by id) about twice a second until the stop file exists. Files: <epoch ms>_<n>.jpg
import os, subprocess, sys, time
outdir, stop, wids = sys.argv[1], sys.argv[2], sys.argv[3:]
os.makedirs(outdir, exist_ok=True)
while not os.path.exists(stop):
    t = int(time.time() * 1000)
    for n, wid in enumerate(wids):
        subprocess.run(['screencapture', '-x', '-o', '-t', 'jpg', f'-l{wid}', os.path.join(outdir, f'{t}_{n}.jpg')])
    time.sleep(max(0, 0.5 - (time.time() * 1000 - t) / 1000))
