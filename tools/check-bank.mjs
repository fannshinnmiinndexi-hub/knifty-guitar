// Check a built bank against its own bank.json.
//
//   node tools/check-bank.mjs bank/steel
//
// Decodes every file and confirms: it exists, peaks near -1 dBFS, the pluck sits
// where bank.json says, the pitch after correction is in tune, and every string
// and fret has a recording to play. Prints the levelled loudness as a grid.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { db, decode, rms, peakOf, noteName } from './audio.mjs';

const dir = process.argv[2];
if (!dir || !existsSync(path.join(dir, 'bank.json'))) { console.error('usage: node tools/check-bank.mjs <bank folder>'); process.exit(1); }
const bank = JSON.parse(readFileSync(path.join(dir, 'bank.json'), 'utf8'));
const SR = bank.sampleRate;

// pitch of the file, measured again on its own, against where bank.json says it is
function cents(full, at, midi, fix) {
  const fe = 440 * 2 ** ((midi - 69) / 12) * 2 ** (fix / 1200);   // where the file should be before correction
  const per = SR / fe, k = Math.max(1, Math.round(500 / per)), N = 12000;
  if (at + N + per * k * 1.1 > full.length) return NaN;
  // the first four or so partials only: the high partials of a bright wound string run sharp
  const from = Math.max(0, at - 2400), start = at - from;
  const x = Float64Array.from(full.subarray(from, at + N + Math.ceil(per * k * 1.1) + 4));
  const w = 2 * Math.PI * Math.min(4.5 * fe, 0.4 * SR) / SR, cw = Math.cos(w), sw = Math.sin(w);
  for (const q of [0.541, 1.307]) {
    const al = sw / (2 * q), a0 = 1 + al, b1 = (1 - cw) / a0, b0 = b1 / 2, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i], o = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o; }
  }
  const lo = Math.floor(per * k * 2 ** (-40 / 1200)), hi = Math.ceil(per * k * 2 ** (40 / 1200));
  const v = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) { let s = 0; for (let i = 0; i < N; i++) s += x[start + i] * x[start + i + lag]; v.push(s); }
  let bi = 1; for (let i = 1; i < v.length - 1; i++) if (v[i] > v[bi]) bi = i;
  const d = (v[bi - 1] - v[bi + 1]) / (2 * (v[bi - 1] - 2 * v[bi] + v[bi + 1])) || 0;
  return 1200 * Math.log2(SR * k / (lo - 1 + bi + d) / fe);
}

let bad = 0;
const residual = [], rise = [], pre = [], levels = [];
for (const smp of bank.samples) {
  const x = decode(path.join(dir, smp.f));
  const pk = peakOf(x);
  const on = Math.round(smp.on * SR);
  const before = db(rms(x, on - 0.012 * SR, on - 0.004 * SR));
  const after = db(rms(x, on + 0.002 * SR, on + 0.010 * SR));
  const lvl = 0.5 * (db(rms(x, on, on + 0.08 * SR)) + db(rms(x, on + 0.08 * SR, on + 0.5 * SR))) + db(smp.g);
  const c = cents(x, on + Math.floor(0.12 * SR), smp.n, smp.c);
  residual.push(c); rise.push(after - before); pre.push(smp.on * 1000); levels.push(lvl);
  const problems = [];
  if (Math.abs(db(pk) + 1) > 0.6) problems.push(`peak ${db(pk).toFixed(1)} dB`);
  if (Math.abs(x.length / SR - smp.len) > 0.02) problems.push(`length ${x.length / SR} vs ${smp.len}`);
  if (smp.on > 0.012 && after - before < 6) problems.push(`weak pluck: only ${(after - before).toFixed(1)} dB rise at "on"`);
  if (Math.abs(c) > 6) problems.push(`pitch still ${c.toFixed(1)} cents off after correction`);
  if (Math.abs(lvl - smp.l) > 1) problems.push(`level ${lvl.toFixed(1)} dB, bank.json says ${smp.l}`);
  if (problems.length) { bad++; console.log(`${smp.f} (${noteName(smp.n)}): ${problems.join('; ')}`); }
}

// every string and fret must have something to play, in every layer, and nothing re-pitched far
let holes = 0, borrowed = 0, far = 0;
for (const [s, str] of bank.strings.entries()) {
  for (const [fret, layers] of str.frets.entries()) {
    for (const [k, takes] of layers.entries()) {
      if (!takes.length) { holes++; console.log(`hole: string ${6 - s} fret ${fret} layer ${bank.layers[k]}`); continue; }
      const shift = Math.max(...takes.map(i => Math.abs(str.open + fret - bank.samples[i].n)));
      if (shift) borrowed++;
      if (shift > 2) { far++; console.log(`string ${6 - s} fret ${fret} layer ${bank.layers[k]}: re-pitched by ${shift} semitones`); }
    }
  }
}

const srt = a => [...a].filter(Number.isFinite).sort((p, q) => p - q);
const q = (a, p) => { const s = srt(a); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
console.log(`\n${bank.name}${bank.variant ? ' (' + bank.variant + ')' : ''}: ${bank.samples.length} recordings checked, ${bad} with something to look at`);
console.log(`places on the neck: ${holes} empty, ${borrowed} played by a re-pitched neighbour, ${far} re-pitched by more than 2 semitones`);
console.log(`pitch after correction, cents: 5% ${q(residual, 0.05).toFixed(1)}  median ${q(residual, 0.5).toFixed(1)}  95% ${q(residual, 0.95).toFixed(1)}`);
console.log(`rise across the pluck, dB: 5% ${q(rise, 0.05).toFixed(1)}  median ${q(rise, 0.5).toFixed(1)}`);
console.log(`pick noise kept before the pluck, ms: min ${q(pre, 0).toFixed(1)}  median ${q(pre, 0.5).toFixed(1)}`);

const cell = v => (v === undefined ? '   .' : v.toFixed(0).padStart(4));
if (bank.perString) {
  console.log(`\nlevel after correction, dB (rows: fret, columns: string x ${bank.layers.join('/')})`);
  for (let f = 0; f < bank.strings[0].frets.length; f++) {
    let line = String(f).padStart(2) + ' ';
    for (let s = 0; s < 6; s++) {
      for (let k = 0; k < bank.layers.length; k++) line += cell(levels[bank.samples.findIndex(m => m.s === s && m.fr === f && m.v === k)]);
      line += ' |';
    }
    console.log(line);
  }
} else {
  console.log(`\nlevel after correction, dB (rows: note, columns: ${bank.layers.join('/')}, each with its takes)`);
  for (const n of [...new Set(bank.samples.map(m => m.n))].sort((a, b) => a - b)) {
    let line = noteName(n).padEnd(4);
    for (let k = 0; k < bank.layers.length; k++) {
      bank.samples.forEach((m, i) => { if (m.n === n && m.v === k) line += cell(levels[i]); });
      line += ' |';
    }
    console.log(line);
  }
}
process.exit(bad || holes ? 1 : 0);
