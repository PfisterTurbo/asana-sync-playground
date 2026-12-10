#!/usr/bin/env node
// Turns the raw screen recording of `npm run demo` into the finished video.
//
//   npm run video -- "<recording.mov>" [--offset <seconds>] [--start <time>] [--crop x,y,w,h] [--check] [--no-open]
//
// It reads demo/timeline.json (written by the demo) to know what happened when:
//   * waits for GitHub Actions are sped up 4–8× (chosen so the video stays under 2 minutes),
//   * the moments when Asana changes, the drag in step 1 and each step's result play at normal speed,
//   * every frame gets a caption bar (step + what is happening, plus a "⏩ 8×" badge when sped up),
//   * a 3-second title card goes first.
// Output: demo/asana-github-sync-demo.mp4 (H.264, 1920×1080, 30 fps, no sound, under 25 MB).
//
// The recording's start time comes from its file name ("Screen Recording 2026-12-10 at 2.15.03 PM.mov"),
// or else from its metadata. If the captions look early or late, fix it with --offset
// (positive = the recording really started later than that). --check only saves a few
// frames to demo/work/ so the timing can be checked.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const W = 1920;
const H = 1080;
const BAR = 120;
const FPS = 30;
const TITLE_SECONDS = 3;
const TARGET_SECONDS = 115; // stay under 2 minutes with room to spare
const MAX_BYTES = 25 * 1024 * 1024;
const MIN_SPEED = 4;
const MAX_SPEED = 8;

// ---------- arguments ----------
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const offset = Number(flag('--offset') ?? 0);
const startArg = flag('--start');
const timelineArg = flag('--timeline');
const outArg = flag('--out');
const crop = flag('--crop'); // x,y,w,h in recording pixels, e.g. to cut browser toolbars
const checkOnly = argv.includes('--check');
const noOpen = argv.includes('--no-open');
const recording = argv.find((a) => !a.startsWith('--'));
if (!recording || !existsSync(recording)) {
  console.error('Usage: npm run video -- "<path to the screen recording>" [--offset <seconds>] [--check]');
  process.exit(1);
}

const DEMO = path.join(ROOT, 'demo');
const WORKDIR = path.join(DEMO, 'work');
rmSync(WORKDIR, { recursive: true, force: true });
mkdirSync(WORKDIR, { recursive: true });
const OUT = outArg ?? path.join(DEMO, 'asana-github-sync-demo.mp4');
const timeline = JSON.parse(readFileSync(timelineArg ?? path.join(DEMO, 'timeline.json'), 'utf8'));
const log = (...a) => console.log('·', ...a);

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`${cmd} failed:\n${(r.stderr || '').split('\n').slice(-15).join('\n')}`);
  return r.stdout;
}

// ---------- the recording ----------
const probe = JSON.parse(run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', recording]));
const vstream = probe.streams.find((s) => s.codec_type === 'video');
const duration = Number(probe.format.duration);
log(`recording: ${vstream.width}×${vstream.height}, ${duration.toFixed(1)} s`);

function recordingStart() {
  if (startArg) return /^\d+$/.test(startArg) ? Number(startArg) : Date.parse(startArg);
  const m = path.basename(recording).match(/(\d{4})-(\d{2})-(\d{2}) at (\d{1,2})\.(\d{2})\.(\d{2})[\s ]*(AM|PM)?/i);
  if (m) {
    let h = Number(m[4]);
    if (m[7]) h = (h % 12) + (m[7].toUpperCase() === 'PM' ? 12 : 0);
    return new Date(+m[1], +m[2] - 1, +m[3], h, +m[5], +m[6]).getTime();
  }
  const tag = probe.format.tags?.['com.apple.quicktime.creationdate'] ?? probe.format.tags?.creation_time;
  if (tag) return Date.parse(tag);
  throw new Error('Could not tell when the recording started. Pass --start "2026-12-10T14:15:03".');
}
const recStart = recordingStart() + offset * 1000;
const rel = (t) => (t - recStart) / 1000; // epoch ms → seconds into the recording
log(`recording started at ${new Date(recStart).toLocaleTimeString()}${offset ? ` (offset ${offset}s)` : ''}`);

// ---------- what to keep at normal speed ----------
const ev = timeline.events;
const startEv = ev.find((e) => e.type === 'start');
const endEv = [...ev].reverse().find((e) => e.type === 'end' || e.type === 'error') ?? ev.at(-1);
const clipFrom = Math.max(0, rel(startEv.t) - 0.5);
const clipTo = Math.min(duration, rel(endEv.t) + 1);
if (clipTo - clipFrom < 5) throw new Error(`The timeline doesn't fit the recording (${clipFrom.toFixed(1)}–${clipTo.toFixed(1)} s). Check --offset.`);

function focusIntervals(changeBefore, changeAfter) {
  const iv = [];
  for (const e of ev) {
    if (e.type === 'focus') iv.push([rel(e.start), rel(e.end)]);
    if (e.type === 'change') iv.push([rel(e.t) - changeBefore, rel(e.t) + changeAfter]);
    if (e.type === 'pause') iv.push([Math.max(rel(e.start), rel(e.end) - 8), rel(e.end) + 0.5]); // the drag
  }
  iv.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of iv.map(([a, b]) => [Math.max(a, clipFrom), Math.min(b, clipTo)]).filter(([a, b]) => b > a)) {
    if (merged.length && a <= merged.at(-1)[1] + 0.3) merged.at(-1)[1] = Math.max(merged.at(-1)[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

function plan(changeBefore, changeAfter, focusSpeed) {
  const focus = focusIntervals(changeBefore, changeAfter);
  const N = focus.reduce((s, [a, b]) => s + (b - a), 0) / focusSpeed;
  const Wt = clipTo - clipFrom - focus.reduce((s, [a, b]) => s + (b - a), 0);
  const room = TARGET_SECONDS - TITLE_SECONDS - N;
  const speed = room > 0 ? Math.max(MIN_SPEED, Wt / room) : Infinity;
  return { focus, speed, focusSpeed, total: TITLE_SECONDS + N + Wt / Math.max(speed, MIN_SPEED) };
}
// Try the nicest plan first; only tighten if the video would run over 2 minutes.
let p;
for (const [b, a, fs] of [[1.5, 4, 1], [1, 3, 1], [0.5, 2.5, 1.5], [0.5, 2.5, 2]]) {
  p = plan(b, a, fs);
  if (p.speed <= MAX_SPEED) break;
}
let speed = Math.ceil(p.speed * 2) / 2;
if (speed > MAX_SPEED) log(`warning: the waits need ${speed}× (more than ${MAX_SPEED}×) to stay under 2 minutes`);
speed = Math.max(MIN_SPEED, speed);
log(`waits play at ${speed}×; Asana changes, the drag and step results at ${p.focusSpeed}×`);

// ---------- segments ----------
const captions = ev.filter((e) => e.type === 'caption').map((e) => ({ at: rel(e.t), step: e.step, total: e.total, text: e.text }));
const captionAt = (x) => [...captions].reverse().find((c) => c.at <= x + 0.05) ?? captions[0];
const cuts = new Set([clipFrom, clipTo]);
for (const [a, b] of p.focus) { cuts.add(a); cuts.add(b); }
for (const c of captions) if (c.at > clipFrom && c.at < clipTo) cuts.add(c.at);
const points = [...cuts].sort((a, b) => a - b);
const isFocus = (x) => p.focus.some(([a, b]) => x >= a - 1e-6 && x < b - 1e-6);

const segments = [];
for (let i = 0; i < points.length - 1; i++) {
  const [a, b] = [points[i], points[i + 1]];
  const mid = (a + b) / 2;
  const s = isFocus(mid) ? p.focusSpeed : speed;
  if ((b - a) / s < 2 / FPS) continue; // too short to show
  const c = captionAt(mid);
  const prev = segments.at(-1);
  if (prev && prev.speed === s && prev.caption === c && Math.abs(prev.to - a) < 1e-6) prev.to = b;
  else segments.push({ from: a, to: b, speed: s, caption: c });
}
const total = TITLE_SECONDS + segments.reduce((sum, g) => sum + (g.to - g.from) / g.speed, 0);
log(`${segments.length} segments → about ${total.toFixed(1)} s with the title card`);

// ---------- --check: frames at each caption change ----------
if (checkOnly) {
  for (const [i, c] of captions.entries()) {
    const at = Math.min(Math.max(c.at + 2, 0), duration - 0.1);
    run('ffmpeg', ['-y', '-v', 'error', '-ss', at.toFixed(2), '-i', recording, '-frames:v', '1', '-vf', 'scale=1280:-2', path.join(WORKDIR, `check-${i}.jpg`)]);
    log(`check-${i}.jpg  ${at.toFixed(1)} s  step ${c.step}: ${c.text}`);
  }
  process.exit(0);
}

// ---------- caption images ----------
const jobs = [{
  out: path.join(WORKDIR, 'title.png'), kind: 'title', width: W, height: H,
  title: 'Asana ↔ GitHub sync — demo',
  subtitle: 'A GitHub Action that keeps Asana tasks and GitHub pull requests in step',
  footer: `github.com/${timeline.repo}`,
}];
const capFile = new Map();
for (const g of segments) {
  const key = `${captions.indexOf(g.caption)}@${g.speed}`;
  if (!capFile.has(key)) {
    const out = path.join(WORKDIR, `bar-${capFile.size}.png`);
    capFile.set(key, out);
    jobs.push({ out, kind: 'bar', width: W, height: BAR, step: g.caption.step ? `Step ${g.caption.step} of ${g.caption.total}` : '', text: g.caption.text, speed: g.speed });
  }
  g.bar = capFile.get(key);
}
writeFileSync(path.join(WORKDIR, 'captions.json'), JSON.stringify(jobs, null, 2));
run('python3', [path.join(ROOT, 'scripts', 'captions.py'), path.join(WORKDIR, 'captions.json')]);

// ---------- encode ----------
const x264 = (crf) => ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an'];
const hw = (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-hwaccels'], { encoding: 'utf8' }).includes('videotoolbox'); } catch { return false; } })();

function encodeAll(crf) {
  const parts = [];
  const title = path.join(WORKDIR, 'part-000.mp4');
  run('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-framerate', String(FPS), '-t', String(TITLE_SECONDS), '-i', jobs[0].out,
    '-vf', `fade=t=in:st=0:d=0.4,fade=t=out:st=${TITLE_SECONDS - 0.4}:d=0.4,setsar=1`, ...x264(crf), title]);
  parts.push(title);
  const H2 = H - BAR;
  segments.forEach((g, i) => {
    const out = path.join(WORKDIR, `part-${String(i + 1).padStart(3, '0')}.mp4`);
    const outDur = (g.to - g.from) / g.speed;
    const vf = `[0:v]${crop ? `crop=${crop.split(',')[2]}:${crop.split(',')[3]}:${crop.split(',')[0]}:${crop.split(',')[1]},` : ''}setpts=(PTS-STARTPTS)/${g.speed},fps=${FPS},scale=${W}:${H2}:force_original_aspect_ratio=decrease:flags=lanczos,`
      + `pad=${W}:${H2}:(ow-iw)/2:(oh-ih)/2:color=0x0d1117,setsar=1[v];[1:v]setsar=1[c];[v][c]vstack=inputs=2:shortest=1[o]`;
    run('ffmpeg', ['-y', '-v', 'error', ...(hw ? ['-hwaccel', 'videotoolbox'] : []), '-ss', g.from.toFixed(3), '-t', (g.to - g.from).toFixed(3), '-i', recording,
      '-loop', '1', '-framerate', String(FPS), '-i', g.bar, '-filter_complex', vf, '-map', '[o]', '-t', outDur.toFixed(3), ...x264(crf), out]);
    parts.push(out);
    process.stdout.write(`\r· encoding ${i + 1}/${segments.length}`);
  });
  process.stdout.write('\n');
  const list = path.join(WORKDIR, 'parts.txt');
  writeFileSync(list, parts.map((f) => `file '${f}'`).join('\n') + '\n');
  run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', OUT]);
}

let crf = 23;
encodeAll(crf);
while (statSync(OUT).size > MAX_BYTES && crf < 35) {
  crf += 3;
  log(`${(statSync(OUT).size / 1048576).toFixed(1)} MB is over 25 MB; encoding again at crf ${crf}`);
  encodeAll(crf);
}
const final = JSON.parse(run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', OUT]));
const fv = final.streams.find((s) => s.codec_type === 'video');
log(`done: ${OUT}`);
log(`${fv.codec_name} ${fv.width}×${fv.height}, ${Number(final.format.duration).toFixed(1)} s, ${(statSync(OUT).size / 1048576).toFixed(1)} MB`);
if (!noOpen) spawnSync('open', [OUT]);
