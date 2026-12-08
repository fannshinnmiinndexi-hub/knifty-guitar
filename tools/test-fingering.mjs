// Checks for js/fingering.js.   node tools/test-fingering.mjs
import { Hand, voicing, fingerChord, parseChord, identify, KINDS, QUALITIES, TUNING, NOTE_NAMES, chordName } from '../js/fingering.js';

let failed = 0;
const fail = msg => { failed++; console.log('FAIL', msg); };
const show = v => v.map(f => (f < 0 ? 'x' : f)).join(v.some(f => f > 9) ? '-' : '');

// 1. every chord shape contains only chord tones, has the root in the bass,
//    includes every tone but (at most) the fifth, and fits one hand.
let shapes = 0;
for (const capo of [0, 2, 5]) {
  for (let root = 0; root < 12; root++) {
    for (const [q, { tones }] of Object.entries(QUALITIES)) {
      const v = voicing(root, q, capo);
      const name = `${chordName(root, q)} capo ${capo}`;
      if (!v) { fail(`${name}: no shape`); continue; }
      shapes++;
      const sounding = v.map((f, s) => (f < 0 ? null : TUNING[s] + f)).filter(n => n !== null);
      const pcs = new Set(sounding.map(n => ((n - root) % 12 + 12) % 12));
      for (const pc of pcs) if (!tones.includes(pc)) fail(`${name} ${show(v)}: wrong note, ${pc} above the root`);
      if (((sounding[0] - root) % 12 + 12) % 12 !== 0) fail(`${name} ${show(v)}: root is not in the bass`);
      for (const t of tones) if (t !== 7 && !pcs.has(t)) fail(`${name} ${show(v)}: tone ${t} missing`);
      const fretted = v.filter(f => f > capo);
      if (fretted.length) {
        const low = Math.min(...fretted), span = Math.max(...fretted) - low;
        // one finger per run of neighbouring strings at the same fret (a barre),
        // and with no open strings the lowest fret is one barre
        const open = v.some(f => f === capo);
        let fingers = open ? 0 : 1;
        for (let s = 0; s < 6; s++) {
          if (v[s] <= capo || (!open && v[s] === low)) continue;
          if (s === 0 || v[s - 1] !== v[s]) fingers++;
        }
        if (span > 3) fail(`${name} ${show(v)}: stretch of ${span} frets`);
        if (fingers > 4) fail(`${name} ${show(v)}: needs ${fingers} fingers`);
      }
      if (v.some(f => f >= 0 && f < capo)) fail(`${name} ${show(v)}: fret behind the capo`);
    }
  }
}
console.log(`${shapes} chord shapes checked`);

// 2. the shapes every guitarist expects
const expect = { 'C:maj': 'x32010', 'G:maj': '320003', 'D:maj': 'xx0232', 'A:maj': 'x02220', 'E:maj': '022100',
  'A:min': 'x02210', 'E:min': '022000', 'D:min': 'xx0231', 'F:maj': '133211', 'B:min': 'x24432',
  'F♯:dim': 'xx4212', 'F♯:m7b5': '2x221x', 'B:7': 'x21202', 'E:7': '020100', 'F:maj7': 'xx3210' };
for (const [k, want] of Object.entries(expect)) {
  const [n, q] = k.split(':');
  const got = show(voicing(NOTE_NAMES.indexOf(n), q));
  if (got !== want) fail(`${k}: expected ${want}, got ${got}`);
}
console.log('common shapes:', Object.keys(expect).map(k => { const [n, q] = k.split(':'); return `${n}${QUALITIES[q].name} ${show(voicing(NOTE_NAMES.indexOf(n), q))}`; }).join('  '));

// 3. single notes: a C major scale in first position uses open strings and frets 1 to 3
{
  const hand = new Hand();
  const scale = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67];
  const got = scale.map(m => hand.choose(m));
  const want = [[1, 3], [2, 0], [2, 2], [2, 3], [3, 0], [3, 2], [4, 0], [4, 1], [4, 3], [5, 0], [5, 1], [5, 3]];
  got.forEach((p, i) => { if (p.s !== want[i][0] || p.fret !== want[i][1]) fail(`scale note ${scale[i]}: string ${p.s} fret ${p.fret}, expected string ${want[i][0]} fret ${want[i][1]}`); });
  console.log('C major scale, first position:', got.map(p => `${6 - p.s}/${p.fret}`).join(' '));
}
// 4. the same scale at the seventh position stays within frets 7 to 11, no open strings
{
  const hand = new Hand(); hand.setPosition(7);
  const got = [60, 62, 64, 65, 67, 69, 71, 72].map(m => hand.choose(m));
  if (got.some(p => p.fret < 7 || p.fret > 11)) fail('seventh position scale left the position: ' + got.map(p => p.fret).join(' '));
  console.log('C major scale, seventh position:', got.map(p => `${6 - p.s}/${p.fret}`).join(' '));
}
// 5. two held notes never share a string, and every note of the guitar has a place
{
  const hand = new Hand();
  const a = hand.choose(52); const held = [0, 0, 0, 0, 0, 0]; held[a.s] = 1;
  const b = hand.choose(53, held);
  if (a.s === b.s) fail('E3 and F3 held together landed on one string');
  for (let m = 40; m <= 84; m++) if (!new Hand().choose(m)) fail(`no place for note ${m}`);
}
// 6. with a capo nothing is played behind it
{
  const hand = new Hand(); hand.capo = 3;
  for (let m = 43; m <= 80; m++) { const p = hand.choose(m); if (p && p.fret < 3) fail(`capo 3: note ${m} placed at fret ${p.fret}`); }
}
// 7. any chord: every kind the hand knows, on every root, written out, read back, named and fingered
{
  let count = 0, worked = 0;
  const flat = k => k.replace(/[()]/g, '');
  for (const capo of [0, 3]) {
    for (let root = 0; root < 12; root++) {
      for (const [kind, tones] of KINDS) {
        if (KINDS.find(k => k[0] === kind)[1] !== tones) continue;      // 13 and m11 are listed twice, short and full; a written name means the short one
        const written = NOTE_NAMES[root] + flat(kind), name = `${written} capo ${capo}`;
        const parsed = parseChord(written);
        if (!parsed) { fail(`${name}: the name is not understood`); continue; }
        if (parsed.pcs.length !== tones.length || tones.some(t => !parsed.pcs.includes((root + t) % 12))) fail(`${name}: read as other notes`);
        if (identify(parsed.pcs, parsed.bass).name !== NOTE_NAMES[root] + kind) fail(`${name}: named back as ${identify(parsed.pcs, parsed.bass).name}`);
        const c = fingerChord(parsed.pcs, parsed.bass, capo, 20);
        if (!c) { fail(`${name}: no shape`); continue; }
        count++;
        const v = c.frets, rel = v.map(f => (f < 0 ? -1 : f - capo));
        if (v.some(f => f >= 0 && (f < capo || f > 20))) fail(`${name} ${show(v)}: off the neck`);
        const sounding = v.map((f, s) => (f < 0 ? null : TUNING[s] + f)).filter(n => n !== null);
        const have = new Set(sounding.map(n => ((n - root) % 12 + 12) % 12));
        for (const iv of have) if (!tones.includes(iv)) fail(`${name} ${show(v)}: wrong note, ${iv} above the root`);
        if (((sounding[0] - root) % 12 + 12) % 12 !== 0) fail(`${name} ${show(v)}: root is not in the bass`);
        // the third and the seventh make the chord what it is; the fifth, and in a six-note chord one colour, may go
        for (const t of tones) if ([3, 4, 10, 11].includes(t) && !have.has(t)) fail(`${name} ${show(v)}: the ${t === 3 || t === 4 ? 'third' : 'seventh'} is missing`);
        const gone = tones.filter(t => t !== 7 && !have.has(t)).length;
        if (gone > (tones.length > 5 ? 1 : 0)) fail(`${name} ${show(v)}: ${gone} tones missing besides the fifth`);
        if (QUALITIES[Object.keys(QUALITIES).find(q => QUALITIES[q].name === kind)]) continue;      // a known shape, checked above
        worked++;
        const fretted = rel.filter(f => f > 0);
        if (fretted.length && Math.max(...fretted) - Math.min(...fretted) > 3) fail(`${name} ${show(v)}: stretch of more than three frets`);
        const first = rel.findIndex(f => f >= 0), lastS = rel.length - 1 - [...rel].reverse().findIndex(f => f >= 0);
        if (rel.slice(first, lastS + 1).filter(f => f < 0).length > 1) fail(`${name} ${show(v)}: two strings skipped inside the chord`);
      }
    }
  }
  console.log(`${count} chords by name checked, ${worked} of them worked out by the hand`);
  // slash chords: the bass is the lowest string; and the shapes a guitarist would reach for
  const want = { 'G/B': 'x20003', 'D/F#': '200232', 'C/G': '332010', 'C/E': '032010', 'F/A': 'x03211', 'A/C#': 'x42220', 'Cadd9': 'x32030',
    'Em(add9)': '024000', 'E7#9': '020103', 'Gm9': '353335', 'C6/9': 'x32233', 'Dm9': 'x53555', 'A5': 'x02255', 'F5': '133xxx', 'Bbmaj7': 'x13231' };
  for (const [written, shape] of Object.entries(want)) {
    const p = parseChord(written), c = p && fingerChord(p.pcs, p.bass);
    if (!c) fail(`${written}: no shape`);
    else if (show(c.frets) !== shape) fail(`${written}: expected ${shape}, got ${show(c.frets)}`);
    else if ((TUNING[c.frets.findIndex(f => f >= 0)] + c.frets.find(f => f >= 0)) % 12 !== p.bass) fail(`${written}: bass is not the lowest string`);
  }
  // names as people write them
  for (const [a, b] of [['BbM7', 'Bbmaj7'], ['Emin', 'Em'], ['F#-7', 'F#m7'], ['Asus', 'Asus4'], ['Dø', 'Dm7b5'], ['Go7', 'Gdim7'], ['Caug', 'C+'], ['CΔ', 'Cmaj7'], ['c', 'C'], ['Am7/G', 'Am/G']]) {
    const x = parseChord(a), y = parseChord(b);
    if (!x || !y || [...x.pcs].sort().join() !== [...y.pcs].sort().join() || x.bass !== y.bass) fail(`"${a}" and "${b}" should be the same chord`);
  }
  // notes with no name are still a chord
  const odd = fingerChord([0, 1, 6], 0);
  if (!odd) fail('C D♭ G♭: no shape'); else console.log('a chord with no name:', odd.name, show(odd.frets));
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
