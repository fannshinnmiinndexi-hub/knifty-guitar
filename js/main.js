// The page: draws the neck, and turns mouse, keyboard and MIDI into gestures for the guitar.

import { Guitar } from './engine.js';
import { voicing, fingerChord, parseChord, identify, DEGREES, QUALITIES, KEY_NAMES, NOTE_NAMES, spell } from './fingering.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const noteName = m => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
const ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const remembered = key => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* a private window: nothing is kept */ } };

const state = { mode: 'chords', key: 0, sevenths: false, chord: -1, custom: null, touch: 84, base: 48, autostrum: true, palm: false, ring: false };
const ctx = new AudioContext({ latencyHint: 'interactive' });
const bankUrl = id => new URL(`../bank/${id}/`, import.meta.url).href;
let guitar, banks;
try {
  // every guitar the page can play: bank/banks.json, written by tools/build-bank.mjs
  banks = await (await fetch(new URL('../bank/banks.json', import.meta.url))).json();
  const asked = new URLSearchParams(location.search).get('bank') || remembered('guitar.bank');
  guitar = await Guitar.create(ctx, bankUrl((banks.find(b => b.id === asked) || banks[0]).id));
} catch (err) {
  $('load').textContent = location.protocol === 'file:' ? 'Open this through the server: run play.cmd' : 'The sample bank did not load';
  $('load').classList.add('warn');
  throw err;
}
window.guitar = guitar;        // for poking at it from the console

// ------------------------------------------------------------------ loading and waking

// The neck is playable as soon as a thin skeleton of it is in; the rest follows, up to a memory budget.
// Recordings beyond the budget load the first time they are played. Every bank has its own store.
function watchStore() {
  const store = guitar.store, el = $('load');
  el.classList.remove('ok', 'warn'); el.textContent = 'Loading…'; el.title = '';
  store.onprogress = (ready, total) => {
    if (store !== guitar.store) return;
    el.textContent = store.idle ? `${ready} of ${total} recordings in memory` : `Loading ${ready} / ${total}`;
    el.title = store.idle && ready < total ? 'The others load the first time you play them.' : '';
  };
  store.warm().then(() => { if (store === guitar.store) el.classList.add('ok'); });
}

const wake = () => { if (ctx.state !== 'running') ctx.resume(); };
const showWake = () => { $('wake').hidden = ctx.state === 'running'; };
ctx.addEventListener('statechange', showWake);
showWake();

// ------------------------------------------------------------------ the neck

const cv = $('neck'), g2 = cv.getContext('2d');
let W = 0, H = 0, geo = null, raf = 0;
const vis = [null, null, null, null, null, null];        // what each string is doing, for drawing
const WOUND = '#c9a36b', PLAIN = '#dcdcd4', ACCENT = '#f0a34a', COOL = '#86bccb', TEXT = '#ece4d6', DIM = '#9c9080';
const THICK = [2.7, 2.3, 1.9, 1.5, 1.2, 1.0];
const RING = [2.2, 2.0, 1.7, 1.4, 1.1, 0.9];             // seconds a string visibly rings

function layout() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  W = r.width; H = r.height;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  const x0 = 60, bridge = W - 36, frets = guitar.frets;
  const scale = (bridge - x0) * 0.74 / (1 - 2 ** (-frets / 12));
  const fretX = n => x0 + scale * (1 - 2 ** (-n / 12));     // real fret spacing
  const top = 30, bottom = H - 46, gap = (bottom - top) / 5;
  const neckEnd = fretX(frets) + 8;
  geo = {
    x0, bridge, fretX, top, bottom, gap, neckEnd, frets,
    stringY: s => top + (5 - s) * gap,                      // high e on top, as in tablature
    fingerX: f => fretX(f) - (fretX(f) - fretX(f - 1)) * 0.4,
    hole: { x: neckEnd + (bridge - neckEnd) * 0.44, y: (top + bottom) / 2, r: Math.min((bottom - top) / 2 + 10, (bridge - neckEnd) * 0.36) },
  };
  kick();
}

function amplitude(v, now) {
  if (!v) return 0;
  let a = v.amp * Math.exp(-(now - v.t0) / 1000 / v.tau);
  if (v.rel != null) a *= Math.exp(-(now - v.rel) / 70);
  return a;
}

function rounded(x, y, w, h, r) { g2.beginPath(); g2.roundRect(x, y, w, h, r); }

function draw(now) {
  const { x0, bridge, fretX, top, bottom, gap, neckEnd, frets, stringY, fingerX, hole } = geo;
  const capo = guitar.capo, mid = (top + bottom) / 2, bank = guitar.bank;
  g2.clearRect(0, 0, W, H);

  // body, with a sound hole or with the pickups the bank was recorded through
  g2.fillStyle = '#211b15'; rounded(neckEnd - 6, top - 22, bridge + 26 - (neckEnd - 6), bottom - top + 44, 14); g2.fill();
  if (bank.pickups) {
    for (const pk of bank.pickups) {
      const x = neckEnd + (bridge - neckEnd) * pk.at, w = pk.kind === 'humbucker' ? 30 : 14;
      g2.fillStyle = pk.on ? '#2e2720' : '#17130f'; rounded(x - w / 2, top - 13, w, bottom - top + 26, 6); g2.fill();
      g2.strokeStyle = pk.on ? 'rgba(240,163,74,0.8)' : '#3b3026'; g2.lineWidth = 1.5; g2.stroke();
      g2.fillStyle = pk.on ? '#d8cfbb' : '#5a4e41';
      for (const dx of pk.kind === 'humbucker' ? [-7, 7] : [0]) for (let s = 0; s < 6; s++) { g2.beginPath(); g2.arc(x + dx, stringY(s), 2.6, 0, Math.PI * 2); g2.fill(); }
    }
  } else {
    g2.fillStyle = '#0b0907'; g2.beginPath(); g2.arc(hole.x, hole.y, hole.r, 0, Math.PI * 2); g2.fill();
    g2.lineWidth = 1.5;
    for (const [k, a] of [[7, 0.5], [12, 0.22], [15, 0.4]]) { g2.strokeStyle = `rgba(240,163,74,${a})`; g2.beginPath(); g2.arc(hole.x, hole.y, hole.r + k, 0, Math.PI * 2); g2.stroke(); }
  }
  g2.fillStyle = '#3b3026'; rounded(bridge - 5, top - 14, 16, bottom - top + 28, 4); g2.fill();
  g2.fillStyle = '#d8cfbb'; g2.fillRect(bridge - 1, top - 8, 2.5, bottom - top + 16);

  // neck
  const grad = g2.createLinearGradient(0, top - 16, 0, bottom + 16);
  grad.addColorStop(0, '#30251d'); grad.addColorStop(1, '#271e17');
  g2.fillStyle = grad; rounded(x0 - 14, top - 16, neckEnd - x0 + 14, bottom - top + 32, 6); g2.fill();
  g2.fillStyle = '#5a4e41';
  for (const n of [3, 5, 7, 9, 15, 17, 19, 21]) if (n <= frets) { g2.beginPath(); g2.arc((fretX(n) + fretX(n - 1)) / 2, mid, 4.5, 0, Math.PI * 2); g2.fill(); }
  for (const dy of [-gap, gap]) { g2.beginPath(); g2.arc((fretX(12) + fretX(11)) / 2, mid + dy, 4.5, 0, Math.PI * 2); g2.fill(); }
  g2.strokeStyle = '#b9ac93'; g2.lineWidth = 2;
  for (let n = 1; n <= frets; n++) { g2.beginPath(); g2.moveTo(fretX(n), top - 14); g2.lineTo(fretX(n), bottom + 14); g2.stroke(); }
  g2.fillStyle = '#e8dfc9'; g2.fillRect(x0 - 4, top - 15, 5, bottom - top + 30);

  // hand position (melody)
  if (state.mode === 'melody') {
    const a = fretX(capo + guitar.hand.pos - 1), b = fretX(Math.min(frets, capo + guitar.hand.pos + guitar.hand.span - 1));
    g2.fillStyle = 'rgba(134,188,203,0.13)'; rounded(a + 1, top - 15, b - a - 1, bottom - top + 30, 5); g2.fill();
    g2.strokeStyle = 'rgba(134,188,203,0.55)'; g2.lineWidth = 1; g2.stroke();
  }

  // capo
  if (capo > 0) { g2.fillStyle = '#8d8475'; rounded(fretX(capo) - 11, top - 20, 8, bottom - top + 40, 4); g2.fill(); }

  // strings
  const startOf = s => (capo > 0 ? fretX(capo) - 7 : x0 - 2);
  for (let s = 0; s < 6; s++) {
    const y = stringY(s), v = vis[s], a = amplitude(v, now);
    g2.strokeStyle = s < bank.wound ? WOUND : PLAIN; g2.lineWidth = THICK[s]; g2.globalAlpha = 0.92;
    const from = v && a > 0.12 ? (v.fret > capo ? fretX(v.fret) : startOf(s)) : null;
    g2.beginPath(); g2.moveTo(x0 - 14, y); g2.lineTo(from ?? bridge, y); g2.stroke();
    if (from != null) {
      const mx = (from + bridge) / 2, ph = now * 0.05 * (1 + s * 0.17);
      g2.globalAlpha = 0.5;
      for (let k = 0; k < 3; k++) {
        g2.beginPath(); g2.moveTo(from, y);
        g2.quadraticCurveTo(mx, y + 2 * a * Math.sin(ph + k * 2.094), bridge, y); g2.stroke();
      }
    }
    g2.globalAlpha = 1;
  }

  // fingers
  g2.textAlign = 'center'; g2.textBaseline = 'middle';
  const dot = (s, fret, lit, colour) => {
    const y = stringY(s);
    if (fret > capo) {
      const x = fingerX(fret);
      if (lit > 0.02) { g2.shadowColor = colour; g2.shadowBlur = 14 * lit; }
      g2.fillStyle = lit > 0.02 ? colour : TEXT; g2.globalAlpha = lit > 0.02 ? 0.55 + 0.45 * lit : 0.9;
      g2.beginPath(); g2.arc(x, y, 8, 0, Math.PI * 2); g2.fill();
      g2.shadowBlur = 0; g2.globalAlpha = 1;
    } else {
      g2.strokeStyle = lit > 0.02 ? colour : DIM; g2.lineWidth = 1.8;
      g2.beginPath(); g2.arc(x0 - 27, y, 5.5, 0, Math.PI * 2); g2.stroke();
    }
  };
  for (let s = 0; s < 6; s++) {
    const v = vis[s], lit = v ? clamp(amplitude(v, now) / v.amp, 0, 1) : 0;
    const held = state.mode === 'chords' && guitar.chord ? guitar.chord[s] : null;
    if (held != null && held < 0) {
      g2.fillStyle = DIM; g2.font = '13px system-ui, sans-serif'; g2.fillText('×', x0 - 27, stringY(s));
    } else if (held != null) {
      dot(s, held, v && v.fret === held ? lit : 0, ACCENT);
    }
    if (v && lit > 0.02 && (held == null || v.fret !== held)) dot(s, v.fret, lit, state.mode === 'melody' ? COOL : ACCENT);
  }

  // labels
  g2.fillStyle = DIM; g2.font = '11px ui-monospace, Consolas, monospace';
  ['E', 'A', 'D', 'G', 'B', 'e'].forEach((n, s) => g2.fillText(n, 11, stringY(s)));
  for (const n of [3, 5, 7, 9, 12, 15, 17, 19, 21]) if (n <= frets) g2.fillText(String(n), (fretX(n) + fretX(n - 1)) / 2, bottom + 32);
  g2.fillText('strum here', hole.x, bottom + 32);
}

function frame(now) {
  draw(now);
  raf = vis.some(v => v && amplitude(v, now) > 0.05) ? requestAnimationFrame(frame) : 0;
}
function kick() { if (!raf && geo) raf = requestAnimationFrame(frame); }

new ResizeObserver(layout).observe(cv);

// what the engine does, shown on the neck and in the line under it
let quiet = 0;                                  // readout holds a strum line until this time
const after = (when, fn) => setTimeout(fn, Math.max(0, (when - ctx.currentTime) * 1000));
guitar.on((type, d) => {
  if (type === 'pluck') {
    after(d.when, () => {
      const short = d.art === 'palm' ? 0.13 : d.art === 'dead' ? 0.035 : RING[d.s] * (1 - d.fret * 0.02);
      vis[d.s] = { fret: d.fret, t0: performance.now(), amp: 2 + d.vel / 127 * 5.5, tau: short, rel: null };
      if (performance.now() > quiet) readNote(d);
      kick();
    });
  } else if (type === 'release') {
    after(d.when, () => { if (vis[d.s]) vis[d.s].rel ??= performance.now(); kick(); });
  } else if (type === 'bank') {
    applyBank();
  } else {
    $('pos').textContent = guitar.hand.pos;
    kick();
  }
});

const ART = { palm: 'palm mute', dead: 'dead note', hammer: 'hammer-on', pull: 'pull-off', slide: 'slide' };
function readNote(d) {
  const open = d.fret === guitar.capo;
  const parts = [`<b>${ORD[6 - d.s]} string</b>`, open ? 'open' : `fret ${d.fret}`, `<b>${noteName(guitar.tuning[d.s] + d.fret)}</b>`];
  const layers = guitar.bank.layers;
  if (d.layer != null && layers.length > 1) parts.push(`${layers[d.layer]} layer`);
  if (d.layer != null && guitar.store.takes(d.s, d.fret, d.layer).length > 1) parts.push(`take ${d.take + 1} of ${d.takes}`);
  // which recording is behind the note, when it is not the place's own
  if (d.shift) parts.push(`recording of ${d.sampleFret != null ? 'fret ' + d.sampleFret : noteName(d.sampleMidi)}, re-pitched`);
  if (ART[d.art]) parts.push(`<span class="tag">${ART[d.art]}</span>`);
  $('readout').innerHTML = parts.join(' · ');
}

// ------------------------------------------------------------------ mouse and touch on the neck

const touchVel = (spread = 6) => clamp(Math.round(state.touch + (Math.random() * 2 - 1) * spread), 1, 127);
let drag = null;

function hit(e) {
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const s = clamp(Math.round(5 - (y - geo.top) / geo.gap), 0, 5);
  let fret = 0;
  while (fret < geo.frets && x > geo.fretX(fret)) fret++;
  return { x, y, s, fret: Math.max(fret, guitar.capo), onNeck: x < geo.neckEnd };
}

cv.addEventListener('pointerdown', e => {
  wake();
  const h = hit(e);
  cv.setPointerCapture(e.pointerId);
  if (draft && h.onNeck) { placeFinger(h); return; }
  drag = { onNeck: h.onNeck, s: h.s, fret: h.fret, y: h.y, t: e.timeStamp };
  if (h.onNeck) guitar.pluck(h.s, h.fret, touchVel());
  else guitar.pick(h.s, touchVel());
});
cv.addEventListener('pointermove', e => {
  if (!drag) return;
  const h = hit(e);
  if (drag.onNeck) {
    if (h.s !== drag.s) {                       // onto another string: a new pluck
      if (!state.ring) guitar.release(drag.s);
      guitar.pluck(h.s, h.fret, touchVel());
    } else if (h.fret !== drag.fret) {          // along the string: slide
      guitar.legato(h.s, h.fret, touchVel(), undefined, { kind: 'slide' });
    }
    drag.s = h.s; drag.fret = h.fret;
  } else if (h.y !== drag.y) {                  // across the strings: each one crossed is picked
    const speed = Math.abs(h.y - drag.y) / Math.max(1, e.timeStamp - drag.t);
    const vel = clamp(36 + speed * 60, 28, 127);
    const crossed = [];
    for (let s = 0; s < 6; s++) { const ys = geo.stringY(s); if ((drag.y - ys) * (h.y - ys) <= 0 && drag.y !== ys) crossed.push(s); }
    if (h.y > drag.y) crossed.reverse();        // moving down the screen meets the high strings first
    crossed.forEach((s, i) => guitar.pick(s, vel + (Math.random() * 8 - 4), guitar.now() + i * 0.004));
    drag.y = h.y; drag.t = e.timeStamp;
  }
});
const lift = () => { if (drag?.onNeck && !state.ring) guitar.release(drag.s); drag = null; };
cv.addEventListener('pointerup', lift);
cv.addEventListener('pointercancel', lift);

// ------------------------------------------------------------------ chords

const pads = [];
function buildPads() {
  const box = $('pads');
  box.textContent = '';
  pads.length = 0;
  DEGREES.forEach((d, i) => {
    const root = (state.key + d.semis) % 12, quality = state.sevenths ? d.seventh : d.triad;
    const frets = voicing(root, quality, guitar.capo, guitar.frets);
    const name = spell(state.key, d.step, root) + QUALITIES[quality].name;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pad' + (d.colour ? ' colour' : '') + (i === state.chord ? ' on' : '');
    b.innerHTML = `<span class="num">${(i + 1) % 10}</span><span class="deg">${d.label}</span><span class="name">${name}</span><span class="shape">${frets.map(f => (f < 0 ? 'x' : f)).join(frets.some(f => f > 9) ? '·' : '')}</span>`;
    b.addEventListener('click', () => { wake(); selectChord(i, true); b.blur(); });
    box.append(b);
    pads.push({ frets, name, el: b });
  });
  if (state.custom && state.custom.pcs) state.custom = fingerChord(state.custom.pcs, state.custom.bass, guitar.capo, guitar.frets);    // the capo or the neck changed
  if (state.mode === 'chords' && current()) guitar.setChord(current().frets);
}

// The chord in the hand: one of the pads, or any other chord, held by its notes or its name.
const current = () => (state.chord >= 0 ? pads[state.chord] : state.custom);

function selectChord(i, sound) {
  state.chord = i; state.custom = null;
  $('any').value = ''; $('any').classList.remove('bad');
  pads.forEach((p, k) => p.el.classList.toggle('on', k === i));
  if (mine.length) buildMine();
  guitar.setChord(pads[i].frets);
  if (sound && state.autostrum) strum(1, state.touch);
  else readChord('');
}

// Any chord at all, from the notes in it. The hand works out a shape (js/fingering.js).
function holdChord(pcs, bass, sound) {
  const found = fingerChord(pcs, bass, guitar.capo, guitar.frets);
  if (!found) return false;
  state.chord = -1; state.custom = found;
  pads.forEach(p => p.el.classList.remove('on'));
  if (mine.length) buildMine();
  $('any').value = found.name; $('any').classList.remove('bad');
  guitar.setChord(found.frets);
  if (sound && state.autostrum) strum(1, state.touch);
  else readChord('');
  return true;
}
$('any').addEventListener('keydown', e => {
  if (e.key === 'Escape') return e.target.blur();
  if (e.key !== 'Enter') return;
  wake();
  const chord = parseChord(e.target.value), ok = !!chord && holdChord(chord.pcs, chord.bass, true);
  e.target.classList.toggle('bad', !ok);
  if (ok) e.target.blur();                    // back to the playing keys
});

// ------------------------------------------------------------------ your own chords

// Click a shape onto the neck, name it, keep it. Kept in this browser (in the plugin: on this computer).
const mine = (() => { try { return JSON.parse(remembered('guitar.mine') || '[]').filter(c => Array.isArray(c.frets) && c.frets.length === 6); } catch { return []; } })();
let draft = null;                                    // the shape being made, or null
const shapeText = f => f.map(x => (x < 0 ? 'x' : x)).join(f.some(x => x > 9) ? '·' : '');
function nameOf(frets) {
  const notes = frets.map((f, s) => (f < 0 ? null : guitar.tuning[s] + f)).filter(n => n != null);
  return notes.length < 2 ? shapeText(frets) : identify(notes.map(n => n % 12), notes[0] % 12).name;
}
function showDraft() {
  guitar.setChord(draft);
  $('mine-name').placeholder = nameOf(draft);
  quiet = performance.now() + 160;
  $('readout').innerHTML = `<b>${esc(nameOf(draft))}</b> · ${shapeText(draft)} · <span class="tag">making a chord</span>`;
  kick();
}
function startDraft() {
  draft = (current() ? current().frets : guitar.tuning.map(() => guitar.capo)).slice();
  $('maker').hidden = false; $('make').classList.add('on');
  $('mine-name').value = '';
  showDraft();
}
function endDraft() {
  draft = null;
  $('maker').hidden = true; $('make').classList.remove('on');
  guitar.setChord(state.mode === 'chords' && current() ? current().frets : null);
  readChord('');
}
function placeFinger(h) {
  const open = h.x < geo.x0 || h.fret <= guitar.capo;          // left of the nut, or on the capo: the open string
  const fret = open ? guitar.capo : h.fret;
  draft[h.s] = draft[h.s] === fret ? -1 : fret;                 // the same place again leaves the string out
  showDraft();
  if (draft[h.s] >= 0) guitar.pluck(h.s, draft[h.s], touchVel());
}
function buildMine() {
  const box = $('mine');
  box.textContent = '';
  box.hidden = !mine.length;
  mine.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pad' + (state.chord < 0 && state.custom && state.custom.mine === i ? ' on' : '');
    b.innerHTML = `<span class="deg">mine</span><span class="name">${esc(c.name)}</span><span class="shape">${shapeText(c.frets)}</span><span class="del" title="Forget this chord">×</span>`;
    b.addEventListener('click', e => {
      b.blur();
      if (e.target.classList.contains('del')) { mine.splice(i, 1); remember('guitar.mine', JSON.stringify(mine)); buildMine(); return; }
      wake(); holdMine(i, true);
    });
    box.append(b);
  });
}
function holdMine(i, sound) {
  const c = mine[i];
  state.chord = -1; state.custom = { frets: c.frets.slice(), name: c.name, mine: i };
  pads.forEach(p => p.el.classList.remove('on'));
  $('any').value = ''; $('any').classList.remove('bad');
  buildMine();
  guitar.setChord(state.custom.frets);
  if (sound && state.autostrum) strum(1, state.touch);
  else readChord('');
}
$('make').addEventListener('click', e => { e.target.blur(); if (draft) endDraft(); else startDraft(); });
$('mine-cancel').addEventListener('click', e => { e.target.blur(); endDraft(); });
function keepDraft() {
  if (!draft || draft.every(f => f < 0)) return;
  mine.push({ name: $('mine-name').value.trim() || nameOf(draft), frets: draft.slice() });
  remember('guitar.mine', JSON.stringify(mine));
  const i = mine.length - 1;
  draft = null; $('maker').hidden = true; $('make').classList.remove('on');
  holdMine(i, false);
}
$('mine-save').addEventListener('click', e => { e.target.blur(); keepDraft(); });
$('mine-name').addEventListener('keydown', e => { if (e.key === 'Enter') { keepDraft(); e.target.blur(); } else if (e.key === 'Escape') e.target.blur(); });

function readChord(what) {
  const p = current();
  if (!p) return;
  quiet = performance.now() + 160;
  $('readout').innerHTML = `<b>${p.name}</b> · ${p.frets.map(f => (f < 0 ? 'x' : f)).join(' ')}${what ? ` · <span class="tag">${what}</span>` : ''}`;
}

function strum(dir, vel, art, from = 0) {
  guitar.strum(dir, { vel: clamp(vel + (Math.random() * 10 - 5), 1, 127), art, from });
  if (current()) readChord(art === 'dead' ? 'muted strum' : dir > 0 ? 'down ↓' : 'up ↑');
  else { quiet = performance.now() + 160; $('readout').innerHTML = `open strings · <span class="tag">${art === 'dead' ? 'muted strum' : dir > 0 ? 'down ↓' : 'up ↑'}</span>`; }
}

KEY_NAMES.forEach((n, i) => $('key').add(new Option(n + ' major', i)));
$('key').addEventListener('change', e => { state.key = Number(e.target.value); buildPads(); e.target.blur(); });
$('sevenths').addEventListener('change', e => { state.sevenths = e.target.checked; buildPads(); e.target.blur(); });
$('autostrum').addEventListener('change', e => { state.autostrum = e.target.checked; e.target.blur(); });
function setCapo(c) {
  guitar.setCapo(c);
  $('capo').textContent = guitar.capo;
  buildPads();
  drawPiano();
}
$('capo-down').addEventListener('click', e => { setCapo(guitar.capo - 1); e.target.blur(); });
$('capo-up').addEventListener('click', e => { setCapo(guitar.capo + 1); e.target.blur(); });

// ------------------------------------------------------------------ melody

const LOWER = ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash'];
const UPPER = ['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP', 'BracketLeft'];
const CAP = code => code.replace(/^Key|^Digit/, '').replace('Comma', ',').replace('Period', '.').replace('Semicolon', ';').replace('Slash', '/').replace('BracketLeft', '[');
const semisOf = new Map();
LOWER.forEach((c, i) => semisOf.set(c, i));
UPPER.forEach((c, i) => semisOf.set(c, i + 12));
const sounding = new Map();                     // key code -> midi it started

function drawPiano() {
  const box = $('piano');
  box.textContent = '';
  const labels = new Map();
  for (const [code, semis] of semisOf) labels.set(semis, [...(labels.get(semis) || []), CAP(code)]);
  const whites = [...labels.keys()].filter(s => ![1, 3, 6, 8, 10].includes(s % 12)).sort((a, b) => a - b);
  const w = 100 / whites.length;
  const lo = guitar.tuning[0] + guitar.capo, hi = guitar.tuning[5] + guitar.frets;
  const key = (semis, cls, left, width) => {
    const midi = state.base + semis, el = document.createElement('div');
    el.className = cls + (midi < lo || midi > hi ? ' off' : '');
    el.style.left = left + '%'; el.style.width = width + '%';
    el.dataset.midi = midi;
    el.innerHTML = `<span>${labels.get(semis).join(' ')}</span>${midi % 12 === 0 ? `<small>${noteName(midi)}</small>` : ''}`;
    box.append(el);
  };
  whites.forEach((s, i) => key(s, 'white', i * w, w));
  whites.forEach((s, i) => { if (labels.has(s + 1) && [0, 2, 5, 7, 9].includes(s % 12)) key(s + 1, 'black', (i + 1) * w - w * 0.31, w * 0.62); });
  $('oct').textContent = noteName(state.base);
}
const lightKey = (midi, on) => document.querySelectorAll(`#piano [data-midi="${midi}"]`).forEach(el => el.classList.toggle('down', on));

function melodyOn(id, midi, vel) {
  if (sounding.has(id)) return;
  if (!guitar.noteOn(midi, vel)) return;
  sounding.set(id, midi); lightKey(midi, true);
}
function melodyOff(id) {
  const midi = sounding.get(id);
  if (midi === undefined) return;
  sounding.delete(id); guitar.noteOff(midi); lightKey(midi, false);
}

function setPosition(p) { guitar.hand.setPosition(p); $('pos').textContent = guitar.hand.pos; kick(); }
$('pos-down').addEventListener('click', e => { setPosition(guitar.hand.pos - 1); e.target.blur(); });
$('pos-up').addEventListener('click', e => { setPosition(guitar.hand.pos + 1); e.target.blur(); });
function setOctave(base) { state.base = clamp(base, 36, 60); drawPiano(); }
$('oct-down').addEventListener('click', e => { setOctave(state.base - 12); e.target.blur(); });
$('oct-up').addEventListener('click', e => { setOctave(state.base + 12); e.target.blur(); });
$('openfirst').addEventListener('change', e => { guitar.hand.openFirst = e.target.checked; e.target.blur(); });

// ------------------------------------------------------------------ switches and sliders

function segmented(id, onpick) {
  const box = $(id);
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    for (const o of box.children) o.classList.toggle('on', o === b);
    onpick(b.dataset.v); b.blur();
  });
  return v => { for (const o of box.children) o.classList.toggle('on', o.dataset.v === v); onpick(v); };
}
const setMode = segmented('mode', mode => {
  state.mode = mode;
  $('panel-chords').hidden = mode !== 'chords';
  $('panel-melody').hidden = mode !== 'melody';
  for (const id of [...sounding.keys()]) melodyOff(id);
  zone.clear(); owner.fill(null);
  if (draft) { draft = null; $('maker').hidden = true; $('make').classList.remove('on'); }
  guitar.setChord(mode === 'chords' && current() ? current().frets : null);
  kick();
});
segmented('legato', v => guitar.set({ legato: v }));
segmented('cycle', v => guitar.set({ cycle: v }));

const applyPalm = held => guitar.set({ articulation: state.palm || held ? 'palm' : 'sustain' });
$('palm').addEventListener('change', e => { state.palm = e.target.checked; applyPalm(false); e.target.blur(); });
const applyRing = held => { const on = state.ring || held; if (guitar.p.letRing && !on) { guitar.set({ letRing: false }); guitar.ringOff(); } else guitar.set({ letRing: on }); };
$('ring').addEventListener('change', e => { state.ring = e.target.checked; applyRing(false); e.target.blur(); });
$('double').addEventListener('change', e => { guitar.set({ double: e.target.checked }); e.target.blur(); });

function slider(id, apply) {
  const el = $(id);
  el.addEventListener('input', () => apply(Number(el.value)));
  el.addEventListener('change', () => el.blur());
  apply(Number(el.value));
}
// the touch a velocity plays: the sampled layer's name, or the number where there is one layer only
const touchName = v => (guitar.bank.layers.length > 1 ? guitar.bank.layers[guitar.layerFor(v)] : String(v));
// room and resonance start where the bank puts them (a pickup signal has neither)
const showSound = () => { $('room').value = Math.round(guitar.p.room * 100); $('resonance').value = Math.round(guitar.p.resonance * 100); };
showSound();
slider('touch', v => { state.touch = v; $('touch-out').textContent = touchName(v); });
slider('strum', v => { guitar.set({ strumTime: v / 1000 }); $('strum-out').textContent = v + ' ms'; });
slider('room', v => guitar.set({ room: v / 100 }));
slider('resonance', v => guitar.set({ resonance: v / 100 }));
slider('volume', v => guitar.set({ volume: v / 100 }));

// ------------------------------------------------------------------ computer keyboard

// Chords: three rows are three touches. Six keys pick the six strings, three strum.
const ROWS = [
  { vel: 116, strings: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY'], down: 'KeyU', up: 'KeyI', mute: 'KeyO' },
  { vel: 80, strings: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH'], down: 'KeyJ', up: 'KeyK', mute: 'KeyL' },
  { vel: 42, strings: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN'], down: 'KeyM', up: 'Comma', mute: 'Period' },
];
const chordKeys = new Map();
for (const row of ROWS) {
  row.strings.forEach((code, s) => chordKeys.set(code, () => guitar.pick(s, row.vel + (Math.random() * 10 - 5))));
  chordKeys.set(row.down, () => strum(1, row.vel));
  chordKeys.set(row.up, () => strum(-1, row.vel));
  chordKeys.set(row.mute, () => strum(1, row.vel, 'dead'));
}
['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'].forEach((code, i) => chordKeys.set(code, () => selectChord(i, true)));
chordKeys.set('Space', () => guitar.damp());

const lightCap = (code, on) => document.querySelectorAll(`kbd[data-code="${code}"]`).forEach(el => el.classList.toggle('down', on));
const typing = e => e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && (e.target.type === 'range' || e.target.type === 'text'));

addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
  const code = e.code;
  if (code === 'Tab') { e.preventDefault(); if (!e.repeat) setMode(state.mode === 'chords' ? 'melody' : 'chords'); return; }
  const shift = code === 'ShiftLeft' || code === 'ShiftRight';
  const mine = shift || (state.mode === 'chords' ? chordKeys.has(code)
    : semisOf.has(code) || ['Space', 'ArrowLeft', 'ArrowRight', 'Minus', 'Equal'].includes(code));
  if (!mine) return;
  e.preventDefault();
  if (e.repeat) return;
  wake();
  lightCap(shift ? 'ShiftLeft' : code, true);
  if (shift) return applyPalm(true);
  if (state.mode === 'chords') return chordKeys.get(code)();
  if (code === 'Space') return applyRing(true);
  if (code === 'ArrowLeft') return setPosition(guitar.hand.pos - 1);
  if (code === 'ArrowRight') return setPosition(guitar.hand.pos + 1);
  if (code === 'Minus') return setOctave(state.base - 12);
  if (code === 'Equal') return setOctave(state.base + 12);
  melodyOn(code, state.base + semisOf.get(code), touchVel());
});
addEventListener('keyup', e => {
  const code = e.code, shift = code === 'ShiftLeft' || code === 'ShiftRight';
  lightCap(shift ? 'ShiftLeft' : code, false);
  if (shift) return applyPalm(false);
  if (state.mode !== 'melody') return;
  if (code === 'Space') return applyRing(false);
  melodyOff(code);
});
addEventListener('blur', () => {               // window lost focus: no key-up will come
  for (const id of [...sounding.keys()]) melodyOff(id);
  document.querySelectorAll('kbd.down').forEach(el => el.classList.remove('down'));
  applyPalm(false);
  if (state.mode === 'melody') applyRing(false);
});

// ------------------------------------------------------------------ MIDI keyboard

// In Melody mode the notes go to the melody hand. In Chords mode the keyboard is split the way Ample's
// strummer splits it: below middle C the left hand holds a chord, any chord, and from middle C up the
// right hand strums it. Pedal lets ring, wheel adds vibrato, bend bends.
const SPLIT = 60;
const zone = new Map();                                   // chord keys down: note -> when it went down
const owner = [null, null, null, null, null, null];       // the strum key each string last answered to

function chordKey(note, on) {
  if (on) zone.set(note, performance.now());
  else {
    const t = zone.get(note);
    zone.delete(note);
    // A key lifted while newer ones stay down is a chord change played legato: what is still held is the chord.
    // Keys that went down together and come up one by one are only the hand leaving; the chord stays.
    if (t === undefined || ![...zone.values()].some(u => u - t > 80)) return;
  }
  if (zone.size < 2) return;
  const notes = [...zone.keys()].sort((a, b) => a - b);
  holdChord(notes.map(n => n % 12), notes[0] % 12, false);
}

// The strum keys, counted from middle C. A strum rings while its key is held.
function strumKey(note, vel) {
  if (!vel) {
    owner.forEach((o, s) => { if (o === note) { owner[s] = null; if (!guitar.p.letRing) guitar.release(s); } });
    return;
  }
  const sounding = [];
  for (let s = 0; s < 6; s++) if (guitar.fretOf(s) >= 0) sounding.push(s);
  const top = sounding[Math.max(0, sounding.length - 3)] ?? 0;          // the lowest of the top three strings
  const all = (dir, art, from = 0) => { strum(dir, vel, art, from); for (let s = from; s < 6; s++) owner[s] = note; };
  const one = s => { if (s !== undefined) { guitar.pick(s, vel); owner[s] = note; } };
  const k = note - SPLIT;
  if (k === 0) all(1);                    // C   down
  else if (k === 2) all(-1);              // D   up
  else if (k === 1) all(1, 'palm');       // C♯  down, palm muted
  else if (k === 3) all(-1, 'palm');      // D♯  up, palm muted
  else if (k === 4) all(1, undefined, top);     // E   down on the top three strings
  else if (k === 5) all(-1, undefined, top);    // F   up on the top three strings
  else if (k === 7) all(1, 'dead');       // G   muted strum down
  else if (k === 9) all(-1, 'dead');      // A   muted strum up
  else if (k === 6) one(sounding[0]);     // F♯  the bass string
  else if (k === 8) one(sounding[1]);     // G♯  the string above the bass
  else if (k === 11) { owner.fill(null); guitar.damp(); }       // B   stop
  else one([12, 14, 16, 17, 19, 21].indexOf(k) < 0 ? undefined : [12, 14, 16, 17, 19, 21].indexOf(k));     // next octave, C to A: strings 6 to 1
}
$('midi').addEventListener('click', async () => {
  const btn = $('midi');
  if (!navigator.requestMIDIAccess) { btn.textContent = 'No MIDI in this browser'; return; }
  try {
    const access = await navigator.requestMIDIAccess();
    const bind = () => {
      const names = [];
      for (const input of access.inputs.values()) { input.onmidimessage = onMidi; names.push(input.name); }
      btn.textContent = names.length ? 'MIDI: ' + names.join(', ') : 'MIDI: nothing plugged in';
      btn.classList.toggle('on', names.length > 0);
    };
    access.onstatechange = bind;
    bind();
  } catch { btn.textContent = 'MIDI was not allowed'; }
  btn.blur();
});
window.midi = (status, a, b) => onMidi({ data: [status, a, b] });     // a MIDI message by hand, from the console
function onMidi({ data }) {
  const [status, a, b] = data, kind = status & 0xf0;
  wake();
  const down = kind === 0x90 && b > 0;
  if (down || kind === 0x80 || kind === 0x90) {
    if (state.mode === 'melody') { if (down) melodyOn('midi' + a, a, b); else melodyOff('midi' + a); }
    else if (a < SPLIT) chordKey(a, down);
    // a moment's wait, so that a chord sent on the same tick as its strum (a DAW does that) is in the hand first
    else setTimeout(() => strumKey(a, down ? b : 0), 4);
  }
  else if (kind === 0xb0 && a === 64) applyRing(b >= 64);
  else if (kind === 0xb0 && a === 1) guitar.set({ vibrato: b / 127 * 35 });
  else if (kind === 0xe0) guitar.bendTo(((b << 7 | a) - 8192) / 8192 * 200);
}

// ------------------------------------------------------------------ the guitars

// One button per guitar; a guitar recorded through several pickup positions gets a second row for them.
for (const name of new Set(banks.map(b => b.name))) {
  const b = document.createElement('button');
  b.type = 'button'; b.dataset.v = name; b.textContent = name;
  $('guitar').append(b);
}
$('guitar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  b.blur();
  const group = banks.filter(x => x.name === b.dataset.v), last = remembered('guitar.variant.' + b.dataset.v);
  switchTo((group.find(x => x.id === last) || group.find(x => x.isDefault) || group[0]).id);
});
$('variant').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { b.blur(); switchTo(b.dataset.v); } });

let switching = false;
async function switchTo(id) {
  if (switching || id === guitar.bank.id) return;
  switching = true;
  wake();
  $('load').classList.remove('ok', 'warn'); $('load').textContent = 'Loading…';
  try {
    await guitar.switchBank(bankUrl(id));            // the engine says 'bank' when it has changed; applyBank follows
    remember('guitar.bank', id);
    if (guitar.bank.variant) remember('guitar.variant.' + guitar.bank.name, id);
    history.replaceState(null, '', '?bank=' + id);
  } catch (err) {
    $('load').textContent = 'That guitar did not load'; $('load').classList.add('warn');
    console.error(err);
  }
  switching = false;
}

// What the engine adds to the recordings, in words.
function howItWorks(bank) {
  // real takes, when most places have more than one recording (a few places borrow two neighbours; that is not it)
  const lists = bank.strings.flatMap(str => str.frets.flat());
  const takes = lists.filter(list => list.length > 1).length > lists.length / 2;
  return [
    'One voice per string, as on the instrument.',
    takes ? 'Repeated notes take turns between the takes.' : 'Repeated notes take turns between a fret\'s own recording and its two neighbours re-pitched.',
    'Each recording is tuned and levelled from measurement.',
    bank.dry
      ? 'Palm mute, hammer-on, pull-off, slide and doubling are made by the engine, not sampled. Nothing else is added: no room, no resonance, no amplifier.'
      : 'Palm mute, hammer-on, pull-off, slide, doubling, sympathetic resonance and the room are made by the engine, not sampled.',
  ].join(' ');
}

// Everything on the page that depends on which recordings are under the guitar.
function applyBank() {
  const bank = guitar.bank, electric = bank.kind === 'electric';
  document.title = bank.variant ? `${bank.name} · ${bank.variant}` : bank.name;
  $('title').textContent = bank.name;
  $('variant-name').textContent = bank.variant ? `${bank.variant.toLowerCase()} pickup${bank.variant.includes('+') ? 's' : ''}` : '';
  $('tagline').textContent = bank.tagline;
  $('about').innerHTML = `<strong>How it is built.</strong> ${esc(bank.about)} ${esc(howItWorks(bank))}`;
  const c = bank.credit;
  $('credit').innerHTML = `Samples: <a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.text)}</a>, ${esc(c.license)}${c.changes ? ` (${esc(c.changes)})` : ''}. Sample system after Ample Guitar's design. Engine and page by Claude. <a href="selftest.html?bank=${esc(bank.id)}">Self-test</a>`;

  for (const el of $('guitar').children) el.classList.toggle('on', el.dataset.v === bank.name);
  const variants = banks.filter(x => x.name === bank.name && x.variant);
  $('variant-label').hidden = variants.length < 2;
  $('variant').textContent = '';
  for (const v of variants) {
    const el = document.createElement('button');
    el.type = 'button'; el.dataset.v = v.id; el.textContent = v.variant; el.className = v.id === bank.id ? 'on' : '';
    $('variant').append(el);
  }

  showSound();
  $('room-label').hidden = $('resonance-label').hidden = bank.dry;
  $('dry').hidden = !bank.dry;
  $('touch-out').textContent = touchName(state.touch);
  $('readout').textContent = `Click the neck, or drag across the strings over the ${electric ? 'pickups' : 'sound hole'}.`;
  cv.setAttribute('aria-label', `Guitar neck. Click a string at a fret to play it; drag across the strings over the ${electric ? 'pickups' : 'sound hole'} to strum.`);

  for (const midi of sounding.values()) lightKey(midi, false);     // the engine let every note go when it changed bank
  sounding.clear();
  vis.fill(null);
  $('capo').textContent = guitar.capo;
  $('pos').textContent = guitar.hand.pos;
  watchStore();
  buildPads();
  drawPiano();
  layout();
}

// ------------------------------------------------------------------ start

applyBank();
buildMine();
addEventListener('pointerdown', wake, { once: true });
