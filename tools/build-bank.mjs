// Build playable banks from the downloaded sample sets.
//
//   node tools/build-bank.mjs steel            one bank
//   node tools/build-bank.mjs strat            all five pickup positions
//   node tools/build-bank.mjs all
//   node tools/build-bank.mjs steel --codec opus     small files, for putting online
//
// Each source has a reader that hands over one note at a time. The rest is the
// same for all of them: find the pluck, measure pitch and loudness, even the
// levels, trim, peak-normalise, write one file per recording plus bank.json,
// which tells the engine which recordings can play each string and fret and
// how to tune and level each one.
// Needs ffmpeg on PATH. No other dependencies.

import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SR, db, lin, midiOf, noteName, decode, encode, rms, peakOf, median, findOnset, measurePitch, identifyNote, highpass, frames } from './audio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ci = args.indexOf('--codec');
const codec = ci >= 0 ? args.splice(ci, 2)[1] : 'flac';

const PRE = 0.05;              // seconds of pick noise kept before the pluck
const MAX_FIX = 14;            // largest level correction, dB, unless the recipe says otherwise
const ENV_T = [0.1, 0.25, 0.5, 1, 2, 4, 8];
const STRINGS = [
  { name: 'E2', open: 40 }, { name: 'A2', open: 45 }, { name: 'D3', open: 50 },
  { name: 'G3', open: 55 }, { name: 'B3', open: 59 }, { name: 'E4', open: 64 },
];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ================================================================ readers
// A reader yields { label, s, fret, midi, layer, take, x } for every note:
// x is mono audio at SR with the pluck somewhere in its first 0.4 s.
// A source that does not say which string a note was played on leaves s and fret null.

// Meta Steel Guitar: one file per string, fret and touch.
function* readMeta(dir) {
  const keys = ['LowE', 'A', 'D', 'G', 'B', 'HighE'];
  const found = [];
  for (const f of readdirSync(dir).filter(f => /\.(wav|ogg|flac)$/i.test(f))) {
    const m = /String(LowE|HighE|A|D|G|B)_Vel0([123])_([A-G]s?\d)_/.exec(f);
    if (!m) { console.warn('skipped (name not understood):', f); continue; }
    const s = keys.indexOf(m[1]), midi = midiOf(m[3]);
    found.push({ label: f, s, layer: Number(m[2]) - 1, midi, fret: midi - STRINGS[s].open, take: 0 });
  }
  found.sort((a, b) => a.s - b.s || a.fret - b.fret || a.layer - b.layer);
  for (const it of found) yield { ...it, x: decode(path.join(dir, it.label)) };
}

// University of Iowa classical guitar: each file is a run of notes up one string
// at one dynamic. The recordings carry rumble below the guitar's range (thumps
// louder than the soft notes), so every note is high-passed just under its own
// fundamental, and a note is ended where something other than the string is heard.
function* readIowa(dir, recipe) {
  const strings = { E: 0, A: 1, D: 2, G: 3, B: 4, _E: 5 }, dyn = { pp: 0, mf: 1, ff: 2 };
  const found = [];
  for (const f of readdirSync(dir).filter(f => /\.aiff?$/i.test(f))) {
    const m = /^Guitar\.(pp|mf|ff)\.sul(_?[A-G])\.([A-G]b?\d)([A-G]b?\d)?\.aif/.exec(f);
    if (!m) { console.warn('skipped (name not understood):', f); continue; }
    const lo = midiOf(m[3]);
    found.push({ file: f, s: strings[m[2]], layer: dyn[m[1]], lo, hi: m[4] ? midiOf(m[4]) : lo });
  }
  found.sort((a, b) => a.s - b.s || a.lo - b.lo || a.layer - b.layer);
  recipe.notes = [];
  for (const run of found) {
    const x = decode(path.join(dir, run.file));
    const { notes, centre, plucks, noise, y: clean } = findNotes(x, run.lo, run.hi);
    const tag = `${['pp', 'mf', 'ff'][run.layer]} on string ${6 - run.s}`;
    for (let midi = run.lo; midi <= run.hi; midi++) if (!notes.has(midi)) recipe.notes.push(`${noteName(midi)} ${tag}: not in the recording`);
    if (Math.abs(centre) > 15) recipe.notes.push(`${noteName(run.lo)} to ${noteName(run.hi)} ${tag}: recorded ${Math.abs(centre).toFixed(0)} cents ${centre < 0 ? 'flat' : 'sharp'}`);
    for (const [midi, on] of [...notes].sort((p, q) => p[0] - q[0])) {
      const f0 = 440 * 2 ** ((midi - 69) / 12);
      // filter from half a second before the pluck, so the filter has settled when the note starts
      const from = Math.max(0, on - SR / 2);
      const next = plucks.find(p => p > on + SR / 10);
      const to = next ? next - Math.floor(0.05 * SR) : x.length;
      const pad = SR / 4;
      const padded = new Float32Array(pad + to - from).fill(x[from], 0, pad);
      padded.set(x.subarray(from, to), pad);
      const y = highpass(padded, clamp(0.85 * f0, 70, 80));
      const start = pad + Math.max(0, on - from - Math.floor(0.1 * SR));
      const seg = y.subarray(start);
      const end = tailEnd(seg, on - from + pad - start, midi, centre);
      if (end.why) recipe.notes.push(`${noteName(midi)} ${tag}: ended at ${(end.at / SR).toFixed(1)} s, ${end.why}`);
      const snr = db(rms(clean, on, on + 0.1 * SR)) - noise;      // the note's first 100 ms against the room
      if (snr < recipe.minSnr) { recipe.notes.push(`${noteName(midi)} ${tag}: left out, only ${snr.toFixed(0)} dB above the noise of the room`); continue; }
      yield { label: `${run.file} ${noteName(midi)}`, s: run.s, fret: midi - STRINGS[run.s].open, midi, layer: run.layer, take: 0, centre, snr, x: seg.slice(0, end.at) };
    }
  }
}

// The notes in a run: Map of MIDI note -> sample where its pluck is, plus how
// sharp the string was tuned and every pluck-like jump found. A pluck is a jump
// of 12 dB within 50 ms. It is a note if the same pitch is heard 80 ms and
// 400 ms after it; false starts and knocks are not. The file names promise
// more than the files hold (a note is missing here and there), so notes are
// told apart by pitch, not by counting.
function findNotes(x, lo, hi) {
  const hop = 240;                                   // 5 ms
  const y = highpass(x, Math.max(75, 0.7 * 440 * 2 ** ((lo - 69) / 12)));     // hum and rumble out of the way
  const E = frames(y, hop);
  let top = -Infinity;
  for (const v of E) if (v > top) top = v;
  // the noise of the room: the quietest frames that are not the digital silence cut in between the notes
  const live = [...frames(y, 2400)].filter(v => v > -87).sort((a, b) => a - b);
  const noise = live.length ? live[Math.floor(live.length * 0.05)] : -90;
  const plucks = [];
  for (let i = 0; i < E.length - 6; i++) {
    const reached = Math.max(E[i], E[i + 1], E[i + 2], E[i + 3], E[i + 4], E[i + 5]);
    let before = -Infinity;                          // loudest of the 60 ms before, leaving out the last 10
    for (let j = Math.max(0, i - 14); j <= i - 3; j++) before = Math.max(before, E[j]);
    if (reached - before < 12 || reached < top - 50) continue;
    plucks.push(i * hop);
    i += 20;
  }
  const heard = (on, centre) => {
    // only the notes the run can hold are tried: a run spans less than an octave, so none is mistaken for its octave
    const a = identifyNote(y, on + Math.floor(0.08 * SR), lo, hi, centre);
    const b = identifyNote(y, on + Math.floor(0.4 * SR), lo, hi, centre);
    return a.midi === b.midi && Math.max(a.r, b.r) >= 0.9 && Math.min(a.r, b.r) >= 0.5 ? (a.r > b.r ? a : b) : null;
  };
  // first pass: how far from concert pitch is this string? second pass: name the notes with that known
  const first = plucks.map(on => heard(on, 0)).filter(h => h && Math.abs(h.cents) < 38).map(h => h.cents);
  const centre = first.length >= 2 ? median(first) : 0;
  const notes = new Map(), length = new Map();
  plucks.forEach((on, k) => {
    const h = heard(on, centre);
    if (!h || h.midi < lo || h.midi > hi) return;
    const lasts = (plucks[k + 1] ?? x.length) - on;
    if (notes.has(h.midi) && length.get(h.midi) >= lasts) return;     // played twice: the take that rings longer
    notes.set(h.midi, on); length.set(h.midi, lasts);
  });
  return { notes, centre, plucks, noise, y };
}

// Where a note should end: `depth` dB under its start, or just before something
// other than the string is heard (a bump, a hand on the strings). That shows as
// the level rising 8 dB again while the sound stops repeating at the note's
// period; a note that swells because its partials beat still repeats, and is kept.
function tailEnd(x, on, midi, centre, depth = 60) {
  const hop = 2400, from = on + Math.floor(0.25 * SR);          // 50 ms frames
  const E = frames(x, hop, from);
  const start = db(rms(x, on, on + 0.1 * SR));
  let low = Infinity, lowAt = 0;
  for (let k = 0; k < E.length; k++) {
    if (E[k] < start - depth) return { at: from + k * hop, why: '' };
    if (E[k] < low) { low = E[k]; lowAt = k; }
    if (k + 1 < E.length && E[k] > low + 8 && E[k + 1] > low + 8) {
      const r = identifyNote(x, from + k * hop, midi, midi, centre).r;
      if (r < 0.7) return { at: from + lowAt * hop, why: `a noise ${(E[k] - low).toFixed(0)} dB above the note follows` };
    }
  }
  return { at: x.length, why: '' };
}

// EGFxSet clean tones: a Stratocaster straight into the audio interface, every
// fret of every string, one folder per pickup position. Files are 5 s with a
// linear fade over the last 2 s; the fade is undone up to a quarter second
// before the end, which gives the note back its own decay for that much longer.
// High notes have sunk into the hum of the pickups long before that; a note
// ends where it is 55 dB under its start.
function* readStrat(dir, recipe) {
  const found = [];
  for (const f of readdirSync(dir).filter(f => /\.wav$/i.test(f))) {
    const m = /^([1-6])-(\d+)\.wav$/i.exec(f);
    if (!m) { console.warn('skipped (name not understood):', f); continue; }
    const s = 6 - Number(m[1]), fret = Number(m[2]);         // string 1 is the high E
    found.push({ label: f, s, fret, midi: STRINGS[s].open + fret, layer: 0, take: 0 });
  }
  found.sort((a, b) => a.s - b.s || a.fret - b.fret);
  recipe.unfade = [];
  for (const it of found) {
    const x = decode(path.join(dir, it.label));
    const fileLen = x.length / SR, fadeFrom = fileLen - 2, kept = fileLen - 0.25;     // a few files are not exactly 5 s
    if (Math.abs(fileLen - 5) > 0.1) throw new Error(`${it.label}: ${fileLen} s, expected about 5`);
    for (let i = Math.ceil(fadeFrom * SR); i < kept * SR; i++) x[i] /= (fileLen - i / SR) / 2;
    // does the decay carry on in a straight line through the place where the fade began?
    const at = t => db(rms(x, (t - 0.1) * SR, (t + 0.1) * SR));
    const a = at(fadeFrom - 1.5), b = at(fadeFrom - 0.1), c = at(fadeFrom + 1.3);
    if (b > -70) recipe.unfade.push(c - (b + (b - a)));
    const y = x.subarray(0, Math.floor(kept * SR));
    yield { ...it, centre: 8, x: y.slice(0, tailEnd(y, findOnset(y), it.midi, 8, 55).at) };
  }
}

// Karoryfer Emilyguitar: recorded direct, every minor third, four dynamics,
// three takes of each. Which string was played is not recorded, so the bank
// places each recording on every string and fret within the keys its author
// mapped it to.
function* readEmily(dir, recipe) {
  const sfz = readFileSync(path.join(dir, 'emily_basic.sfz'), 'utf8');
  const range = new Map();                                    // root name -> [lokey, hikey]
  for (const group of sfz.split('<group>')) {
    const m = /sample=notes\\([a-g]b?\d)_/.exec(group);
    if (m) range.set(m[1], [Number(/lokey=(\d+)/.exec(group)[1]), Number(/hikey=(\d+)/.exec(group)[1])]);
  }
  const dyn = ['p', 'mp', 'mf', 'f'];
  const found = [];
  for (const f of readdirSync(path.join(dir, 'notes')).filter(f => /\.wav$/i.test(f))) {
    const m = /^([a-g]b?\d)_(p|mp|mf|f)_rr(\d)\.wav$/.exec(f);
    if (!m) { console.warn('skipped (name not understood):', f); continue; }
    const midi = midiOf(m[1]);
    if (midi < STRINGS[0].open) continue;                     // the low string tuned down to D flat is not used
    found.push({ label: f, s: null, fret: null, midi, layer: dyn.indexOf(m[2]), take: Number(m[3]) - 1, keys: range.get(m[1]) });
  }
  found.sort((a, b) => a.midi - b.midi || a.layer - b.layer || a.take - b.take);
  for (const it of found) yield { ...it, x: decode(path.join(dir, 'notes', it.label)) };
}

// ================================================================ recipes

const ACOUSTIC = { room: 0.22, resonance: 0.25, spread: 0.14 };
const DIRECT = { room: 0, resonance: 0, spread: 0 };          // the pickup signal and nothing else
// A pickup signal is denser than an acoustic guitar: six strings struck hard add up higher. A dry bank goes
// round the engine's safety stage, so these alone keep the hardest strums under full scale (the self-test measures it).
const STRAT_HEADROOM = -22, EMILY_HEADROOM = -26;
const STRAT_CREDIT = {
  text: 'EGFxSet (clean tones) by Hegel Pedroza, Gerardo Meza and Iran R. Roman', license: 'CC BY 4.0',
  url: 'https://doi.org/10.5281/zenodo.7044411',
  changes: 'trimmed, the fade-out partly undone, levelled and tuned by measurement, converted to FLAC',
};
const strat = (id, folder, variant, on, order, isDefault) => ({
  id, order, name: 'Strat', variant, isDefault, src: `source/egfxset-clean/wav/Clean/${folder}`, read: readStrat,
  perString: true, frets: 22, layers: ['pick'], splits: [], maxLen: 10, endFade: 0.35,
  kind: 'electric', wound: 3, dry: true, defaults: DIRECT, headroom: STRAT_HEADROOM,
  pickups: [{ at: 0.13, kind: 'single', on: on[0] }, { at: 0.47, kind: 'single', on: on[1] }, { at: 0.8, kind: 'single', on: on[2] }],
  tagline: 'A Stratocaster straight from its pickups, every fret of every string. Dry: no amplifier, no effects.',
  about: n => `${n} recordings for this pickup position: six strings, open and 22 frets, one touch, from EGFxSet (CC BY 4.0). The guitar went straight into the audio interface, volume and tone full up. There is one recording of each note, so loudness follows velocity and the tone does not. Notes last up to 4.7 seconds, which is as long as the source allows.`,
  credit: STRAT_CREDIT,
});

const RECIPES = {
  steel: {
    id: 'steel', order: 1, name: 'Steel', src: 'source/meta-steel-guitar/wav', read: readMeta,
    perString: true, frets: 20, layers: ['soft', 'medium', 'hard'], splits: [48, 96], maxLen: 10, endFade: 0.05,
    kind: 'acoustic', wound: 4, defaults: ACOUSTIC,
    tagline: 'A steel-string guitar sampled string by string. Every note you play is placed on the neck first.',
    about: n => `${n} recordings: six strings, open and 20 frets, three touches each, from the Meta Steel Guitar set (CC0).`,
    credit: { text: 'Meta Steel Guitar, Meta open sound', license: 'CC0 1.0', url: 'https://github.com/facebookincubator/Meta-open-sound' },
  },
  nylon: {
    id: 'nylon', order: 2, name: 'Nylon', src: 'source/iowa-mis-guitar/aif', read: readIowa,
    perString: true, frets: 19, layers: ['pp', 'mf', 'ff'], splits: [48, 96], maxLen: 10, endFade: 0.3,
    attack: 20,          // a finger leaves the string more slowly than a pick: the note begins 20 dB under its peak
    maxFix: 24, minSnr: 35,   // the soft notes were played very unevenly; the noisiest are left out instead of turned up
    kind: 'acoustic', wound: 3, defaults: ACOUSTIC,
    tagline: 'A classical guitar sampled string by string. Every note you play is placed on the neck first.',
    about: n => `${n} recordings: six strings, open and 19 frets, three dynamics each (pp, mf, ff), from the University of Iowa Musical Instrument Samples. The source has rumble under the guitar's range; each note is filtered just below its own fundamental.`,
    credit: { text: 'University of Iowa Musical Instrument Samples, guitar (Raimundo 118)', license: 'free for any use', url: 'https://theremin.music.uiowa.edu/MISguitar.html' },
  },
  'strat-bridge': strat('strat-bridge', 'Bridge', 'Bridge', [0, 0, 1], 3.1),
  'strat-bridge-middle': strat('strat-bridge-middle', 'Bridge-Middle', 'Bridge + middle', [0, 1, 1], 3.2),
  'strat-middle': strat('strat-middle', 'Middle', 'Middle', [0, 1, 0], 3.3),
  'strat-middle-neck': strat('strat-middle-neck', 'Middle-Neck', 'Middle + neck', [1, 1, 0], 3.4),
  'strat-neck': strat('strat-neck', 'Neck', 'Neck', [1, 0, 0], 3.5, true),
  emily: {
    id: 'emily', order: 4, name: 'Emily', src: 'source/karoryfer-emilyguitar/repo/karoryfer.emilyguitar-master', read: readEmily,
    perString: false, frets: 22, layers: ['p', 'mp', 'mf', 'f'], splits: [30, 62, 100], maxLen: 10, endFade: 0.05,
    kind: 'electric', wound: 4, dry: true, defaults: DIRECT, headroom: EMILY_HEADROOM,
    pickups: [{ at: 0.16, kind: 'humbucker', on: 1 }, { at: 0.76, kind: 'humbucker', on: 1 }],
    tagline: 'An Epiphone straight from its pickups: four touches, three takes of each. Dry: no amplifier, no effects.',
    about: n => `${n} recordings: every minor third, four dynamics (p, mp, mf, f), three takes of each, from Karoryfer Emilyguitar (CC0). Recorded direct, both pickups, all knobs on ten, flatwound strings. The set does not say which string a note was played on, so the same recording serves a pitch wherever it lies on the neck, re-pitched by at most a semitone. Notes last 4.2 seconds.`,
    credit: { text: 'Karoryfer Emilyguitar, played by D. Smolken', license: 'CC0 1.0', url: 'https://github.com/sfzinstruments/karoryfer.emilyguitar' },
  },
};
const GROUPS = { strat: Object.keys(RECIPES).filter(k => k.startsWith('strat-')), all: Object.keys(RECIPES) };

// ================================================================ build

function build(recipe) {
  const srcDir = path.join(ROOT, recipe.src), outDir = path.join(ROOT, 'bank', recipe.id);
  if (!existsSync(srcDir)) throw new Error(`source not found: ${srcDir}`);
  console.log(`\n=== ${recipe.id}: from ${recipe.src}`);
  const nL = recipe.layers.length;

  // -------------------------------------------------------------- measure
  const items = [], audio = new Map(), wrong = [];
  for (const it of recipe.read(srcDir, recipe)) {
    const x = it.x; delete it.x;
    const on = findOnset(x, recipe.attack);
    // loudness: the attack and the body of the note, weighted equally
    const lAtt = db(rms(x, on, on + 0.08 * SR));
    const lBody = db(rms(x, on + 0.08 * SR, on + 0.5 * SR));
    it.level = 0.5 * (lAtt + lBody);
    it.env = ENV_T.map(t => db(rms(x, on + t * SR - 0.02 * SR, on + t * SR + 0.02 * SR)));
    const p = measurePitch(x, on + Math.floor(0.15 * SR), it.midi, it.centre || 0);
    if (p.edge && p.r >= 0.8) { wrong.push(it.label); continue; }      // clearly pitched, but not at this note
    it.cents = p.cents; it.pitchR = p.r; it.pitchEdge = p.edge;
    // trim: keep PRE before the pluck, cut the tail at maxLen
    const start = Math.max(0, on - Math.floor(PRE * SR));
    const end = Math.min(x.length, start + Math.floor(recipe.maxLen * SR));
    const y = x.slice(start, end);
    const fin = Math.min(96, y.length);                       // 2 ms fade in
    for (let i = 0; i < fin; i++) y[i] *= i / fin;
    const cut = end < x.length;
    const fout = Math.min(y.length, Math.floor((cut ? 1.5 : recipe.endFade) * SR));
    for (let i = 0; i < fout; i++) y[y.length - 1 - i] *= i / fout;
    it.on = (on - start) / SR;
    it.len = y.length / SR;
    items.push(it); audio.set(it, y);
    if (items.length % 50 === 0) console.log(`  measured ${items.length}`);
  }
  console.log(`${items.length} notes read`);
  for (const w of wrong) console.log(`  LEFT OUT ${w}: the recording is not the note its name says`);

  // -------------------------------------------------------------- level
  // Layers of one note are brought to the same loudness (the engine then sets the
  // level from velocity, so the layers differ in tone, not in an uneven jump).
  // Along each string the loudness follows a smoothed trend of what was recorded,
  // which keeps the natural balance of the guitar and removes take-to-take luck.
  // A source without string positions is treated as one long string.
  const groupOf = it => (recipe.perString ? it.s : 0), posOf = it => (recipe.perString ? it.fret : it.midi);
  const layerMean = recipe.layers.map((_, k) => {
    const v = items.filter(i => i.layer === k).map(i => i.level);
    return v.reduce((a, b) => a + b, 0) / v.length;
  });
  for (const g of new Set(items.map(groupOf))) {
    const inGroup = items.filter(i => groupOf(i) === g);
    const places = [...new Set(inGroup.map(posOf))].sort((a, b) => a - b);
    const perPlace = new Map(places.map(f => [f, median(inGroup.filter(i => posOf(i) === f).map(i => i.level - layerMean[i.layer]))]));
    const trend = new Map();
    for (const f of places) trend.set(f, median(places.filter(q => Math.abs(q - f) <= 3).map(q => perPlace.get(q))));
    for (const it of inGroup) {
      const want = trend.get(posOf(it)) + layerMean[nL >> 1];
      it.target = it.level + clamp(want - it.level, -(recipe.maxFix ?? MAX_FIX), recipe.maxFix ?? MAX_FIX);
    }
    // a pitch reading taken from a note that died into noise is replaced by its neighbours'
    for (const it of inGroup) {
      if (it.pitchR >= 0.5 && !it.pitchEdge) continue;
      const good = inGroup.filter(o => posOf(o) === posOf(it) && o.pitchR >= 0.5 && !o.pitchEdge);
      it.centsFrom = good.length ? 'other recordings of the note' : 'nothing (left as measured)';
      if (good.length) it.cents = median(good.map(o => o.cents));
    }
  }
  const loudest = Math.max(...items.map(i => i.target));
  for (const it of items) it.target -= loudest;    // 0 dB = loudest note of the guitar

  // -------------------------------------------------------------- report
  const stat = (label, v) => {
    const s = [...v].sort((a, b) => a - b);
    console.log(`${label}: min ${s[0].toFixed(1)}  median ${median(s).toFixed(1)}  max ${s[s.length - 1].toFixed(1)}`);
  };
  stat('pluck position in source, ms', items.map(i => i.on * 1000));
  stat('pitch error, cents', items.map(i => i.cents));
  stat('level before, dB', items.map(i => i.level));
  stat('level correction, dB', items.map(i => i.target + loudest - i.level));
  for (const i of items.filter(i => Math.abs(i.target + loudest - i.level) > 9))
    console.log(`  NOTE large level correction ${(i.target + loudest - i.level).toFixed(1)} dB: ${i.label}`);
  stat('length, s', items.map(i => i.len));
  console.log('layer mean levels, dB:', layerMean.map(v => v.toFixed(1)).join(' / '));
  const odd = items.filter(i => Math.abs(i.cents - (i.centre || 0)) > 30 || i.pitchR < 0.5 || i.pitchEdge);
  for (const i of odd) console.log(`  CHECK PITCH ${i.label}: ${i.cents.toFixed(1)} cents, r=${i.pitchR.toFixed(2)}${i.pitchEdge ? ', at search edge' : ''}${i.centsFrom ? ', taken from ' + i.centsFrom : ''}`);
  console.log(`${items.filter(i => i.on < 0.004).length} notes start right at the pluck (no pick noise before it)`);
  if (items[0].snr !== undefined) {
    for (let k = 0; k < nL; k++) for (let st = 0; st < 6; st++) {
      const v = items.filter(i => i.layer === k && i.s === st).map(i => i.snr).sort((a, b) => a - b);
      if (v.length) console.log(`  signal over noise, ${recipe.layers[k]} string ${6 - st}: min ${v[0].toFixed(0)}  median ${median(v).toFixed(0)}  max ${v[v.length - 1].toFixed(0)} dB   under 30 dB: ${v.filter(q => q < 30).length} of ${v.length}`);
    }
  }
  if (recipe.unfade?.length) stat('fade undone: level 1.3 s into the old fade against the straight line of the decay before it, dB', recipe.unfade);
  for (const line of recipe.notes || []) console.log('  ' + line);

  // -------------------------------------------------------------- write
  if (existsSync(outDir)) rmSync(outDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const ext = codec === 'opus' ? 'opus' : 'flac';
  let seconds = 0;
  const samples = items.map((it, i) => {
    const y = audio.get(it);
    const norm = 0.89 / peakOf(y);                  // peak at -1 dBFS
    for (let k = 0; k < y.length; k++) y[k] *= norm;
    const base = recipe.perString ? `s${it.s}f${String(it.fret).padStart(2, '0')}v${it.layer}` : `n${it.midi}v${it.layer}`;
    const name = `${base}${it.take || !recipe.perString ? 't' + it.take : ''}.${ext}`;
    encode(y, path.join(outDir, name), codec);
    it.index = i;
    seconds += it.len;
    if ((i + 1) % 50 === 0) console.log(`  written ${i + 1}/${items.length}`);
    return {
      f: name,
      n: it.midi,                                              // the note it is a recording of
      v: it.layer,
      ...(recipe.perString ? { s: it.s, fr: it.fret } : {}),
      on: +it.on.toFixed(4),
      len: +it.len.toFixed(3),
      g: +lin(it.target - (it.level + db(norm))).toFixed(4),   // gain that puts the file at level l
      l: +it.target.toFixed(1),                                // loudness, dB under the loudest note
      c: +it.cents.toFixed(1),                                 // cents sharp of equal temperament
      env: it.env.map(e => +(e - it.level).toFixed(1)),
    };
  });

  // Which recordings can play each string and fret, per layer. A place the source
  // did not record borrows its nearest neighbours, to be re-pitched by the engine.
  const takes = (test, layer) => items.filter(i => i.layer === layer && test(i)).sort((a, b) => a.take - b.take).map(i => i.index);
  let borrowed = 0, empty = 0;
  const strings = STRINGS.map((str, s) => {
    const frets = [];
    for (let fret = 0; fret <= recipe.frets; fret++) {
      frets.push(recipe.layers.map((_, layer) => {
        if (!recipe.perString) {
          const key = str.open + fret;
          return takes(i => key >= i.keys[0] && key <= i.keys[1], layer);
        }
        const own = (f, l) => takes(i => i.s === s && i.fret === f, l);
        let got = own(fret, layer);
        if (got.length) return got;
        for (const d of [1, 2]) {                    // neighbouring frets; a fretted note never borrows the open string
          got = [fret - d, fret + d].filter(f => f >= (fret ? 1 : 0) && f <= recipe.frets).flatMap(f => own(f, layer));
          if (got.length) { borrowed++; return got; }
        }
        for (const l of [layer + 1, layer - 1, layer + 2, layer - 2]) {
          got = l >= 0 && l < nL ? own(fret, l) : [];
          if (got.length) { borrowed++; return got; }
        }
        empty++;
        return [];
      }));
    }
    return { name: str.name, open: str.open, frets };
  });
  if (borrowed) console.log(`${borrowed} places borrow a neighbouring recording`);
  if (empty) console.log(`WARNING: ${empty} places have no recording at all`);

  const { text, license, url, changes } = recipe.credit;
  const bank = {
    format: 2,
    id: recipe.id, name: recipe.name, variant: recipe.variant,
    kind: recipe.kind, dry: !!recipe.dry, perString: recipe.perString, wound: recipe.wound, pickups: recipe.pickups,
    tagline: recipe.tagline, about: recipe.about(items.length),
    credit: { text, license, url, changes },
    built: new Date().toISOString().slice(0, 10),
    sampleRate: SR,
    layers: recipe.layers, splits: recipe.splits,             // splits: top velocity of each layer but the last
    defaults: recipe.defaults,
    headroom: recipe.headroom ?? -12,                         // level of the loudest note at full velocity, dB RMS
    envTimes: ENV_T,
    samples, strings,
  };
  writeFileSync(path.join(outDir, 'bank.json'), JSON.stringify(bank));
  let bytes = 0;
  for (const f of readdirSync(outDir)) bytes += statSync(path.join(outDir, f)).size;
  console.log(`bank written to bank/${recipe.id}: ${items.length} recordings, ${(seconds / 60).toFixed(1)} minutes of audio, ${(bytes / 1e6).toFixed(0)} MB`);
}

// The list the page reads to offer the banks: bank/banks.json
function writeIndex() {
  const dir = path.join(ROOT, 'bank'), list = [];
  for (const [id, r] of Object.entries(RECIPES)) {
    if (!existsSync(path.join(dir, id, 'bank.json'))) continue;
    list.push({ id, name: r.name, variant: r.variant, isDefault: r.isDefault, order: r.order });
  }
  list.sort((a, b) => a.order - b.order);
  writeFileSync(path.join(dir, 'banks.json'), JSON.stringify(list.map(({ order, ...rest }) => rest), null, 1));
  console.log(`\nbank/banks.json lists: ${list.map(b => b.id).join(', ')}`);
}

const wanted = args.flatMap(a => GROUPS[a] || [a]);
if (!wanted.length || wanted.some(w => !RECIPES[w])) {
  console.error(`usage: node tools/build-bank.mjs <${[...Object.keys(RECIPES), ...Object.keys(GROUPS)].join(' | ')}> [--codec flac|opus]`);
  process.exit(1);
}
for (const id of wanted) build(RECIPES[id]);
writeIndex();
