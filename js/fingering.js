// Where the left hand goes.
//
// Two parts, both pure (no audio): Hand decides which string and fret plays a
// single note, the way Ample's Capo Logic does; voicing() turns a chord name
// into a shape a guitarist would actually hold.

export const TUNING = [40, 45, 50, 55, 59, 64];          // E2 A2 D3 G3 B3 E4
export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

const mod12 = n => ((n % 12) + 12) % 12;

// ------------------------------------------------------------------ single notes

export class Hand {
  constructor({ tuning = TUNING, maxFret = 20, span = 5 } = {}) {
    this.tuning = tuning;
    this.maxFret = maxFret;    // last fret: one number, or one per string
    this.span = span;          // frets one hand position covers
    this.capo = 0;
    this.pos = 1;              // fret under the index finger, counted from the capo
    this.openFirst = false;    // play a note on an open string whenever one has it
    this.last = 2;             // string of the previous note
  }

  limit(s) { return Array.isArray(this.maxFret) ? this.maxFret[s] : this.maxFret; }

  // Every place the note exists on the neck.
  places(midi) {
    const out = [];
    for (let s = 0; s < this.tuning.length; s++) {
      const fret = midi - this.tuning[s];
      if (fret >= this.capo && fret <= this.limit(s)) out.push({ s, fret });
    }
    return out;
  }

  cost({ s, fret }, held, ringing) {
    const r = fret - this.capo;                 // fret as the hand sees it
    const top = this.pos + this.span - 1;
    let c;
    if (r === 0) {
      // open strings are free in first position, a change of colour higher up
      c = this.openFirst ? -50 : this.pos <= 2 ? -0.2 : 2.5;
    } else {
      const reach = r < this.pos ? this.pos - r : r > top ? r - top : 0;
      c = reach * 3 + (reach ? 1 : 0) + r * 0.02;
    }
    if (held?.[s]) c += 20;                     // the string is busy with a held note
    else if (ringing?.[s]) c += 0.4;            // it would cut a note left ringing
    c += Math.abs(s - this.last) * 0.12;        // stay near the string just played
    return c;
  }

  // Pick the string and fret for a note, and move the hand if it has to.
  choose(midi, held, ringing) {
    let best = null, bestCost = Infinity;
    for (const p of this.places(midi)) {
      const c = this.cost(p, held, ringing);
      if (c < bestCost) { bestCost = c; best = p; }
    }
    if (!best) return null;
    this.moveTo(best.fret);
    this.last = best.s;
    return best;
  }

  // Shift the position just far enough to reach a fret.
  moveTo(fret) {
    const r = fret - this.capo;
    if (r <= 0) return;
    const top = this.pos + this.span - 1;
    if (r < this.pos) this.pos = r;
    else if (r > top) this.pos = r - this.span + 1;
  }

  setPosition(pos) {
    const last = Array.isArray(this.maxFret) ? Math.max(...this.maxFret) : this.maxFret;
    this.pos = Math.max(1, Math.min(last - this.capo - this.span + 1, pos));
  }
}

// ------------------------------------------------------------------ chords

export const QUALITIES = {
  maj: { name: '', tones: [0, 4, 7] },
  min: { name: 'm', tones: [0, 3, 7] },
  7: { name: '7', tones: [0, 4, 7, 10] },
  maj7: { name: 'maj7', tones: [0, 4, 7, 11] },
  m7: { name: 'm7', tones: [0, 3, 7, 10] },
  dim: { name: '°', tones: [0, 3, 6] },
  dim7: { name: '°7', tones: [0, 3, 6, 9] },
  m7b5: { name: 'ø7', tones: [0, 3, 6, 10] },
  aug: { name: '+', tones: [0, 4, 8] },
  sus4: { name: 'sus4', tones: [0, 5, 7] },
  sus2: { name: 'sus2', tones: [0, 2, 7] },
  6: { name: '6', tones: [0, 4, 7, 9] },
  m6: { name: 'm6', tones: [0, 3, 7, 9] },
  9: { name: '9', tones: [0, 4, 7, 10, 2] },
};

const X = null;
// Movable shapes, written as frets above the barre. Root on the string named.
const SHAPES = [
  { rootString: 0, forms: {                       // E shapes
    maj: [0, 2, 2, 1, 0, 0], min: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], maj7: [0, 2, 1, 1, 0, 0],
    m7: [0, 2, 0, 0, 0, 0], sus4: [0, 2, 2, 2, 0, 0], 6: [0, 2, 2, 1, 2, 0], m6: [0, 2, 2, 0, 2, 0],
    aug: [0, X, 2, 1, 1, X], dim: [0, 1, 2, 0, X, X], dim7: [0, 1, 2, 0, 2, 0], m7b5: [0, X, 0, 0, -1, X],
    9: [0, 2, 0, 1, 0, 2],
  } },
  { rootString: 1, forms: {                       // A shapes
    maj: [X, 0, 2, 2, 2, 0], min: [X, 0, 2, 2, 1, 0], 7: [X, 0, 2, 0, 2, 0], maj7: [X, 0, 2, 1, 2, 0],
    m7: [X, 0, 2, 0, 1, 0], sus4: [X, 0, 2, 2, 3, 0], sus2: [X, 0, 2, 2, 0, 0], 6: [X, 0, 2, 2, 2, 2],
    m6: [X, 0, 2, 2, 1, 2], aug: [X, 0, 3, 2, 2, X], dim: [X, 0, 1, 2, 1, X], dim7: [X, 0, 1, -1, 1, X],
    m7b5: [X, 0, 1, 0, 1, X], 9: [X, 0, -1, 0, 0, 0],
  } },
  { rootString: 2, forms: {                       // D shapes
    maj: [X, X, 0, 2, 3, 2], min: [X, X, 0, 2, 3, 1], 7: [X, X, 0, 2, 1, 2], maj7: [X, X, 0, 2, 2, 2],
    m7: [X, X, 0, 2, 1, 1], sus4: [X, X, 0, 2, 3, 3], sus2: [X, X, 0, 2, 3, 0], 6: [X, X, 0, 2, 0, 2],
    aug: [X, X, 0, 3, 3, 2], dim: [X, X, 0, 1, 3, 1], dim7: [X, X, 0, 1, 0, 1], m7b5: [X, X, 0, 1, 1, 1],
  } },
  { rootString: 2, forms: {                       // D shapes with the hand below the root
    dim: [X, X, 0, -2, -3, -2],
  } },
];

// Open chords that no movable shape gives. Key: pitch class of the root, then quality.
const OPEN = {
  '0:maj': [X, 3, 2, 0, 1, 0], '0:7': [X, 3, 2, 3, 1, 0], '0:maj7': [X, 3, 2, 0, 0, 0],
  '0:6': [X, 3, 2, 2, 1, 0], '0:sus4': [X, 3, 3, 0, 1, 1], '0:9': [X, 3, 2, 3, 3, 0],
  '7:maj': [3, 2, 0, 0, 0, 3], '7:7': [3, 2, 0, 0, 0, 1], '7:maj7': [3, 2, 0, 0, 0, 2],
  '7:6': [3, 2, 0, 0, 0, 0], '7:sus4': [3, 3, 0, 0, 1, 3],
  '5:maj7': [X, X, 3, 2, 1, 0],
  '11:7': [X, 2, 1, 2, 0, 2],
  '4:aug': [0, 3, 2, 1, 1, 0],
};

// The shape for a chord: frets for strings 6 to 1, -1 for a string left out.
// With a capo the shape is chosen as the player would, relative to the capo.
export function voicing(rootPc, quality, capo = 0, maxFret = 20) {
  const rel = mod12(rootPc - capo);
  const key = `${rel}:${quality}`;
  let shape = OPEN[key];
  // the lowest shape on the neck wins; look past fret 15 only if nothing fits below it
  for (const top of [Math.min(maxFret, 15), maxFret]) {
    if (shape) break;
    let bestLow = Infinity, bestCount = 0;
    for (const { rootString, forms } of SHAPES) {
      const form = forms[quality];
      if (!form) continue;
      for (const barre of [mod12(rel - TUNING[rootString]), mod12(rel - TUNING[rootString]) + 12]) {
        const frets = form.map(f => (f === X ? X : f + barre));
        const used = frets.filter(f => f !== X);
        if (used.some(f => f < 0 || f + capo > top)) continue;
        const low = Math.min(...used.filter(f => f > 0), 99);
        if (low < bestLow || (low === bestLow && used.length > bestCount)) {
          bestLow = low; bestCount = used.length; shape = frets;
        }
      }
    }
  }
  if (!shape) return null;
  return shape.map(f => (f === X ? -1 : f + capo));
}

export function chordName(rootPc, quality) {
  return NOTE_NAMES[mod12(rootPc)] + QUALITIES[quality].name;
}

// Chords of a major key as degrees, including the two colours outside it.
// step: letters above the tonic (for spelling). seventh: the four-note version.
export const DEGREES = [
  { label: 'I', semis: 0, step: 0, triad: 'maj', seventh: 'maj7' },
  { label: 'ii', semis: 2, step: 1, triad: 'min', seventh: 'm7' },
  { label: 'iii', semis: 4, step: 2, triad: 'min', seventh: 'm7' },
  { label: 'III', semis: 4, step: 2, triad: 'maj', seventh: '7', colour: true },
  { label: 'IV', semis: 5, step: 3, triad: 'maj', seventh: 'maj7' },
  { label: '♯iv°', semis: 6, step: 3, triad: 'dim', seventh: 'm7b5', colour: true },
  { label: 'V', semis: 7, step: 4, triad: 'maj', seventh: '7' },
  { label: 'vi', semis: 9, step: 5, triad: 'min', seventh: 'm7' },
  { label: '♭VII', semis: 10, step: 6, triad: 'maj', seventh: 'maj7' },
  { label: 'iv', semis: 5, step: 3, triad: 'min', seventh: 'm6' },
];

// Name a pitch class as the degree of a key would spell it: III of E is G♯, not A♭.
const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'], NATURAL = [0, 2, 4, 5, 7, 9, 11];
export const KEY_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const KEY_LETTER = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];
export function spell(key, step, pc) {
  const letter = (KEY_LETTER[key] + step) % 7;
  const off = mod12(pc - NATURAL[letter]);
  return LETTERS[letter] + ({ 0: '', 1: '♯', 2: '𝄪', 11: '♭', 10: '𝄫' }[off] ?? '?');
}

// ------------------------------------------------------------------ any chord

// Chords by what they contain, in semitones above the root. Where two names fit
// the same notes, the earlier one wins.
export const KINDS = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['5', [0, 7]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['°', [0, 3, 6]], ['+', [0, 4, 8]],
  ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]],
  ['°7', [0, 3, 6, 9]], ['ø7', [0, 3, 6, 10]], ['m(maj7)', [0, 3, 7, 11]], ['7sus4', [0, 5, 7, 10]],
  ['add9', [0, 2, 4, 7]], ['m(add9)', [0, 2, 3, 7]], ['7♭5', [0, 4, 6, 10]], ['7♯5', [0, 4, 8, 10]], ['maj7♯5', [0, 4, 8, 11]],
  ['9', [0, 2, 4, 7, 10]], ['maj9', [0, 2, 4, 7, 11]], ['m9', [0, 2, 3, 7, 10]], ['6/9', [0, 2, 4, 7, 9]], ['m6/9', [0, 2, 3, 7, 9]],
  ['7♭9', [0, 1, 4, 7, 10]], ['7♯9', [0, 3, 4, 7, 10]], ['9sus4', [0, 2, 5, 7, 10]], ['7♯11', [0, 4, 6, 7, 10]], ['maj7♯11', [0, 4, 6, 7, 11]],
  ['7♭13', [0, 4, 7, 8, 10]], ['13', [0, 4, 7, 9, 10]], ['m11', [0, 3, 5, 7, 10]],
  ['11', [0, 2, 4, 5, 7, 10]], ['m11', [0, 2, 3, 5, 7, 10]], ['13', [0, 2, 4, 7, 9, 10]], ['maj13', [0, 2, 4, 7, 9, 11]], ['m13', [0, 2, 3, 7, 9, 10]],
];

// Name a set of pitch classes. The lowest note is the bass; the root is the note
// that gives the plainest name, and a chord may be heard without its fifth.
export function identify(pcs, bass) {
  const set = new Set([...pcs].map(mod12));
  bass = mod12(bass);
  set.add(bass);
  let best = null, bestCost = Infinity;
  for (const root of set) {
    const have = [...set].map(pc => mod12(pc - root)).sort((a, b) => a - b).join();
    KINDS.forEach(([kind, tones], i) => {
      const all = [...tones].sort((a, b) => a - b).join();
      const lean = tones.filter(t => t !== 7).sort((a, b) => a - b).join();
      const third = tones.includes(3) || tones.includes(4);
      const fits = have === all ? 0 : third && have === lean ? 6 : -1;
      if (fits < 0) return;
      const cost = fits + i * 0.1 + (root === bass ? 0 : 3);
      if (cost < bestCost) { bestCost = cost; best = { root, kind, tones }; }
    });
  }
  if (!best) {       // no name for it: it is still a chord, on its bass note
    const notes = [...set].sort((a, b) => mod12(a - bass) - mod12(b - bass));
    return { root: bass, bass, kind: null, tones: notes.map(pc => mod12(pc - bass)), name: notes.map(pc => NOTE_NAMES[pc]).join('·') };
  }
  const sharp = [2, 4, 6, 7, 9, 11, 1].includes(best.root) && !/^m(?!aj)|°|ø/.test(best.kind) || [4, 6, 11, 1, 8].includes(best.root);
  const bassName = (sharp ? ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] : ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'])[bass];
  return { ...best, bass, name: NOTE_NAMES[best.root] + best.kind + (best.root === bass ? '' : '/' + bassName) };
}

// Fingers a shape takes. Frets are counted from the capo, -1 is a string left out.
// With no open string the lowest fret is a barre; neighbouring strings at one fret
// share a finger only when no string above them needs a lower fret.
function fingersFor(f) {
  const fretted = f.filter(x => x > 0);
  if (!fretted.length) return 0;
  const low = Math.min(...fretted), open = f.includes(0);
  let n = open ? 0 : 1;
  for (let s = 0; s < 6; s++) {
    if (f[s] <= 0 || (!open && f[s] === low)) continue;
    let end = s;
    while (end + 1 < 6 && f[end + 1] === f[s]) end++;
    n += f.slice(end + 1).every(x => x < 0 || x >= f[s]) ? 1 : end - s + 1;
    s = end;
  }
  return n;
}

// Find a shape for any set of notes: every way of placing chord tones on the six
// strings within four frets (open strings allowed) is tried, and the easiest full one wins.
function solve(set, bass, root, capo, maxFret) {
  const last = maxFret - capo;
  const open = TUNING.map(t => mod12(t + capo));
  // what leaving a tone out costs: never the root or the bass; the fifth is the first to go
  const missing = pc => { const iv = mod12(pc - root); return iv === 0 || pc === bass ? Infinity : iv === 7 ? 2 : [3, 4, 10, 11].includes(iv) ? 40 : 14; };
  const f = [0, 0, 0, 0, 0, 0];
  const cost = () => {
    const sounding = [];
    for (let s = 0; s < 6; s++) if (f[s] >= 0) sounding.push(s);
    const n = sounding.length;
    if (n < Math.min(3, set.size)) return Infinity;
    const first = sounding[0], top = sounding[n - 1];
    if (mod12(open[first] + f[first]) !== bass) return Infinity;
    const inner = top - first + 1 - n;
    if (inner > 1) return Infinity;
    const have = new Set(sounding.map(s => mod12(open[s] + f[s])));
    let c = 0;
    for (const pc of set) if (!have.has(pc)) c += missing(pc);
    if (c === Infinity) return c;
    const fingers = fingersFor(f);
    if (fingers > 4) return Infinity;
    const fretted = f.filter(x => x > 0), opens = f.filter(x => x === 0).length;
    const low = fretted.length ? Math.min(...fretted) : 0, span = fretted.length ? Math.max(...fretted) - low : 0;
    // how the notes sit against each other: a second between two low strings is mud (unless it is the bass
    // of a slash chord, which is put there on purpose), the same pitch twice is wasted, and a minor ninth
    // over anything but the root grates (the sharp ninth belongs above the third)
    const pitch = sounding.map(s => TUNING[s] + capo + f[s]);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.abs(pitch[j] - pitch[i]), lo = Math.min(pitch[i], pitch[j]);
        if (d === 0) c += 4;
        else if (d <= 2 && j === i + 1 && Math.max(pitch[i], pitch[j]) < 55 && (i > 0 || bass === root)) c += 12;
        else if (d > 1 && d % 12 === 1 && mod12(lo) !== root) c += 6;
      }
    }
    return c + 1.2 * low + 0.8 * span + 1.2 * fingers + (span === 3 && fingers === 4 ? 2 : 0) + 12 * inner + 3 * first + 3 * (5 - top)
      + (low > 4 ? 4 * opens : low > 2 ? 0 : -0.6 * opens);       // open strings ring in the low positions, and sit oddly in the high ones
  };
  let best = null, bestCost = Infinity;
  for (let p = 1; p <= Math.min(12, Math.max(1, last - 3)); p++) {
    const options = open.map(o => {
      const list = [-1];
      if (set.has(o)) list.push(0);
      for (let r = p; r <= Math.min(p + 3, last); r++) if (set.has(mod12(o + r))) list.push(r);
      return list;
    });
    const walk = s => {
      if (s < 6) { for (const o of options[s]) { f[s] = o; walk(s + 1); } return; }
      const c = cost();
      if (c < bestCost) { bestCost = c; best = [...f]; }
    };
    walk(0);
  }
  return best && best.map(x => (x < 0 ? -1 : x + capo));
}

// A shape for any chord, given as pitch classes and the bass note. The chords a
// guitarist knows by heart keep their usual shapes; the rest are worked out.
export function fingerChord(pcs, bass, capo = 0, maxFret = 20) {
  const set = new Set([...pcs].map(mod12));
  bass = mod12(bass ?? [...pcs][0]);
  set.add(bass);
  if (set.size < 2) return null;
  const id = identify(set, bass);
  const quality = id.root === bass ? Object.keys(QUALITIES).find(q => QUALITIES[q].name === id.kind) : undefined;
  const frets = (quality !== undefined && voicing(id.root, quality, capo, maxFret)) || solve(set, bass, id.root, capo, maxFret);
  return frets ? { frets, name: id.name, root: id.root, bass, pcs: [...set] } : null;
}

// A chord written out: "Cmaj9", "F#m7b5", "D/F#", "Bb13", "Em(add9)".
const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const flat = k => k.replace(/[()/]/g, '');
const WRITTEN = new Map(KINDS.map(([kind, tones]) => [flat(kind), tones]).reverse());      // reversed: of two equal names the first is kept
for (const [alias, kind] of [['maj', ''], ['add2', 'add9'], ['madd2', 'madd9'], ['m7♭5', 'ø7'], ['ø', 'ø7'], ['+7', '7♯5'], ['7+', '7♯5'], ['sus', 'sus4'],
  ['7sus', '7sus4'], ['9sus', '9sus4'], ['mmaj', 'mmaj7'], ['2', 'sus2'], ['4', 'sus4']]) WRITTEN.set(alias, WRITTEN.get(kind));
export function parseChord(text) {
  const t = String(text).trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace('6/9', '69');
  const m = /^([A-Ga-g])([#b]?)([^/]*)(?:\/([A-Ga-g])([#b]?))?$/.exec(t);
  if (!m) return null;
  const pc = (letter, acc) => mod12(LETTER_PC[letter.toUpperCase()] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0));
  let k = m[3].replace(/[\s()]/g, '').replace(/^Δ7?/, 'maj7').replace(/^M(?![aAiI])/, 'maj').toLowerCase();
  k = k.replace(/^min/, 'm').replace(/^mi(?=\d|$)/, 'm').replace(/^-/, 'm').replace(/dim/, '°').replace(/aug/, '+').replace(/^o(?=7|$)/, '°')
    .replace(/#/g, '♯').replace(/b(?=\d)/g, '♭');
  const tones = WRITTEN.get(k);
  if (!tones) return null;
  const root = pc(m[1], m[2]), bass = m[4] ? pc(m[4], m[5]) : root;
  return { pcs: [...new Set([...tones.map(i => mod12(root + i)), bass])], bass };
}
