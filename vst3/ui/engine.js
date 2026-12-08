// js/engine.js as the plugin's window sees it. The page (index.html, style.css, js/main.js,
// js/fingering.js) comes into the plugin unchanged; only this file is put in place of the page's
// engine. It has the same face as the page's Guitar, but no sound: settings become the plugin's
// parameters, playing is sent to the plugin, and what the plugin plays (from this window or from
// Cubase) comes back here to be drawn on the neck.
import { Hand } from './fingering.js';

const host = window.chrome && window.chrome.webview;
const send = m => { if (host) host.postMessage(JSON.stringify(m)); };

// The page makes an AudioContext for its sound. Here it gets a clock instead, so no audio device is opened.
class Clock {
  constructor() { this.state = 'running'; this.sampleRate = 48000; }
  get currentTime() { return performance.now() / 1000; }
  resume() { return Promise.resolve(); }
  addEventListener() {}
}
window.AudioContext = Clock;

// In the plugin, MIDI comes from Cubase and the page's self-test is not there.
const style = document.createElement('style');
// The window is smaller than a browser page: less margin, and the long help and the credits left to the page.
style.textContent = `
  #midi, #credit a[href^="selftest"], footer, #keys-chords .hint, #panel-melody > .hint { display: none !important; }
  .page { max-width: none !important; padding: 10px 14px 14px !important; }
  header { margin-bottom: 6px; }
  #keys-chords.with-sound { display: flex; align-items: flex-start; gap: 28px; }
  #keys-chords.with-sound .keys-grid { flex: none; }
  #keys-chords .panel.sound { flex: 1; min-width: 0; margin: 0; padding: 0 0 0 24px; border: 0; border-left: 1px solid var(--line); border-radius: 0; background: none; }
  #keys-chords .panel.sound .row { gap: 10px 18px; }
  #keys-chords .panel.sound .row + .row { margin-top: 12px; }
`;
document.head.append(style);

// The plugin's parameters, by id (source/plugin.cpp), each 0..1.
const P = { guitar: 0, pickup: 1, mode: 2, volume: 3, capo: 4, position: 5, openFirst: 6, legato: 7, palm: 8, ring: 9,
  double: 10, takes: 11, strum: 12, room: 13, resonance: 14, humanize: 15 };
const VOLUME_MAX = 1.4, ROOM_MAX = 0.6, STRUM_LO = 8, STRUM_HI = 110, CAPO_MAX = 9, POS_MAX = 12;
const LEGATO = ['hammer', 'slide', 'off'], TAKES = ['each', 'random', 'off'];
const GUITARS = ['steel', 'nylon', 'strat', 'emily'], PICKUPS = ['bridge', 'bridge-middle', 'middle', 'middle-neck', 'neck'];
const ART_NAME = ['sustain', 'palm', 'dead'], LEGATO_NAME = ['hammer', 'slide', 'pull'];
const ART_NUM = { palm: 1, dead: 2 };
const pick = (v, n) => Math.min(n - 1, Math.floor(v * n));        // a list parameter's choice, as the plugin reads it
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const norm = new Array(19).fill(0);
let syncing = 0;                       // above 0 while the page is being set from the plugin: nothing is sent back
function edit(id, v) {
  v = clamp(v, 0, 1);
  if (Math.abs(norm[id] - v) < 1e-9) return;
  norm[id] = v;
  if (!syncing) send({ t: 'edit', id, v });
}
const bankIdOf = () => { const g = pick(norm[P.guitar], 4); return g === 2 ? 'strat-' + PICKUPS[pick(norm[P.pickup], 5)] : GUITARS[g]; };
const bankUrl = id => new URL(`../bank/${id}/`, import.meta.url).href;

// What the plugin is set to now. Without the plugin (the file opened in a browser) the defaults stand.
const state = await new Promise(res => {
  if (!host) { res(null); return; }
  const first = e => { if (e.data && e.data.t === 'state') { host.removeEventListener('message', first); res(e.data); } };
  host.addEventListener('message', first);
  send({ t: 'hello' });
});
if (state) state.norm.forEach((v, i) => { norm[i] = v; });

let guitar = null;

export class Guitar {
  static async fetchBank(url) {
    const r = await fetch(url + 'bank.json');
    if (!r.ok) throw new Error(`bank.json not found at ${url}`);
    return r.json();
  }

  // The page asks for a guitar; it gets the one the plugin plays.
  static async create(ctx) {
    guitar = new Guitar(ctx, await Guitar.fetchBank(bankUrl(bankIdOf())));
    // main.js now sets itself up from its own defaults; none of that may reach the plugin.
    syncing++;
    setControls();
    setTimeout(() => { try { syncPage(); } finally { syncing--; } }, 0);
    return guitar;
  }

  constructor(ctx, bank) {
    this.ctx = ctx;
    this.listeners = new Set();
    this.tuning = bank.strings.map(s => s.open);
    const hand = this.hand = new Hand({ tuning: this.tuning });
    const setPos = this._setPos = hand.setPosition.bind(hand);
    hand.setPosition = p => { setPos(p); edit(P.position, (hand.pos - 1) / (POS_MAX - 1)); };
    let openFirst = norm[P.openFirst] >= 0.5;
    Object.defineProperty(hand, 'openFirst', { get: () => openFirst, set: v => { openFirst = !!v; edit(P.openFirst, openFirst ? 1 : 0); }, configurable: true });
    hand.capo = Math.round(norm[P.capo] * CAPO_MAX);
    this.p = {
      volume: norm[P.volume] * VOLUME_MAX, layerSplit: [48, 96], dynamics: 1.2,
      cycle: TAKES[pick(norm[P.takes], 3)], articulation: norm[P.palm] >= 0.5 ? 'palm' : 'sustain',
      legato: LEGATO[pick(norm[P.legato], 3)], letRing: norm[P.ring] >= 0.5, double: norm[P.double] >= 0.5,
      room: norm[P.room] * ROOM_MAX, resonance: norm[P.resonance], spread: 0.14,
      strumTime: (STRUM_LO + norm[P.strum] * (STRUM_HI - STRUM_LO)) / 1000, humanize: norm[P.humanize], vibrato: 0,
    };
    this.chord = state && state.chord ? state.chord.slice() : null;
    this.useBank(bank);
    if (state) setPos(state.pos);
  }

  useBank(bank) {
    this.bank = bank;
    this.tuning = bank.strings.map(s => s.open);
    this.frets = Math.max(...bank.strings.map(str => str.frets.length - 1));
    this.hand.maxFret = bank.strings.map(str => str.frets.length - 1);
    this._setPos(this.hand.pos);
    this.p.layerSplit = bank.splits;
    // the plugin reads its own recordings; the page only needs to know they are there
    this.store = {
      onprogress: null, idle: true, takes: () => [], load: () => Promise.resolve(),
      warm: () => { setTimeout(() => { $('load').textContent = 'Ready'; $('load').title = 'The plugin reads its recordings itself.'; }); return Promise.resolve(); },
    };
  }

  async switchBank(url) {
    const id = (url.match(/bank\/([^/]+)\/?$/) || [])[1];
    if (!id) throw new Error('no guitar in ' + url);
    if (id.startsWith('strat-')) { edit(P.guitar, 2 / 3); edit(P.pickup, PICKUPS.indexOf(id.slice(6)) / 4); }
    else edit(P.guitar, GUITARS.indexOf(id) / 3);
    this.useBank(await Guitar.fetchBank(bankUrl(id)));
    this.emit('bank');
  }

  set(changes) {
    for (const [k, v] of Object.entries(changes)) {
      if (k === 'volume') edit(P.volume, v / VOLUME_MAX);
      else if (k === 'room') edit(P.room, v / ROOM_MAX);
      else if (k === 'resonance') edit(P.resonance, v);
      else if (k === 'strumTime') edit(P.strum, (v * 1000 - STRUM_LO) / (STRUM_HI - STRUM_LO));
      else if (k === 'legato') edit(P.legato, LEGATO.indexOf(v) / 2);
      else if (k === 'cycle') edit(P.takes, TAKES.indexOf(v) / 2);
      else if (k === 'articulation') edit(P.palm, v === 'palm' ? 1 : 0);
      else if (k === 'letRing') edit(P.ring, v ? 1 : 0);
      else if (k === 'double') edit(P.double, v ? 1 : 0);
      else if (k === 'humanize') edit(P.humanize, v);
    }
    Object.assign(this.p, changes);
    if ('capo' in changes) this.setCapo(changes.capo);
  }

  setCapo(capo) {
    this.hand.capo = clamp(capo | 0, 0, CAPO_MAX);
    this._setPos(this.hand.pos);
    edit(P.capo, this.hand.capo / CAPO_MAX);
    this.emit('position');
  }
  get capo() { return this.hand.capo; }

  bendTo() {}                          // the pitch bend comes from Cubase
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, data = {}) { for (const fn of this.listeners) fn(type, data); }
  now() { return this.ctx.currentTime + 0.003; }
  layerFor(vel) { const top = this.p.layerSplit; let l = 0; while (l < top.length && vel > top[l]) l++; return l; }
  fretOf(s) { return this.chord ? this.chord[s] : this.hand.capo; }

  // playing: sent to the plugin, which plays it at once (or a moment later, when the page asks for later)
  _later(when) { return when == null ? 0 : clamp(when - this.ctx.currentTime, 0, 1); }
  pluck(s, fret, vel = 80, when, { art } = {}) { send({ t: 'play', op: 'pluck', s, fret, vel, art: ART_NUM[art] ?? -1, later: this._later(when) }); return true; }
  legato(s, fret, vel = 80, when, { kind } = {}) { send({ t: 'play', op: 'legato', s, fret, vel, kind: kind === 'slide' ? 1 : kind === 'hammer' ? 0 : -1, later: this._later(when) }); return true; }
  pick(s, vel = 80, when, { art } = {}) { send({ t: 'play', op: 'pick', s, vel, art: ART_NUM[art] ?? -1, later: this._later(when) }); return true; }
  strum(dir = 1, { vel = 84, when, art, from = 0 } = {}) { send({ t: 'play', op: 'strum', dir, vel, art: ART_NUM[art] ?? -1, from, later: this._later(when) }); }
  release(s, when) { send({ t: 'play', op: 'release', s, later: this._later(when) }); }
  damp(when) { send({ t: 'play', op: 'damp', later: this._later(when) }); }
  ringOff() { send({ t: 'play', op: 'ringOff' }); }
  allOff() { this.damp(); }
  setChord(frets) {
    this.chord = frets ? frets.slice() : null;
    send({ t: 'play', op: 'chord', frets: this.chord });
  }
  noteOn(midi, vel = 80) { send({ t: 'play', op: 'noteOn', midi, vel }); return true; }
  noteOff(midi) { send({ t: 'play', op: 'noteOff', midi }); }
}

// ------------------------------------------------------------------ the page, set from the plugin

const $ = id => document.getElementById(id);
function setSlider(id, v) { const el = $(id); if (el && Number(el.value) !== v) { el.value = v; el.dispatchEvent(new Event('input')); } }
function setCheck(id, on) { const el = $(id); if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change')); } }
function setSeg(id, v) { const b = document.querySelector(`#${id} [data-v="${v}"]`); if (b && !b.classList.contains('on')) b.click(); }

// Before main.js reads its controls: show the plugin's values.
function setControls() {
  $('volume').value = Math.round(norm[P.volume] * VOLUME_MAX * 100);
  $('strum').value = Math.round(STRUM_LO + norm[P.strum] * (STRUM_HI - STRUM_LO));
  $('room').value = Math.round(norm[P.room] * ROOM_MAX * 100);
  $('resonance').value = Math.round(norm[P.resonance] * 100);
}
// After main.js has set itself up: the switches whose state main.js keeps for itself.
function syncPage() {
  setCheck('palm', norm[P.palm] >= 0.5);
  setCheck('ring', norm[P.ring] >= 0.5);
  setCheck('double', norm[P.double] >= 0.5);
  setCheck('openfirst', norm[P.openFirst] >= 0.5);
  setSeg('legato', LEGATO[pick(norm[P.legato], 3)]);
  setSeg('cycle', TAKES[pick(norm[P.takes], 3)]);
  setSeg('mode', pick(norm[P.mode], 2) ? 'melody' : 'chords');
}

// In Chords mode the sound controls sit beside the keys, so everything is in view without scrolling;
// in Melody mode they go back under the piano.
function placeSound() {
  const sound = document.querySelector('.panel.sound'), keys = $('keys-chords'), melody = !$('panel-melody').hidden;
  if (!sound || !keys) return;
  if (!melody && sound.parentElement !== keys) { keys.append(sound); keys.classList.add('with-sound'); }
  else if (melody && sound.parentElement === keys) { $('panel-melody').after(sound); keys.classList.remove('with-sound'); }
}
placeSound();

// Chords or Melody is the page's own state; it is told to the plugin when the page switches.
new MutationObserver(() => {
  const on = document.querySelector('#mode .on');
  if (on) edit(P.mode, on.dataset.v === 'melody' ? 1 : 0);
  placeSound();
}).observe($('mode'), { attributes: true, subtree: true, attributeFilter: ['class'] });

async function fromPlugin(id, v) {
  norm[id] = v;
  if (!guitar) return;
  const g = guitar;
  if (id === P.guitar || id === P.pickup) {
    if (bankIdOf() !== g.bank.id) { g.useBank(await Guitar.fetchBank(bankUrl(bankIdOf()))); g.emit('bank'); }
    return;
  }
  syncing++;
  try {
    if (id === P.volume) setSlider('volume', Math.round(v * VOLUME_MAX * 100));
    else if (id === P.strum) setSlider('strum', Math.round(STRUM_LO + v * (STRUM_HI - STRUM_LO)));
    else if (id === P.room) setSlider('room', Math.round(v * ROOM_MAX * 100));
    else if (id === P.resonance) setSlider('resonance', Math.round(v * 100));
    else if (id === P.palm) setCheck('palm', v >= 0.5);
    else if (id === P.ring) setCheck('ring', v >= 0.5);
    else if (id === P.double) setCheck('double', v >= 0.5);
    else if (id === P.openFirst) setCheck('openfirst', v >= 0.5);
    else if (id === P.legato) setSeg('legato', LEGATO[pick(v, 3)]);
    else if (id === P.takes) setSeg('cycle', TAKES[pick(v, 3)]);
    else if (id === P.mode) setSeg('mode', pick(v, 2) ? 'melody' : 'chords');
    else if (id === P.humanize) g.p.humanize = v;
    else if (id === P.capo) {
      // through the page's own buttons, so its pads and piano follow
      const want = Math.round(v * CAPO_MAX);
      for (let i = 0; i < CAPO_MAX + 1 && g.capo !== want; i++) $(g.capo < want ? 'capo-up' : 'capo-down').click();
    } else if (id === P.position) {
      g._setPos(1 + Math.round(v * (POS_MAX - 1)));
      g.emit('position');
    }
  } finally { syncing--; }
}

// What the plugin played, from this window or from Cubase: [kind, string, fret, art, velocity, hand position, six frets]
function told(list) {
  const g = guitar;
  if (!g) return;
  for (const [kind, s, fret, art, vel, pos, ...frets] of list) {
    const when = g.ctx.currentTime;
    if (pos !== g.hand.pos) { g.hand.pos = pos; g.emit('position'); }
    if (kind === 0) g.emit('pluck', { s, fret, vel, when, art: art >= 10 ? LEGATO_NAME[art - 10] : ART_NAME[art] });
    else if (kind === 1) g.emit('release', { s, when });
    else if (kind === 2) { g.chord = frets.every(f => f === -2) ? null : frets; g.emit('chord', { frets: g.chord }); }
  }
}

if (host) host.addEventListener('message', e => {
  const m = e.data;
  if (!m) return;
  if (m.t === 'param') fromPlugin(m.id, m.v);
  else if (m.t === 'told') told(m.list);
});

// ------------------------------------------------------------------ chords to Cubase

// Drag a chord pad out of the window and drop it on the MIDI track: a one-bar part with the chord's notes
// below C3 (note 60), the lowest one the bass, which the plugin turns back into the chord.
function chordNotes(frets) {
  const notes = frets.map((f, s) => (f < 0 ? null : guitar.tuning[s] + f)).filter(n => n != null).sort((a, b) => a - b);
  if (notes.length < 2) return [];
  const bass = 36 + notes[0] % 12, out = [bass];
  for (const n of notes.slice(1)) {
    let m = bass + ((n - bass) % 12 + 12) % 12;
    if (m === bass) continue;
    while (out.includes(m)) m += 12;
    if (m < 60 && !out.includes(m)) out.push(m);
  }
  return out.sort((a, b) => a - b);
}
function padFrets(pad) {
  const t = (pad.querySelector('.shape') || {}).textContent || '';
  const parts = t.includes('·') ? t.split('·') : [...t];
  return parts.length === 6 ? parts.map(x => (x === 'x' ? -1 : Number(x))) : null;
}
let press = null, dragged = false;
document.addEventListener('pointerdown', e => {
  const pad = e.target.closest('#pads .pad, #mine .pad');
  press = pad && e.button === 0 && !e.target.classList.contains('del') ? { pad, x: e.clientX, y: e.clientY } : null;
  dragged = false;
}, true);
document.addEventListener('pointermove', e => {
  if (!press || dragged || !(e.buttons & 1) || Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
  const frets = padFrets(press.pad), notes = frets && chordNotes(frets);
  if (!notes || !notes.length) return;
  dragged = true;
  const name = (press.pad.querySelector('.name') || {}).textContent || 'Chord';
  send({ t: 'drag', name, notes, frets });
}, true);
document.addEventListener('pointerup', () => { press = null; }, true);
// a drag is not a click: the pad does not strum
document.addEventListener('click', e => { if (dragged && e.target.closest('.pad')) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true);
document.addEventListener('dragstart', e => { if (e.target.closest && e.target.closest('.pad')) e.preventDefault(); }, true);

