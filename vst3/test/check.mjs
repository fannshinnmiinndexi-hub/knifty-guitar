// Plays the built plugin through offline_host and measures what comes out.
//   node check.mjs <build folder>          (the folder with bin/ and VST3/ in it)
// It measures pitch, level and timing against the bank the plugin read. It cannot tell whether it sounds good.
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode } from '../../tools/audio.mjs';

const build = process.argv[2];
if (!build) { console.error('usage: node check.mjs <build folder>'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const bankDir = path.join(here, '..', '..', 'bank');
const host = path.join(build, 'bin', 'offline_host.exe'), plugin = path.join(build, 'VST3', 'Release', 'KniftyGuitar.vst3');
const tmp = mkdtempSync(path.join(tmpdir(), 'kg-'));
const P = { guitar: 0, pickup: 1, mode: 2, volume: 3, capo: 4, position: 5, openFirst: 6, legato: 7, palm: 8, ring: 9, double: 10, takes: 11, strum: 12, room: 13, resonance: 14, humanize: 15, pedal: 16, vibrato: 17, bend: 18 };
const GUITAR = { steel: 0, nylon: 0.34, strat: 0.67, emily: 1 };
const FOLDER = { steel: 'steel', nylon: 'nylon', strat: 'strat-neck', emily: 'emily' };
const db = v => 20 * Math.log10(Math.max(v, 1e-12));

// notes: [pitch, at, velocity 0..1, length]; params: {name: normalized}
let runs = 0;
function play(notes, params = {}, { sr = 48000, block = 512, mode = 'offline', seconds = 3, changes = [] } = {}) {
  const out = path.join(tmp, `r${runs++}.f32`);
  const ps = Object.entries({ humanize: 0, ...params }).map(([k, v]) => `${P[k]}=${v}`).join(',');
  const ns = notes.map(([p, at, v, len = 1]) => `${p}@${at}:${v}:${len}`).join(',') || '-';
  const cs = changes.map(([k, v, at]) => `${P[k]}=${v}@${at}`).join(',') || '-';
  const run = spawnSync(host, [plugin, out, String(sr), mode, String(seconds), ns, ps, cs, String(block)], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error('host failed: ' + run.stderr);
  const log = run.stderr;
  const b = readFileSync(out), x = new Float32Array(b.buffer, b.byteOffset, b.length / 4), n = x.length / 2;
  const L = new Float64Array(n), R = new Float64Array(n);
  for (let i = 0; i < n; i++) { L[i] = x[2 * i]; R[i] = x[2 * i + 1]; }
  rmSync(out);
  return { L, R, n, sr, log };
}
const peak = (x, a = 0, b = x.length) => { let p = 0; for (let i = Math.max(0, a | 0); i < Math.min(x.length, b | 0); i++) p = Math.max(p, Math.abs(x[i])); return p; };
const rms = (x, a, b) => { let s = 0; a = Math.max(0, a | 0); b = Math.min(x.length, b | 0); for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
const onset = (x, from = 0, floor = 0.004) => { for (let i = from; i < x.length; i++) if (Math.abs(x[i]) > floor) return i; return -1; };

// cents off `midi`, measured at sample `at` (low partials only, as tools/check-bank.mjs)
function cents(full, at, midi, sr, N = 9600) {
  const fe = 440 * 2 ** ((midi - 69) / 12), per = sr / fe, k = Math.max(1, Math.round(500 * sr / 48000 / per));
  const x = Float64Array.from(full.subarray(Math.max(0, at - 2400), at + N + Math.ceil(per * k * 1.1) + 4)), start = Math.min(at, 2400);
  const w = 2 * Math.PI * Math.min(4.5 * fe, 0.4 * sr) / sr, cw = Math.cos(w), sw = Math.sin(w);
  for (const q of [0.541, 1.307]) {
    const al = sw / (2 * q), a0 = 1 + al, b1 = (1 - cw) / a0, b0 = b1 / 2, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i], o = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o; }
  }
  const lo = Math.floor(per * k * 2 ** (-80 / 1200)), hi = Math.ceil(per * k * 2 ** (80 / 1200));
  const v = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) { let s = 0; for (let i = 0; i < N; i++) s += x[start + i] * x[start + i + lag]; v.push(s); }
  let bi = 1; for (let i = 1; i < v.length - 1; i++) if (v[i] > v[bi]) bi = i;
  const d = (v[bi - 1] - v[bi + 1]) / (2 * (v[bi - 1] - 2 * v[bi] + v[bi + 1])) || 0;
  return 1200 * Math.log2(sr * k / (lo - 1 + bi + d) / fe);
}

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); }

const melody = { mode: 1 }, one = { takes: 1 };

for (const g of ['steel', 'nylon', 'strat', 'emily']) {
  const bank = JSON.parse(readFileSync(path.join(bankDir, FOLDER[g], 'bank.json'), 'utf8'));
  const base = { guitar: GUITAR[g], ...one };
  const dry = !!bank.dry;

  // 1. tuning: notes across the neck in Melody mode
  const pitches = [40, 47, 52, 57, 62, 64, 69, 76, 81];
  const r = play(pitches.map((p, i) => [p, 0.1 + i * 0.7, 0.75, 0.6]), { ...base, ...melody, room: 0, resonance: 0 }, { seconds: 0.2 + pitches.length * 0.7 });
  const off = pitches.map((p, i) => cents(r.L, Math.round((0.1 + i * 0.7 + 0.15) * 48000), p, 48000));
  check(`${g} tuning`, off.every(c => Math.abs(c) < 6), off.map(c => c.toFixed(1)).join(' ') + ' cents');

  // 2. level and timing of one open string (the upper octave of strum keys picks single strings), against the recording itself
  const s = 2, vel = 127, layer = bank.splits.filter(x => vel > x).length;
  const e = bank.samples[bank.strings[s].frets[0][layer][0]];
  const src = decode(path.join(bankDir, FOLDER[g], e.f));
  const x = (((s - 2.5) / 2.5) * bank.defaults.spread + 1) / 2;
  const want = peak(src) * e.g * 10 ** (bank.headroom / 20) * 0.9;
  const a = play([[72 + [0, 2, 4, 5, 7, 9][s], 0.5, 1, 2]], { ...base, room: 0, resonance: 0 });
  const got = Math.hypot(peak(a.L), peak(a.R)), panDb = db(peak(a.R) / peak(a.L)) - db(Math.tan(x * Math.PI / 2));
  check(`${g} level`, Math.abs(db(got / want)) < 0.6 && Math.abs(panDb) < 0.1, `${db(got).toFixed(2)} dB, expected ${db(want).toFixed(2)}; left/right off by ${panDb.toFixed(2)} dB`);
  // the pluck: the recording's own pluck lands 8 ms after the key (the start time), unless the file has less before it
  const lead = Math.min(e.on, 0.008), srcOn = onset(src, Math.round((e.on - lead) * bank.sampleRate), peak(src) * 0.05) / bank.sampleRate;
  const outOn = onset(a.L, 0, peak(a.L) * 0.05) / 48000;
  const expected = 0.5 + (srcOn - (e.on - lead)) / 2 ** (-e.c / 1200);
  check(`${g} pluck time`, Math.abs(outOn - expected) < 0.0015, `${((outOn - 0.5) * 1000).toFixed(2)} ms after the key, expected ${((expected - 0.5) * 1000).toFixed(2)}`);

  // 3. release: the key comes up at 2.5 s
  const before = rms(a.L, 2.40 * 48000, 2.50 * 48000), after = rms(a.L, 2.75 * 48000, 2.85 * 48000);
  check(`${g} release`, db(after / before) < -30, `${db(after / before).toFixed(1)} dB a quarter second after the key is lifted`);

  // 4. the same notes in blocks of 64 and 512 give the same sound: events are placed to the sample
  const song = [[48, 0, 0.8, 2.5], [52, 0, 0.8, 2.5], [55, 0, 0.8, 2.5], [60, 0.251, 0.9, 0.7], [62, 0.613, 0.6, 0.5], [67, 1.1, 0.8, 0.3], [61, 1.5, 0.7, 0.4], [66, 1.9, 0.7, 0.4], [72, 2.2, 0.7, 0.4]];
  const b1 = play(song, base, { block: 512 }), b2 = play(song, base, { block: 64 });
  let diff = 0; for (let i = 0; i < Math.min(b1.n, b2.n); i++) diff = Math.max(diff, Math.abs(b1.L[i] - b2.L[i]), Math.abs(b1.R[i] - b2.R[i]));
  check(`${g} block size`, diff < 2e-4 && peak(b1.L) > 0.02, `largest difference ${diff.toExponential(1)}, peak ${peak(b1.L).toFixed(3)}`);

  // 5. a strum: six strings, low to high, over the strum time
  const st = play([[40, 0, 0.8, 2], [47, 0, 0.8, 2], [52, 0, 0.8, 2], [56, 0, 0.8, 2], [60, 0.5, 1, 1.5]], { ...base, room: 0, resonance: 0, strum: (110 - 8) / 102 });
  const first = onset(st.L, 0, 0.002) / 48000;
  check(`${g} strum`, Math.abs(first - 0.5) < 0.012, `first string ${((first - 0.5) * 1000).toFixed(1)} ms after the key; peak ${peak(st.L).toFixed(3)}`);

  // 6. dry guitars: both channels the same, and half the volume is exactly half the signal
  if (dry) {
    let lr = 0; for (let i = 0; i < b1.n; i++) lr = Math.max(lr, Math.abs(b1.L[i] - b1.R[i]));
    const half = play(song, { ...base, volume: 0.45 / 1.4 }), full = play(song, { ...base, volume: 0.9 / 1.4 });
    let lin = 0; for (let i = 4800; i < full.n; i++) lin = Math.max(lin, Math.abs(full.L[i] - 2 * half.L[i]));
    check(`${g} dry`, lr === 0 && lin < 1e-5, `left minus right ${lr}, linearity error ${lin.toExponential(1)}`);
    const hard = play([[40, 0, 1, 2], [47, 0, 1, 2], [52, 0, 1, 2], [56, 0, 1, 2], [60, 0.3, 1, 1], [60, 0.8, 1, 1], [60, 1.3, 1, 1]], { ...base, double: 1 });
    check(`${g} headroom`, Math.max(peak(hard.L), peak(hard.R)) < 0.94, `hardest doubled strums peak at ${Math.max(peak(hard.L), peak(hard.R)).toFixed(3)}`);
  } else {
    // room and resonance add what they should
    const d0 = play(song, { ...base, room: 0, resonance: 0 }), wet = play(song, { ...base, room: 0.22 / 0.6, resonance: 0 }), res = play(song, { ...base, room: 0, resonance: 0.25 });
    const dl = new Float64Array(d0.n), rl = new Float64Array(d0.n);
    for (let i = 0; i < d0.n; i++) { dl[i] = wet.L[i] - d0.L[i]; rl[i] = res.L[i] - d0.L[i]; }
    const roomDb = db(rms(dl, 0.3 * 48000, 2.5 * 48000) / rms(d0.L, 0.3 * 48000, 2.5 * 48000));
    const resDb = db(rms(rl, 0.3 * 48000, 2.5 * 48000) / rms(d0.L, 0.3 * 48000, 2.5 * 48000));
    check(`${g} room`, roomDb > -32 && roomDb < -18, `${roomDb.toFixed(1)} dB under the strings (about -25 expected)`);
    check(`${g} resonance`, resDb > -45 && resDb < -12, `${resDb.toFixed(1)} dB under the strings`);
    const hard = play([[40, 0, 1, 2], [47, 0, 1, 2], [52, 0, 1, 2], [56, 0, 1, 2], [60, 0.3, 1, 1], [60, 0.8, 1, 1], [60, 1.3, 1, 1]], base);
    check(`${g} headroom`, Math.max(peak(hard.L), peak(hard.R)) < 1, `hardest strums peak at ${Math.max(peak(hard.L), peak(hard.R)).toFixed(3)}`);
  }

  // 7. palm mute and dead notes are short; a damp key stops the strings
  const pm = play([[40, 0, 0.8, 2.9], [47, 0, 0.8, 2.9], [52, 0, 0.8, 2.9], [61, 0.3, 0.8, 1], [67, 1.3, 0.8, 1], [60, 2.0, 0.8, 0.9], [71, 2.3, 0.5, 0.1]], { ...base, room: 0, resonance: 0 });
  const tail = (t) => db(rms(pm.L, (t + 0.45) * 48000, (t + 0.6) * 48000) / peak(pm.L, t * 48000, (t + 0.2) * 48000));
  check(`${g} mutes`, tail(0.3) < -30 && tail(1.3) < -40 && tail(2.3) < -40 && peak(pm.L, 1.3 * 48000, 1.5 * 48000) > 0.005,
    `half a second on: palm ${tail(0.3).toFixed(0)} dB, muted strum ${tail(1.3).toFixed(0)} dB, after the damp key ${tail(2.3).toFixed(0)} dB`);

  // 8. hammer-on in Melody mode: the second note has the right pitch and no new pluck louder than the first
  const hm = play([[57, 0.2, 0.8, 0.5], [59, 0.5, 0.8, 0.8]], { ...base, ...melody, room: 0, resonance: 0 }, { seconds: 2 });
  const c2 = cents(hm.L, Math.round(0.7 * 48000), 59, 48000);
  check(`${g} hammer-on`, Math.abs(c2) < 8 && peak(hm.L, 0.5 * 48000, 0.6 * 48000) < peak(hm.L, 0.2 * 48000, 0.3 * 48000), `${c2.toFixed(1)} cents; ${db(peak(hm.L, 0.5 * 48000, 0.6 * 48000) / peak(hm.L, 0.2 * 48000, 0.3 * 48000)).toFixed(1)} dB against the plucked note`);

  // 9. pitch bend up a whole tone, capo 2
  const bd = play([[76, 0.1, 0.8, 1.5]], { ...base, ...melody, room: 0, resonance: 0 }, { seconds: 1.5, changes: [['bend', 1, 0.3]] });
  const cb = cents(bd.L, Math.round(0.6 * 48000), 78, 48000);
  const cp = play([[72, 0.1, 0.9, 1]], { ...base, capo: 2 / 9, room: 0, resonance: 0 }, { seconds: 1.2 });
  const cc = cents(cp.L, Math.round(0.3 * 48000), 42, 48000);
  check(`${g} bend, capo`, Math.abs(cb) < 8 && Math.abs(cc) < 8, `bent note ${cb.toFixed(1)} cents off a whole tone up; low string with capo 2 ${cc.toFixed(1)} cents off F sharp`);
}

// other sample rates, and a host that does not wait
for (const sr of [44100, 96000]) {
  const r = play([[45, 0.1, 0.8, 0.8], [64, 1.0, 0.8, 0.8]], { guitar: GUITAR.steel, ...melody, ...one }, { sr, seconds: 2 });
  const c = [cents(r.L, Math.round(0.25 * sr), 45, sr), cents(r.L, Math.round(1.15 * sr), 64, sr)];
  check(`steel at ${sr} Hz`, c.every(v => Math.abs(v) < 6), c.map(v => v.toFixed(1)).join(' ') + ' cents; ' + r.log.trim().split('\n').pop());
}
{
  const r = play([[48, 0, 0.8, 2.5], [52, 0, 0.8, 2.5], [55, 0, 0.8, 2.5], [60, 0.3, 0.9, 1]], { guitar: GUITAR.steel }, { mode: 'realtime:3', block: 128, seconds: 2 });
  check('real time', peak(r.L) > 0.05, `peak ${peak(r.L).toFixed(3)}; ${r.log.trim().split('\n').pop()}`);
}
rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
