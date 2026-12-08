// Renders the guitar offline and measures what comes out.
// Open selftest.html?bank=steel (or nylon, strat-neck, emily ...), or run:  node tools/headless.mjs selftest nylon
// It cannot say whether the guitar sounds good. It can say whether each part does what it claims.

import { Guitar } from './engine.js';
import { voicing } from './fingering.js';

const SR = 48000;
const query = new URLSearchParams(location.search);
const bankUrl = id => new URL(`../bank/${id}/`, import.meta.url).href;
const BANK_ID = query.get('bank') || 'steel';
const BANK = bankUrl(BANK_ID);
const dB = v => 20 * Math.log10(v + 1e-12);
const out = [];
let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  out.push(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  ·  ' + detail : ''}`);
  render();
}
function note(text) { out.push('      ' + text); render(); }
function render() { const el = document.getElementById('out'); if (el) el.textContent = out.join('\n'); }

// --- measuring
function mono(buf) {
  const L = buf.getChannelData(0), R = buf.getChannelData(1), m = new Float32Array(L.length);
  for (let i = 0; i < m.length; i++) m[i] = 0.5 * (L[i] + R[i]);
  return m;
}
function rms(x, t0, t1) {
  const a = Math.max(0, Math.floor(t0 * SR)), b = Math.min(x.length, Math.floor(t1 * SR));
  let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
}
function peak(x, t0 = 0, t1 = Infinity) {
  const a = Math.max(0, Math.floor(t0 * SR)), b = Math.min(x.length, Math.floor(t1 * SR));
  let p = 0; for (let i = a; i < b; i++) if (Math.abs(x[i]) > p) p = Math.abs(x[i]);
  return p;
}
// cents away from a midi note at time t, and how periodic the signal is there (1 = perfectly).
// Only the first four or so partials are listened to: on a bright wound string the high
// ones run sharp (a stiff string does that), and they would pull the reading with them.
function pitch(full, t, midi, range = 80, N = 9600) {
  const fe = 440 * 2 ** ((midi - 69) / 12), per = SR / fe, k = Math.max(1, Math.round(500 / per));
  const lo = Math.floor(per * k * 2 ** (-range / 1200)), hi = Math.ceil(per * k * 2 ** (range / 1200));
  const lead = 2400, from = Math.max(0, Math.floor(t * SR) - lead), start = Math.floor(t * SR) - from;
  const x = Float64Array.from(full.subarray(from, Math.floor(t * SR) + N + hi + 4));
  const w = 2 * Math.PI * Math.min(4.5 * fe, 0.4 * SR) / SR, cw = Math.cos(w), sw = Math.sin(w);
  for (const q of [0.541, 1.307]) {                     // 4th-order Butterworth low-pass
    const al = sw / (2 * q), a0 = 1 + al, b1 = (1 - cw) / a0, b0 = b1 / 2, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i], o = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o; }
  }
  const v = [];
  for (let lag = lo - 1; lag <= hi + 1; lag++) { let s = 0; for (let i = 0; i < N; i++) s += x[start + i] * x[start + i + lag]; v.push(s); }
  let bi = 1; for (let i = 1; i < v.length - 1; i++) if (v[i] > v[bi]) bi = i;
  const d = (v[bi - 1] - v[bi + 1]) / (2 * (v[bi - 1] - 2 * v[bi] + v[bi + 1])) || 0;
  let e0 = 0, e1 = 0; const L = lo - 1 + bi;
  for (let i = 0; i < N; i++) { e0 += x[start + i] ** 2; e1 += x[start + i + L] ** 2; }
  return { cents: 1200 * Math.log2(SR * k / (L + d) / fe), r: v[bi] / Math.sqrt(e0 * e1 + 1e-30) };
}

// strength of one note's fundamental over half a second from t, dB
function tone(x, t, midi) {
  const w = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / SR, c = 2 * Math.cos(w), N = SR / 2, start = Math.floor(t * SR);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < N; i++) { const s0 = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)) + c * s1 - s2; s2 = s1; s1 = s0; }
  return 10 * Math.log10(s1 * s1 + s2 * s2 - c * s1 * s2 + 1e-30);
}

// --- rendering
// need(g) lists the places to have in memory before playing: [string, fret] for every
// layer and take, or [string, fret, velocity] for the layer that velocity plays.
// asShipped leaves the bank's own room, resonance and spread alone.
async function session(seconds, settings, need, play, { asShipped = false, bank = BANK } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const g = await Guitar.create(ctx, bank);
  g.set({ ...(asShipped ? {} : { room: 0, resonance: 0 }), humanize: 0, ...settings });
  const events = [];
  g.on((type, data) => events.push({ type, ...data }));
  await load(g, need(g));
  await play(g);
  const buf = await ctx.startRendering();
  const x = mono(buf);
  let broken = 0;
  for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) broken++;
  if (broken) check(`render is finite (${sessions + 1})`, false, `${broken} samples are NaN or infinite`);
  sessions++;
  return { buf, x, events, g };
}
function load(g, places) {
  const wanted = new Set();
  for (const [s, f, vel] of places) {
    const layers = vel === undefined ? [...Array(g.store.layers).keys()] : [g.layerFor(vel)];
    for (const l of layers) for (const e of g.store.takes(s, f, l)) wanted.add(e);
  }
  return Promise.all([...wanted].map(e => g.store.load(e, true)));
}
let sessions = 0;
const chordNeed = frets => frets.flatMap((f, s) => (f >= 0 ? [[s, f]] : []));

async function run() {
  const t00 = performance.now();
  const bank = await Guitar.fetchBank(BANK);
  const top = Math.max(...bank.strings.map(s => s.frets.length - 1));
  out.push(`${bank.name}${bank.variant ? ' · ' + bank.variant : ''}  (${bank.samples.length} recordings, layers ${bank.layers.join(' / ')})`, '');

  // 0. the bank itself: every place has something to play, in every layer
  {
    let holes = 0, far = 0, borrowed = 0, places = 0;
    bank.strings.forEach(str => str.frets.forEach((layers, fret) => layers.forEach(list => {
      places++;
      if (!list.length) { holes++; return; }
      const shift = Math.max(...list.map(i => Math.abs(str.open + fret - bank.samples[i].n)));
      if (shift) borrowed++;
      if (shift > 2) far++;
    })));
    check('bank: every string, fret and layer has a recording to play', holes === 0 && far === 0,
      `${places} places, ${borrowed} of them played by a neighbour re-pitched by a semitone or two`);
  }

  // 1. every sample, own or borrowed from a neighbouring fret, comes out in tune
  {
    const cases = [];
    for (let s = 0; s < 6; s++) for (const f of [0, 1, 2, 5, 9, 12, 16, top - 1]) cases.push([s, f]);
    const gap = 0.9;
    const { x, g } = await session(cases.length * 3 * gap + 1, {},
      () => cases.flatMap(([s, f]) => [[s, f, 80], [s, f + 1, 80], [s, f - 1, 80]]),
      g => cases.forEach(([s, f], i) => { for (let k = 0; k < 3; k++) { const t = 0.05 + (i * 3 + k) * gap; g.pluck(s, f, 80, t); g.release(s, t + gap - 0.1); } }));
    let worst = 0, where = '', weak = 0;
    cases.forEach(([s, f], i) => {
      for (let k = 0; k < 3; k++) {
        const p = pitch(x, 0.05 + (i * 3 + k) * gap + 0.14, g.tuning[s] + f, 45);
        if (p.r < 0.5) weak++;
        if (Math.abs(p.cents) > Math.abs(worst)) { worst = p.cents; where = `string ${6 - s} fret ${f} take ${k + 1}`; }
      }
    });
    check('tuning: 48 notes, each played three times so every take (its own recording, other takes, re-pitched neighbours) is heard',
      Math.abs(worst) < 9 && weak === 0, `worst ${worst.toFixed(1)} cents (${where})${weak ? `, ${weak} unclear readings` : ''}`);
  }

  // 2. loudness follows velocity without a step where the layers change
  {
    const vels = [...new Set([20, 40, 72, 112, 127, ...bank.splits.flatMap(v => [v, v + 1])])].sort((a, b) => a - b);
    const { x } = await session(vels.length * 1.2 + 0.5, { cycle: 'off' }, () => [[2, 2]],
      g => vels.forEach((v, i) => { g.pluck(2, 2, v, 0.05 + i * 1.2); g.release(2, 0.05 + i * 1.2 + 1.0); }));
    const lv = vels.map((v, i) => dB(rms(x, 0.05 + i * 1.2, 0.05 + i * 1.2 + 0.5)));
    const rising = lv.every((l, i) => i === 0 || l > lv[i - 1] - 0.8);
    const steps = bank.splits.map(v => lv[vels.indexOf(v + 1)] - lv[vels.indexOf(v)]);
    check(bank.splits.length ? 'velocity: louder all the way up, no jump at the layer changes' : 'velocity: louder all the way up',
      rising && steps.every(s => Math.abs(s) < 2.5),
      `${vels.map((v, i) => `${v}:${lv[i].toFixed(1)}`).join('  ')} dB${steps.length ? `;  steps where the layer changes (after ${bank.splits.join(', ')}): ${steps.map(s => s.toFixed(1)).join(', ')} dB` : ''}`);
  }

  // 3. headroom: the loudest thing the guitar can do stays under full scale
  {
    const E = voicing(4, 'maj');
    const play = vel => g => { g.setChord(E, 0); g.strum(1, { vel, when: 0.05 }); g.strum(-1, { vel, when: 0.45 }); g.strum(1, { vel, when: 0.85 }); };
    const fx = bank.dry ? {} : { room: 0.22, resonance: 0.35 };
    const hard = await session(2.5, fx, () => chordNeed(E), play(127));
    const med = await session(2.5, fx, () => chordNeed(E), play(84));
    const half = await session(2.5, { ...fx, volume: 0.45 }, () => chordNeed(E), play(127));
    const pkHard = peak(hard.x), squash = dB(peak(half.x) * 2) - dB(pkHard);
    if (bank.dry) {
      // a dry bank goes round the safety stage, so half the volume must give exactly half the signal.
      // What is left to check is that hard playing stays under full scale. A doubled strum is a lottery
      // (the second guitar's strings land at random times), so the highest of three is taken.
      const wide = () => E.flatMap((f, s) => (f >= 0 ? [[s, f], [s, f + 1], [s, Math.max(0, f - 1)]] : []));
      const each = r => Math.max(peak(r.buf.getChannelData(0)), peak(r.buf.getChannelData(1)));
      // measured on the last strum: a change of volume glides for a moment, and the first strum would catch that
      const shape = Math.abs(dB(peak(half.x, 0.8) * 2) - dB(peak(hard.x, 0.8)));
      let dbl = 0;
      for (let i = 0; i < 3; i++) dbl = Math.max(dbl, each(await session(2.5, { double: true }, wide, play(127))));
      check('headroom: nothing in the path of a dry bank, and three hard strums of E major stay under full scale',
        shape < 0.02 && each(hard) < 0.7 && dbl < 0.94,
        `halving the volume changes the shape of the signal by ${shape.toFixed(3)} dB; peak ${dB(each(hard)).toFixed(1)} dBFS at velocity 127, ${dB(dbl).toFixed(1)} dBFS doubled (highest of three), ${dB(peak(med.x)).toFixed(1)} dBFS at 84`);
    } else
    check('headroom: three hard strums of E major, room and resonance on', pkHard < 0.98 && squash < 3,
      `peak ${dB(pkHard).toFixed(1)} dBFS at velocity 127 (safety stage takes off ${squash.toFixed(1)} dB), ${dB(peak(med.x)).toFixed(1)} dBFS at 84`);
    const one = await session(1.5, {}, () => [[1, 0]], g => { g.pluck(1, 0, 84, 0.05); });
    note(`a single open A string at velocity 84 peaks at ${dB(peak(one.x)).toFixed(1)} dBFS`);
  }

  // 4. one string, one voice: a second note on a string replaces the first
  {
    const { x, g } = await session(1.6, {}, () => [[1, 3], [1, 5]],
      g => { g.pluck(1, 3, 90, 0.05); g.pluck(1, 5, 90, 0.6); });
    const first = pitch(x, 0.2, g.tuning[1] + 3), second = pitch(x, 0.8, g.tuning[1] + 5);
    const before = tone(x, 0.08, g.tuning[1] + 3), ghost = tone(x, 0.75, g.tuning[1] + 3) - before;
    check('one voice per string', Math.abs(first.cents) < 8 && Math.abs(second.cents) < 8 && second.r > 0.8 && ghost < -25,
      `first note ${first.cents.toFixed(1)} cents, second ${second.cents.toFixed(1)} cents; the first note's fundamental is ${(-ghost).toFixed(0)} dB down once the second has been plucked`);
  }

  // 5. release and palm mute
  {
    const a = await session(1.5, {}, () => [[3, 2]], g => { g.pluck(3, 2, 90, 0.05); g.release(3, 0.5); });
    const drop = dB(rms(a.x, 0.38, 0.48)) - dB(rms(a.x, 0.8, 0.9));
    check('release: a lifted finger stops the note', drop > 40, `${drop.toFixed(0)} dB down 0.3 s after the release`);
    const sus = await session(1.2, {}, () => [[0, 3]], g => { g.pluck(0, 3, 90, 0.05); });
    const pm = await session(1.2, {}, () => [[0, 3]], g => { g.pluck(0, 3, 90, 0.05, { art: 'palm' }); });
    const pmSoft = await session(1.2, {}, () => [[0, 3]], g => { g.pluck(0, 3, 50, 0.05, { art: 'palm' }); });
    const body = s => dB(rms(s.x, 0.45, 0.6)) - dB(rms(s.x, 0.05, 0.13));
    check('palm mute: shorter than a sustained note, and shorter still when played softly',
      body(pm) < body(sus) - 12 && body(pmSoft) < body(pm) - 3,
      `0.45 s after the pluck: sustain ${body(sus).toFixed(0)} dB, palm ${body(pm).toFixed(0)} dB, soft palm ${body(pmSoft).toFixed(0)} dB (relative to each attack)`);
    const pp = pitch(pm.x, 0.08, 43, 40);
    note(`palm mute pitch ${pp.cents.toFixed(1)} cents (a palm on the strings raises it slightly; 4 is intended)`);
  }

  // 6. hammer-on, pull-off back, slide
  {
    const need = () => [3, 4, 5, 6, 7].map(f => [1, f]);
    const hp = await session(2.2, { legato: 'hammer' }, need, g => {
      g.noteOn(48, 90, 0.05);            // C3: string 5, fret 3
      g.noteOn(50, 80, 0.55);            // D3 while C3 is held: hammer-on to fret 5
      g.noteOff(50, 1.2);                // lift it: pull-off back to C3
      g.noteOff(48, 1.9);
    });
    const kinds = hp.events.filter(e => e.type === 'pluck').map(e => `${e.art}@${e.s}/${e.fret}`).join(' ');
    const p1 = pitch(hp.x, 0.25, 48), p2 = pitch(hp.x, 0.7, 50), p3 = pitch(hp.x, 1.35, 48);
    const stepUp = dB(rms(hp.x, 0.6, 0.7)) - dB(rms(hp.x, 0.44, 0.54));
    // a click at the join would show as a jump between neighbouring samples far above anything in the note itself
    const jump = (r, a, b) => { let m = 0; for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) m = Math.max(m, Math.abs(r.x[i] - r.x[i - 1])); return dB(m); };
    const click = Math.max(jump(hp, 0.545, 0.58), jump(hp, 1.195, 1.23)) - jump(hp, 0.2, 0.5);
    check('hammer-on and pull-off: pitch moves on the same string, the level carries over, no click',
      kinds === 'sustain@1/3 hammer@1/5 pull@1/3' && [p1, p2, p3].every(p => Math.abs(p.cents) < 9 && p.r > 0.7) && Math.abs(stepUp) < 8 && click < 6,
      `${kinds};  pitches ${[p1, p2, p3].map(p => p.cents.toFixed(1)).join(', ')} cents;  level step ${stepUp.toFixed(1)} dB;  sharpest edge at the joins ${click.toFixed(1)} dB against the note's own`);

    const sl = await session(1.6, { legato: 'slide' }, need, g => { g.noteOn(48, 90, 0.05); g.noteOn(52, 60, 0.5); });
    const ev = sl.events.find(e => e.art === 'slide');
    const mid = ev ? (ev.slideFrom + ev.when) / 2 : 0;
    const pm = ev ? pitch(sl.x, mid - 0.027, 50, 250, 1920) : { cents: 999 };     // 40 ms, centred on the halfway point
    const pe = pitch(sl.x, 1.0, 52);
    check('slide: glides from fret 3 to fret 7 and lands in tune', !!ev && Math.abs(pm.cents) < 100 && Math.abs(pe.cents) < 9,
      ev ? `slide takes ${((ev.when - ev.slideFrom) * 1000).toFixed(0)} ms; halfway it is ${pm.cents.toFixed(0)} cents from the middle fret; it lands ${pe.cents.toFixed(1)} cents from E3` : 'no slide happened');
  }

  // 7. strum: strings in order, the chord change stops what the fingers leave
  {
    const C = voicing(0, 'maj'), G = voicing(7, 'maj');
    const { events, x } = await session(3, {}, () => [...chordNeed(C), ...chordNeed(G)], g => {
      g.setChord(C, 0); g.strum(1, { vel: 84, when: 0.1 }); g.strum(-1, { vel: 84, when: 0.7 });
      g.setChord(G, 1.3); g.strum(1, { vel: 84, when: 1.4 });
    });
    const plucks = events.filter(e => e.type === 'pluck');
    const down = plucks.slice(0, 5), up = plucks.slice(5, 9);
    const ordered = down.every((e, i) => i === 0 || (e.s > down[i - 1].s && e.when > down[i - 1].when)) && up.every((e, i) => i === 0 || (e.s < up[i - 1].s && e.when > up[i - 1].when));
    const spread = (down[4].when - down[0].when) * 1000;
    const released = events.filter(e => e.type === 'release').map(e => e.s).sort().join('');
    check('strum: C down then up, then G', ordered && down.map(e => e.fret).join('') === '32010' && spread > 8 && spread < 60 && released === '1245',
      `down stroke crosses 5 strings in ${spread.toFixed(0)} ms; up stroke plays ${up.length} strings; changing to G stops strings ${released.split('').map(s => 6 - s).join(' ')} and leaves the open G ringing`);
    // the bass note must stand clear of the semitones either side of it (higher notes cannot be
    // judged this way: the third harmonic of B is F sharp, a semitone from G), and every chord note must be there
    const clear = (t, n) => tone(x, t, n) - Math.max(tone(x, t, n - 1), tone(x, t, n + 1));
    const present = (t, notes) => Math.min(...notes.map(n => tone(x, t, n))) - Math.max(...notes.map(n => tone(x, t, n)));
    const cb = clear(0.15, 48), gb = clear(1.45, 43), cp = present(0.15, [48, 52, 55, 60, 64]), gp = present(1.45, [43, 47, 50, 55, 59, 67]);
    check('strum: the chords are the chords', cb > 12 && gb > 12 && cp > -30 && gp > -30,
      `bass note stands ${cb.toFixed(0)} dB (C) and ${gb.toFixed(0)} dB (G) above the semitones beside it; weakest chord note is ${(-cp).toFixed(0)} dB and ${(-gp).toFixed(0)} dB under the strongest`);
  }

  // 8. doubling gives two different guitars, left and right
  {
    // six notes, so that the answer does not hang on how the partials of one note happen to line up
    const notes = [[2, 2], [4, 1], [3, 2], [1, 3], [5, 3], [0, 3]];
    const used = [[], []];
    const play = g => {
      const voice = g._voice.bind(g);
      g._voice = (player, s, entry, ...rest) => { used[g.players.indexOf(player)].push(entry.meta.f); return voice(player, s, entry, ...rest); };
      notes.forEach(([s, f], i) => g.pluck(s, f, 90, 0.05 + i * 0.3));
    };
    const need = () => notes.flatMap(([s, f]) => [[s, f - 1], [s, f], [s, f + 1]]);
    const corr = buf => { const L = buf.getChannelData(0), R = buf.getChannelData(1); let a = 0, b = 0, c = 0; for (let i = 0; i < L.length; i++) { a += L[i] * L[i]; b += R[i] * R[i]; c += L[i] * R[i]; } return c / Math.sqrt(a * b); };
    const single = await session(2.4, {}, need, play, { asShipped: true });
    used[0].length = 0;
    const dbl = await session(2.4, { double: true }, need, play);
    const same = used[0].filter((f, i) => f === used[1][i]).length;
    check('doubling: the second guitar never plays the recording the first one plays', used[1].length === notes.length && same === 0 && corr(single.buf) > 0.9 && Math.abs(corr(dbl.buf)) < 0.85,
      `${notes.length} notes, ${same} shared recordings; left/right correlation ${corr(single.buf).toFixed(2)} single, ${corr(dbl.buf).toFixed(2)} doubled (this one moves from run to run with how the two takes line up)`);
  }

  // 9. resonance and room stay small and die away (they are off by default on a dry bank, and still have to behave when turned up)
  {
    const Em = voicing(4, 'min');
    const play = g => { g.setChord(Em, 0); g.strum(1, { vel: 120, when: 0.05 }); g.damp(1.0); };
    const dry = await session(5, {}, () => chordNeed(Em), play);
    const res = await session(5, { resonance: 1 }, () => chordNeed(Em), play);
    const room = await session(5, { room: 0.22 }, () => chordNeed(Em), play);
    const lv = (s, a, b) => dB(rms(s.x, a, b));
    const ringing = lv(dry, 0.5, 0.9);
    const finite = [...res.x.subarray(0, 1000), ...res.x.subarray(res.x.length - 1000)].every(Number.isFinite);
    check('resonance at maximum: quiet next to the strings, and it dies away', finite && lv(res, 1.3, 1.6) < ringing - 15 && lv(res, 4.3, 4.8) < lv(res, 1.3, 1.6) - 15,
      `strings ${ringing.toFixed(0)} dB; after damping, resonance ${lv(res, 1.3, 1.6).toFixed(0)} dB at 0.4 s and ${lv(res, 4.3, 4.8).toFixed(0)} dB at 3.5 s (dry guitar: ${lv(dry, 1.3, 1.6).toFixed(0)} dB)`);
    check('room: a short tail', lv(room, 1.2, 1.4) > lv(dry, 1.2, 1.4) + 6 && lv(room, 2.6, 3.0) < ringing - 55,
      `after damping, room ${lv(room, 1.2, 1.4).toFixed(0)} dB at 0.3 s and ${lv(room, 2.6, 3.0).toFixed(0)} dB at 1.8 s`);
  }

  // 10. before a sample has loaded, its neighbour stands in, in tune
  {
    const { x, g } = await session(1, {}, () => [[2, 3, 80]], g => { g.pluck(2, 4, 80, 0.05); });
    const p = pitch(x, 0.2, g.tuning[2] + 4);
    check('loading: an unloaded fret borrows the nearest loaded one', Math.abs(p.cents) < 9 && p.r > 0.8, `${p.cents.toFixed(1)} cents`);
  }

  // 11. a dry bank comes out as the pickup gave it: one point in the stereo field, nothing added
  if (bank.dry) {
    const A = voicing(9, 'min');
    const { buf, x, g } = await session(3, {}, () => chordNeed(A), g => { g.setChord(A, 0); g.strum(1, { vel: 100, when: 0.05 }); g.damp(1.0); }, { asShipped: true });
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    let apart = 0; for (let i = 0; i < L.length; i++) apart = Math.max(apart, Math.abs(L[i] - R[i]));
    const after = dB(rms(x, 1.6, 2.9)), during = dB(rms(x, 0.3, 0.9));
    check('dry: left and right are the same signal, and nothing rings on after the strings are damped',
      apart < 1e-6 && after < during - 80 && g.p.room === 0 && g.p.resonance === 0,
      `largest difference between left and right ${apart.toExponential(1)}; ${(during - after).toFixed(0)} dB down 0.6 s after damping; room ${g.p.room}, resonance ${g.p.resonance}`);
  }

  // 12. changing bank while running: the next note comes from the new recordings, with the new bank's settings
  {
    const list = await (await fetch(new URL('../bank/banks.json', import.meta.url))).json();
    const other = list.find(b => b.id !== BANK_ID && b.name !== bank.name) || list.find(b => b.id !== BANK_ID);
    if (other) {
      const ctx = new OfflineAudioContext(2, SR * 2, SR);
      const g = await Guitar.create(ctx, BANK);
      await g.switchBank(bankUrl(other.id));
      await load(g, [[3, 2, 80]]);
      g.pluck(3, 2, 80, 0.05);
      const x = mono(await ctx.startRendering());
      const p = pitch(x, 0.2, g.tuning[3] + 2);
      check(`bank change: to ${other.id} and play`, g.bank.id === other.id && Math.abs(p.cents) < 9 && p.r > 0.8 && g.p.room === g.bank.defaults.room && g.hand.maxFret.length === 6,
        `${p.cents.toFixed(1)} cents; room ${g.p.room}, resonance ${g.p.resonance}, ${g.frets} frets`);
    }
  }

  out.push('', failed ? `${failed} FAILED` : 'all passed', `(${((performance.now() - t00) / 1000).toFixed(1)} s)`);
  render();
  return { failed, report: out.join('\n') };
}

// selftest.html?bench leaves the tools on window for one-off measurements instead of running the checks
if (query.has('bench')) {
  window.bench = { session, rms, peak, pitch, tone, dB, chordNeed, voicing, Guitar, SR, BANK, bankUrl };
} else {
  run().catch(err => { out.push('CRASHED: ' + (err.stack || err)); render(); return { failed: 1, report: out.join('\n') }; })
    .then(result => { window.__result = result; });
}
