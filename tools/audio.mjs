// Measuring and file handling shared by the bank tools. Needs ffmpeg on PATH.

import { spawnSync } from 'node:child_process';

export const SR = 48000;
export const db = v => 20 * Math.log10(v + 1e-12);
export const lin = d => 10 ** (d / 20);

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// 'Cs3', 'C#3', 'Db3', 'db3': middle C is C4 = 60
export function midiOf(name) {
  const m = /^([A-Ga-g])(s|#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`not a note name: ${name}`);
  return NOTE[m[1].toUpperCase()] + (m[2] === 'b' ? -1 : m[2] ? 1 : 0) + 12 * (Number(m[3]) + 1);
}
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const noteName = midi => NAMES[midi % 12] + (Math.floor(midi / 12) - 1);

// A file as mono samples at SR.
export function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'],
    { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg decode failed for ${file}: ${r.stderr}`);
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

export function encode(samples, file, codec = 'flac') {
  const buf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const out = codec === 'opus'
    ? ['-c:a', 'libopus', '-b:a', '112k', '-vbr', 'on', '-application', 'audio']
    : ['-af', 'aresample=osf=s16:dither_method=triangular', '-c:a', 'flac', '-compression_level', '8'];
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SR), '-ac', '1', '-i', '-', ...out, file],
    { input: buf, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg encode failed for ${file}: ${r.stderr}`);
}

// RMS of x over [a, b) in samples
export function rms(x, a, b) {
  a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
}

export function peakOf(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return p;
}

export function median(a) {
  const s = [...a].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// The pluck is the first moment the energy comes within `depth` dB of its maximum.
// Pick noise before it is quieter than that; a source file cut right at the
// pluck (a few are) gives 0.
export function findOnset(x, depth = 10) {
  const hop = 24, win = 144;                       // 0.5 ms hop, 3 ms window
  const span = Math.min(x.length, Math.floor(0.4 * SR));
  const n = Math.floor((span - win) / hop);
  const e = new Float64Array(n);
  let emax = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < win; j++) { const v = x[i * hop + j]; s += v * v; }
    e[i] = s / win;
    if (e[i] > emax) emax = e[i];
  }
  let at = 0;
  while (at < n && e[at] < 10 ** (-depth / 10) * emax) at++;
  return Math.max(0, at * hop + win - 72);         // the window's leading edge, less 1.5 ms
}

// Fundamental by autocorrelation at a multiple of the expected period,
// so that high notes are measured as finely as low ones. The search covers
// 60 cents either side of `centre` (cents sharp of equal temperament).
export function measurePitch(x, start, midi, centre = 0) {
  const fe = 440 * 2 ** ((midi - 69) / 12);
  const per = SR / fe;
  const k = Math.max(1, Math.round(700 / per));
  // listen only while the note is well above the noise: stop 20 dB under its start
  const ref = rms(x, start, start + 1920);
  let stop = start;
  while (stop + 1920 < x.length && rms(x, stop, stop + 1920) > ref * 0.1) stop += 960;
  const room = x.length - start - Math.ceil(per * k * 1.1) - 2;
  const N = Math.min(32768, room, Math.max(6000, stop - start));
  if (N < 4096) return { cents: 0, r: 0 };
  const lo = Math.floor(per * k * 2 ** (-(60 + centre) / 1200)), hi = Math.ceil(per * k * 2 ** ((60 - centre) / 1200));
  const ac = lag => { let s = 0; for (let i = 0; i < N; i++) s += x[start + i] * x[start + i + lag]; return s; };
  const vals = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) vals.push(ac(lag));
  let bi = 1;
  for (let i = 1; i < vals.length - 1; i++) if (vals[i] > vals[bi]) bi = i;
  const a = vals[bi - 1], b = vals[bi], c = vals[bi + 1];
  const den = a - 2 * b + c;
  const frac = den ? (a - c) / (2 * den) : 0;
  const lag = lo - 1 + bi + frac;
  const f = SR * k / lag;
  let e0 = 0, e1 = 0;
  const L = Math.round(lag);
  for (let i = 0; i < N; i++) { e0 += x[start + i] ** 2; e1 += x[start + i + L] ** 2; }
  return { cents: 1200 * Math.log2(f / fe), r: b / Math.sqrt(e0 * e1 + 1e-30), edge: bi <= 1 || bi >= vals.length - 2 };
}

// Steep high-pass (8th-order Butterworth), for rumble under a note's fundamental.
// Returns a new array; [from, to) limits the part that is filtered and returned.
export function highpass(x, fc, from = 0, to = x.length) {
  const y = new Float64Array(to - from);
  for (let i = 0; i < y.length; i++) y[i] = x[from + i];
  const w = 2 * Math.PI * fc / SR, cw = Math.cos(w), sw = Math.sin(w);
  for (let k = 0; k < 4; k++) {
    const q = 1 / (2 * Math.cos(Math.PI * (2 * k + 1) / 16));
    const al = sw / (2 * q), a0 = 1 + al;
    const b0 = (1 + cw) / 2 / a0, b1 = -(1 + cw) / a0, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = y[i], o = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o;
    }
  }
  return Float32Array.from(y);
}

// Loudness in dB of consecutive frames of `hop` samples.
export function frames(x, hop, from = 0, to = x.length) {
  const n = Math.max(0, Math.floor((to - from) / hop));
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < hop; j++) { const v = x[from + i * hop + j]; s += v * v; }
    e[i] = 10 * Math.log10(s / hop + 1e-12);
  }
  return e;
}

// Which note is sounding at `start`, among lo..hi (MIDI)? For each candidate the
// signal is compared with itself one period later; the true note matches best.
// Looks 45 cents either side of `centre` (how sharp the instrument is tuned).
export function identifyNote(x, start, lo, hi, centre = 0) {
  let best = { midi: -1, r: -1, cents: 0 }, bestScore = -Infinity;
  for (let midi = lo; midi <= hi; midi++) {
    const per = SR / (440 * 2 ** ((midi - 69) / 12));
    const N = Math.min(Math.max(4096, Math.ceil(per * 16)), x.length - start - Math.ceil(per * 1.04) - 2);
    if (N < 1024) continue;
    let e0 = 0;
    for (let i = 0; i < N; i++) e0 += x[start + i] ** 2;
    for (let lag = Math.floor(per * 2 ** (-(45 + centre) / 1200)); lag <= Math.ceil(per * 2 ** ((45 - centre) / 1200)); lag++) {
      let s = 0, e1 = 0;
      for (let i = 0; i < N; i++) { s += x[start + i] * x[start + i + lag]; e1 += x[start + i + lag] ** 2; }
      const r = s / Math.sqrt(e0 * e1 + 1e-30);
      // a high note has few whole-sample lags, and two neighbours can claim the same one: the nearer in tune wins
      const cents = 1200 * Math.log2(per / lag), score = r - 1e-4 * Math.abs(cents - centre);
      if (score > bestScore) { bestScore = score; best = { midi, r, cents }; }
    }
  }
  return best;
}
