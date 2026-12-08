// Checks the C++ hand (source/fingering.h) against js/fingering.js: the same chords and the same run of
// notes through both, line for line.
//   node port_test.mjs path/to/port_test.exe
import { execFileSync } from 'node:child_process';
import { Hand, fingerChord, identify } from '../../js/fingering.js';

const exe = process.argv[2];
if (!exe) { console.error('usage: node port_test.mjs path/to/port_test.exe'); process.exit(1); }
const run = what => execFileSync(exe, [what], { maxBuffer: 1 << 28, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);

function compare(what, mine) {
  const theirs = run(what);
  let bad = 0;
  for (let i = 0; i < Math.max(mine.length, theirs.length); i++)
    if (mine[i] !== theirs[i] && bad++ < 8) console.log(`  line ${i + 1}: js "${mine[i]}"  c++ "${theirs[i]}"`);
  console.log(`${what}: ${mine.length} lines, ${bad} differ`);
  return bad;
}

const chords = [];
for (let mask = 1; mask < 4096; mask++) {
  let bits = 0;
  for (let i = 0; i < 12; i++) bits += (mask >> i) & 1;
  if (bits < 2 || bits > 6) continue;
  for (let bass = 0; bass < 12; bass++) {
    if (!((mask >> bass) & 1)) continue;
    const pcs = [];
    for (let k = 0; k < 12; k++) { const pc = (bass + k) % 12; if ((mask >> pc) & 1) pcs.push(pc); }
    for (const capo of [0, 3]) {
      const c = fingerChord(pcs, bass, capo, capo ? 22 : 20);
      chords.push(`${mask} ${bass} ${capo}:` + (c ? ` ${c.frets.join(' ')} | ${identify(new Set(pcs), bass).root}` : ' none'));
    }
  }
}

let seed = 12345;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const hand = new Hand({ maxFret: [20, 21, 22, 20, 21, 22] });
const notes = [];
for (let i = 0; i < 20000; i++) {
  if (i % 500 === 0) { hand.capo = Math.floor(rnd() * 6); hand.setPosition(1 + Math.floor(rnd() * 12)); hand.openFirst = rnd() < 0.3; }
  const midi = 38 + Math.floor(rnd() * 52);
  const held = [], ringing = [];
  for (let s = 0; s < 6; s++) { held[s] = rnd() < 0.15; ringing[s] = rnd() < 0.3; }
  const p = hand.choose(midi, held, ringing);
  notes.push(p ? `${midi}: ${p.s} ${p.fret} pos ${hand.pos}` : `${midi}: none`);
}

const bad = compare('chords', chords) + compare('hand', notes);
process.exit(bad ? 1 : 0);
