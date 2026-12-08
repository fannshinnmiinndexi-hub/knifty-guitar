// The guitar: a sample player built the way Ample Guitar lays its samples out.
//
//   recordings for every string, fret and velocity layer      (bank.json)
//   one voice per string, as on the real instrument           (Player)
//   a hand that decides where each note is played             (fingering.js)
//   articulations made from those samples at play time        (pluck, legato)
//
// A bank is a folder of recordings and a bank.json that says which recordings
// can play each string and fret, and how to tune and level each one. The guitar
// can change bank while it runs.
//
// Works on a live AudioContext and on an OfflineAudioContext, so the same code
// can be played and can be rendered and measured.

import { Hand } from './fingering.js';

const lin = d => 10 ** (d / 20);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rnd = a => (Math.random() * 2 - 1) * a;

// Level of the loudest note at full velocity, dB RMS, unless the bank sets its own. Leaves room for six strings at once.
const HEADROOM_DB = -12;
// Two guitars, each this much quieter than one: doubling widens the sound without making it louder.
const DOUBLE_DB = -3;
// A hammered or pulled note starts this far after the pluck, so it has no pick attack.
const SKIP_ATTACK = 0.055;

// ------------------------------------------------------------------ samples

const IDLE = 0, QUEUED = 1, LOADING = 2, READY = 3, FAILED = -1;

class SampleStore {
  constructor(ctx, bank, base, budgetMB) {
    this.ctx = ctx; this.bank = bank; this.base = base;
    this.budget = budgetMB * 1e6;
    this.bytes = 0; this.clock = 0; this.active = 0; this.queue = [];
    this.ready = 0;
    this.onprogress = null;
    // one entry per recording; midi is the note it is a recording of, s and fret where it was played (if the source says)
    this.entries = bank.samples.map((meta, i) => ({
      i, meta, midi: meta.n, layer: meta.v, s: meta.s ?? -1, fret: meta.fr ?? -1,
      buffer: null, state: IDLE, used: 0, waiters: [],
    }));
    this.total = this.entries.length;
    this.layers = bank.layers.length;
    this.tuning = bank.strings.map(str => str.open);
    // grid[string][fret][layer]: the recordings that can play that place, the place's own first
    this.grid = bank.strings.map(str => str.frets.map(layers => layers.map(list => list.map(i => this.entries[i]))));
  }

  takes(s, fret, layer) { return this.grid[s]?.[fret]?.[layer] ?? []; }
  has(s, fret) { return !!this.grid[s]?.[fret]?.some(list => list.length); }
  own(e, s, fret) { return e.s === s && e.fret === fret; }
  maxFret(s) { return this.grid[s].length - 1; }
  get idle() { return !this.active && !this.queue.length; }

  // Ask for a recording. Urgent requests jump the queue.
  load(e, urgent = false) {
    if (!e || e.state === READY) return Promise.resolve(e);
    const p = new Promise(res => e.waiters.push(res));
    if (e.state === QUEUED && urgent) {
      this.queue.splice(this.queue.indexOf(e), 1);
      this.queue.unshift(e);
    } else if (e.state === IDLE || e.state === FAILED) {
      e.state = QUEUED;
      if (urgent) this.queue.unshift(e); else this.queue.push(e);
    }
    this._pump();
    return p;
  }

  _pump() {
    while (this.active < 6 && this.queue.length) {
      const e = this.queue.shift();
      e.state = LOADING; this.active++;
      fetch(this.base + e.meta.f)
        .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then(b => this.ctx.decodeAudioData(b))
        .then(buf => {
          e.buffer = buf; e.state = READY; e.used = ++this.clock;
          this.bytes += buf.length * 4 * buf.numberOfChannels; this.ready++;
          this._evict();
        })
        .catch(err => { e.state = FAILED; console.warn('sample failed', e.meta.f, err); })
        .finally(() => {
          this.active--;
          for (const w of e.waiters.splice(0)) w(e);
          this.onprogress?.(this.ready, this.total);
          this._pump();
        });
    }
  }

  // Over budget: drop the recordings that have gone longest without being played.
  _evict() {
    if (this.bytes <= this.budget) return;
    const ready = this.entries.filter(e => e.state === READY).sort((a, b) => a.used - b.used);
    for (const e of ready) {
      if (this.bytes <= this.budget * 0.9 || this.clock - e.used < 40) break;
      this.bytes -= e.buffer.length * 4 * e.buffer.numberOfChannels;
      e.buffer = null; e.state = IDLE; this.ready--;
    }
  }

  // The loaded recording closest to the one wanted: same string always, then the
  // nearest pitch (to be re-pitched) or another layer of the same place.
  nearest(s, fret, layer) {
    let best = null, bestCost = Infinity;
    const frets = this.grid[s], want = this.tuning[s] + fret;
    for (let f = Math.max(0, fret - 4); f <= Math.min(frets.length - 1, fret + 4); f++) {
      for (const list of frets[f]) for (const e of list) {
        if (e.state !== READY) continue;
        const nut = e.fret >= 0 && (e.fret === 0) !== (fret === 0) ? 3 : 0;      // open and fretted strings sound different
        const cost = Math.abs(want - e.midi) + Math.abs(e.layer - layer) * 0.6 + nut;
        if (cost < bestCost) { bestCost = cost; best = e; }
      }
    }
    return best;
  }

  // Load order: a thin skeleton of the whole neck first, so every note can sound
  // (re-pitched) within a second; then the first position; then everything else
  // that fits the budget. Resolves when the skeleton is in.
  warm() {
    const order = [], seen = new Set(), top = Math.max(...this.grid.map(g => g.length - 1));
    const add = (s, f, l, all) => {
      for (const e of this.takes(s, f, l).slice(0, all ? undefined : 1)) if (!seen.has(e)) { seen.add(e); order.push(e); }
    };
    const mid = this.layers >> 1;
    const byLayer = [...Array(this.layers).keys()].sort((p, q) => Math.abs(p - mid - 0.1) - Math.abs(q - mid - 0.1));
    for (let f = 0; f <= top; f += 3) for (let s = 0; s < this.grid.length; s++) add(s, f, mid, false);
    const skeleton = order.length;
    for (const l of byLayer) for (let f = 0; f <= 5; f++) for (let s = 0; s < this.grid.length; s++) add(s, f, l, true);
    for (const l of byLayer) for (let f = 6; f <= top; f++) for (let s = 0; s < this.grid.length; s++) add(s, f, l, true);
    let planned = 0;
    const wait = [];
    order.forEach((e, k) => {
      planned += e.meta.len * this.ctx.sampleRate * 4;
      if (planned > this.budget * 0.85 && k >= skeleton) return;
      const p = this.load(e);
      if (k < skeleton) wait.push(p);
    });
    return Promise.all(wait);
  }
}

// ------------------------------------------------------------------ guitar

export class Guitar {
  static async fetchBank(bankUrl) {
    const r = await fetch(bankUrl + 'bank.json');
    if (!r.ok) throw new Error(`bank.json not found at ${bankUrl}`);
    const bank = await r.json();
    if (bank.format !== 2) throw new Error(`${bankUrl}bank.json is not a format 2 bank; rebuild it with tools/build-bank.mjs`);
    return bank;
  }

  static async create(ctx, bankUrl, opts = {}) {
    const bank = await Guitar.fetchBank(bankUrl);
    let hasWorklet = false;
    try {
      await ctx.audioWorklet.addModule(new URL('./resonance-worklet.js', import.meta.url));
      hasWorklet = true;
    } catch (err) { console.warn('no resonance: the worklet did not load', err); }
    return new Guitar(ctx, bank, bankUrl, { ...opts, hasWorklet });
  }

  constructor(ctx, bank, base, { budgetMB = 320, hasWorklet = false } = {}) {
    this.ctx = ctx; this.hasWorklet = hasWorklet; this.budgetMB = budgetMB;
    this.tuning = bank.strings.map(s => s.open);
    this.hand = new Hand({ tuning: this.tuning });

    this.p = {
      volume: 0.9,
      layerSplit: [48, 96],      // top velocity of the soft and of the medium layer
      dynamics: 1.2,             // how steeply loudness follows velocity
      tune: 1,                   // 1 = every sample corrected to equal temperament
      startTime: 0.008,          // pick noise heard before the pluck, seconds
      cycle: 'each',             // 'each' | 'random' | 'off': variation on repeated notes
      articulation: 'sustain',   // 'sustain' | 'palm'
      legato: 'hammer',          // 'hammer' | 'slide' | 'off': what overlapping notes on a string do
      letRing: false,
      release: 0.045,            // how fast a lifted finger stops a note, seconds
      double: false, doubleWidth: 0.8, doubleTime: 0.022,
      room: 0.22, resonance: 0.25,
      spread: 0.14,              // how far the strings are panned apart; 0 is one point, as a pickup hears them
      strumTime: 0.034, humanize: 1,
      vibrato: 0,                // cents
    };

    this.chord = null;                       // frets held by the left hand, or null for open strings
    this.held = new Map();                   // melody notes held down: midi -> { s, fret }
    this.onString = this.tuning.map(() => []);   // held melody notes per string, oldest first
    this.listeners = new Set();
    this.cycles = new Map();

    this._build();
    this.useBank(bank, base);
    this._tuneResonators();
  }

  // Put another set of recordings under the same guitar. Notes still sounding keep
  // their own recording and die away; settings the bank has an opinion on
  // (a pickup signal wants no room and no resonance) are set from it.
  useBank(bank, base) {
    this.bank = bank;
    this.store = new SampleStore(this.ctx, bank, base, this.budgetMB);
    this.frets = Math.max(...bank.strings.map(str => str.frets.length - 1));
    this.headroom = bank.headroom ?? HEADROOM_DB;
    // a dry bank leaves exactly as recorded: the safety stage is taken out of its path
    this.direct.gain.value = bank.dry ? 1 : 0; this.limited.gain.value = bank.dry ? 0 : 1;
    this.hand.maxFret = bank.strings.map(str => str.frets.length - 1);
    this.hand.setPosition(this.hand.pos);
    this.cycles.clear();
    this.set({ layerSplit: bank.splits, ...bank.defaults });
  }

  async switchBank(bankUrl) {
    const bank = await Guitar.fetchBank(bankUrl);
    this.allOff();
    this.useBank(bank, bankUrl);
    this.emit('bank');
  }

  // -------------------------------------------------------------- signal path

  _build() {
    const ctx = this.ctx;
    this.out = ctx.createGain();                       // master volume
    this.safety = ctx.createWaveShaper();              // soft clip, only bites near full scale
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 1024 - 1) * 2, a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
    }
    this.safety.curve = curve;
    const pre = ctx.createGain(); pre.gain.value = 0.5;   // the curve spans -2..2
    this.limited = ctx.createGain();
    this.out.connect(pre); pre.connect(this.safety); this.safety.connect(this.limited); this.limited.connect(ctx.destination);
    this.direct = ctx.createGain(); this.direct.gain.value = 0;     // the way round the safety stage, for a dry bank
    this.out.connect(this.direct); this.direct.connect(ctx.destination);

    this.bus = ctx.createGain();
    this.bus.connect(this.out);

    // room: a short synthetic impulse response, since the samples are dry
    this.roomSend = ctx.createGain();
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = makeRoom(ctx);
    this.bus.connect(this.roomSend); this.roomSend.connect(this.convolver); this.convolver.connect(this.out);

    // sympathetic resonance: each open string answers the other five (resonance-worklet.js)
    this.resOut = ctx.createGain();
    this.resOut.connect(this.out);
    this.resIn = ctx.createChannelMerger(this.tuning.length);     // one channel per string
    this.resPole = Math.exp(-2 * Math.PI * 2200 / ctx.sampleRate);
    this.resNode = null;
    if (this.hasWorklet) {
      this.resNode = new AudioWorkletNode(ctx, 'resonance', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: this.tuning.length, channelCountMode: 'explicit', channelInterpretation: 'discrete',
      });
      this.resIn.connect(this.resNode); this.resNode.connect(this.resOut);
    }

    // pitch shared by all voices: bend and vibrato, in cents
    this.pitch = ctx.createGain();
    this.bend = ctx.createConstantSource(); this.bend.offset.value = 0; this.bend.connect(this.pitch); this.bend.start();
    this.lfo = ctx.createOscillator(); this.lfo.frequency.value = 5.4;
    this.lfoDepth = ctx.createGain(); this.lfoDepth.gain.value = 0;
    this.lfo.connect(this.lfoDepth); this.lfoDepth.connect(this.pitch); this.lfo.start();

    this.players = [0, 1].map(() => {
      const strings = this.tuning.map((_, s) => {
        const input = ctx.createGain(), pan = ctx.createStereoPanner();
        input.connect(pan); pan.connect(this.bus);
        input.connect(this.resIn, 0, s);
        return { input, pan, voice: null };
      });
      return { strings };
    });
  }

  // Change settings. Anything left out keeps its value.
  set(changes) {
    Object.assign(this.p, changes);
    const p = this.p, t = this.ctx.currentTime;
    // the first call sets values outright; later ones glide, so a moving slider does not click
    const to = this._ready
      ? (param, v) => param.setTargetAtTime(v, t, 0.02)
      : (param, v) => { param.value = v; };
    this._ready = true;
    to(this.out.gain, p.volume);
    to(this.roomSend.gain, p.room);
    // a string exactly in tune with a held note rings up about 31 dB inside its loop;
    // at the default setting that peak sits roughly 15 dB under the note itself
    to(this.resOut.gain, p.resonance * 0.02);
    to(this.lfoDepth.gain, p.vibrato);
    this.players.forEach((pl, i) => pl.strings.forEach((st, s) => {
      const spread = (s - 2.5) / 2.5 * p.spread;
      const side = p.double ? (i ? p.doubleWidth : -p.doubleWidth) : 0;
      to(st.pan.pan, clamp(side + spread * (p.double ? 0.4 : 1), -1, 1));
    }));
    if ('capo' in changes) this.setCapo(changes.capo);
  }

  setCapo(capo) {
    this.hand.capo = clamp(capo | 0, 0, 9);
    this.hand.setPosition(this.hand.pos);
    this._tuneResonators();
    this.emit('position');
  }

  get capo() { return this.hand.capo; }

  // Tune the six resonating strings to the open strings (above the capo, if any).
  _tuneResonators() {
    if (!this.resNode) return;
    const inFilter = this.resPole / (1 - this.resPole);          // samples of delay the damping adds to the loop
    const delay = this.tuning.map(open => this.ctx.sampleRate / (440 * 2 ** ((open + this.hand.capo - 69) / 12)) - inFilter);
    this.resNode.port.postMessage({ delay, pole: this.resPole, feedback: 0.972 });
  }

  bendTo(cents) { this.bend.offset.setTargetAtTime(cents, this.ctx.currentTime, 0.008); }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, data = {}) { for (const fn of this.listeners) fn(type, data); }
  now() { return this.ctx.currentTime + 0.003; }

  // -------------------------------------------------------------- one string

  layerFor(vel) { const top = this.p.layerSplit; let l = 0; while (l < top.length && vel > top[l]) l++; return l; }
  velDb(vel) { return 20 * this.p.dynamics * Math.log10(clamp(vel, 1, 127) / 127); }

  // Loudness of a sample at a time after its pluck, dB relative to its level.
  envAt(meta, t) {
    const T = this.bank.envTimes, E = meta.env, n = T.length - 1;
    if (t <= T[0]) return E[0];
    for (let i = 1; i <= n; i++) if (t <= T[i]) return E[i - 1] + (E[i] - E[i - 1]) * (t - T[i - 1]) / (T[i] - T[i - 1]);
    return E[n] + (E[n] - E[n - 1]) / (T[n] - T[n - 1]) * (t - T[n]);
  }

  // Which recording plays a note. A place with several takes cycles through them.
  // A place with one recording of its own borrows its two fret neighbours,
  // re-pitched, as extra takes, so the same take is never heard twice running.
  // The second (doubled) guitar always gets a different take from the first.
  _pick(s, fret, layer, player) {
    const store = this.store, cycle = this.p.cycle;
    let members = store.takes(s, fret, layer);
    for (let k = 1; k < store.layers && !members.length; k++) {           // nothing in this layer: the nearest layer that has something
      members = store.takes(s, fret, layer + k);
      if (!members.length) members = store.takes(s, fret, layer - k);
    }
    if (members.length === 1 && fret > 0 && cycle !== 'off' && store.own(members[0], s, fret)) {
      members = [members[0]];
      for (const f of [fret + 1, fret - 1]) {
        const e = f > 0 && store.takes(s, f, layer).find(e => store.own(e, s, f));
        if (e) members.push(e);
      }
    }
    let i = 0;
    if (members.length > 1) {
      const key = s * 1000 + fret * 8 + layer;
      if (player === 0) {
        const c = cycle === 'off' ? 0
          : cycle === 'random' ? (this.cycles.get(key) ?? 0) + 1 + Math.floor(Math.random() * (members.length - 1))
            : (this.cycles.get(key) ?? -1) + 1;
        this.cycles.set(key, c % members.length);
      }
      i = ((this.cycles.get(key) ?? 0) + player) % members.length;
    }
    let want = members[i];
    if (player === 1 && members.length === 1) {       // no second take here: another layer, or failing that the next fret
      const first = members[0];
      for (let k = 1; k < store.layers && want === first; k++) {
        want = store.takes(s, fret, layer + k)[0] ?? store.takes(s, fret, layer - k)[0] ?? first;
      }
      if (want === first) want = store.takes(s, fret + 1, layer)[0] ?? first;
    }
    const pick = e => (e ? { entry: e, take: i, takes: members.length } : null);
    if (!want) return pick(store.nearest(s, fret, layer));
    if (want.state === READY) return pick(want);
    store.load(want, true);
    return pick(store.nearest(s, fret, layer));
  }

  _voice(player, s, entry, fret, when, { gainDb, offset, fadeIn = 0.002, art = 'sustain', vel = 80, midi, cents = 0 }) {
    const ctx = this.ctx, p = this.p, meta = entry.meta;
    entry.used = ++this.store.clock;
    const src = ctx.createBufferSource();
    src.buffer = entry.buffer;
    const detune = (this.tuning[s] + fret - entry.midi) * 100 - meta.c * p.tune + cents + rnd(1.5 * Math.min(1, p.humanize));
    const rate = 2 ** (detune / 1200);
    src.playbackRate.value = rate;
    this.pitch.connect(src.detune);
    const env = ctx.createGain();
    let tail = src, filter = null;
    const f0 = 440 * 2 ** ((this.tuning[s] + fret - 69) / 12);
    const gain = meta.g * lin(this.headroom + gainDb + (p.double ? DOUBLE_DB : 0));
    let peak = gain, decay = 0;
    if (art === 'palm') {          // the palm on the strings: darker, and dying fast; softer playing mutes deeper
      filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 0.5;
      filter.frequency.value = clamp(Math.max(f0 * 2.5, 300 + (vel / 127) ** 1.3 * 2400), 200, 6000);
      peak = gain * 1.5; decay = 0.045 + 0.17 * vel / 127;
    } else if (art === 'dead') {   // strings fully damped by the left hand: a pitched click
      filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 0.5;
      filter.frequency.value = 1700;
      peak = gain * 1.4; decay = 0.02;
    }
    if (filter) { src.connect(filter); tail = filter; }
    tail.connect(env); env.connect(player.strings[s].input);
    env.gain.value = 0;            // closed until the automation opens it, or the first sample leaks at full gain
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(peak, when + fadeIn);
    if (decay) env.gain.setTargetAtTime(0, when + fadeIn + 0.012, decay);
    src.start(when, offset);
    const length = (entry.buffer.duration - offset) / rate;
    const v = {
      src, env, s, fret, midi, entry, meta, rate, art, gainDb, peak,
      pluckAt: when - (offset - meta.on) / rate,       // when the pluck itself is (or would have been) heard
      endAt: decay ? when + decay * 9 : when + length,
      released: false,
    };
    if (decay) src.stop(v.endAt);
    src.onended = () => {
      try { this.pitch.disconnect(src.detune); } catch { /* already gone */ }
      env.disconnect(); filter?.disconnect(); src.disconnect();
      if (player.strings[s].voice === v) player.strings[s].voice = null;
    };
    player.strings[s].voice = v;
    return v;
  }

  // Loudness of a sounding voice at a time, dB (0 = the loudest note of the guitar, full velocity).
  _levelAt(v, t) { return v.meta.l + v.gainDb + this.envAt(v.meta, Math.max(0, (t - v.pluckAt) * v.rate)); }

  // Is a voice still ringing loudly enough that cutting it would be heard?
  _audible(v, t) {
    if (!v || v.released || t >= v.endAt) return false;
    return v.art === 'sustain' ? this._levelAt(v, t) > -45 : t - v.pluckAt < 0.2;
  }

  _hold(param, t, fallback) {
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
    else { param.cancelScheduledValues(t); param.setValueAtTime(fallback, t); }
  }

  // Stop a voice at a time, fading with time constant tau.
  _fade(v, when, tau) {
    if (!v || when >= v.endAt) return;
    this._hold(v.env.gain, when, v.peak);
    v.env.gain.setTargetAtTime(0, when, tau);
    v.endAt = when + tau * 9;
    try { v.src.stop(v.endAt); } catch { /* not started */ }
    v.released = true;
  }

  // Pluck one string at one fret. This is the note every other gesture is made of.
  pluck(s, fret, vel = 80, when = this.now(), { art = this.p.articulation, midi } = {}) {
    const p = this.p;
    midi ??= this.tuning[s] + fret;
    vel = clamp(Math.round(vel), 1, 127);
    let sounded = false, used = null;
    for (let i = 0; i < (p.double ? 2 : 1); i++) {
      const player = this.players[i];
      const t = when + (i ? p.doubleTime * (0.5 + Math.random()) : 0);
      const v2 = i ? clamp(vel + rnd(7), 1, 127) : vel;
      const layer = art === 'dead' ? Math.max(Math.min(1, this.store.layers - 1), this.layerFor(v2)) : this.layerFor(v2);
      const got = this._pick(s, fret, layer, i);
      if (!got) continue;                         // nothing for this string has loaded yet
      const entry = got.entry;
      used ??= got;
      this._fade(player.strings[s].voice, t, 0.004);     // the pick lands on the string and stops it
      const offset = Math.max(0, entry.meta.on - p.startTime);
      this._voice(player, s, entry, fret, t, {
        gainDb: this.velDb(v2) + rnd(0.6 * Math.min(1, p.humanize)), offset, art, vel: v2, midi,
        fadeIn: offset > 0 ? 0.002 : 0.0005, cents: (art === 'palm' ? 4 : 0) + (i ? 3 : 0),
      });
      sounded = true;
    }
    if (sounded) this.emit('pluck', { s, fret, vel, when, art, ...this._told(s, fret, used) });
    return sounded;
  }

  // What the page is told about the recording behind a note.
  _told(s, fret, got) {
    if (!got) return {};
    const e = got.entry;
    return { layer: e.layer, shift: this.tuning[s] + fret - e.midi, sampleFret: e.fret, sampleMidi: e.midi, take: got.take, takes: got.takes };
  }

  // Hammer-on, pull-off or slide: the string is already sounding and the left hand
  // changes its pitch without a new pluck. The new fret's own sample is used, entered
  // after its attack and matched to how loud the string is at that moment.
  legato(s, fret, vel = 80, when = this.now(), { kind = this.p.legato, midi } = {}) {
    midi ??= this.tuning[s] + fret;
    const lead = this.players[0].strings[s].voice;
    if (!lead || when >= lead.endAt || lead.art !== 'sustain') return this.pluck(s, fret, vel, when, { midi });
    const from = lead.fret, up = fret > from;
    const slideTime = kind === 'slide' ? clamp(0.05 * Math.abs(fret - from) ** 0.8 * (1.5 - vel / 127), 0.04, 0.5) : 0;
    const at = when + slideTime;
    let used = null;
    for (let i = 0; i < (this.p.double ? 2 : 1); i++) {
      const player = this.players[i], old = player.strings[s].voice;
      if (!old || when >= old.endAt) continue;
      const got = this._pick(s, fret, old.entry.layer, i);
      if (!got) continue;
      const entry = got.entry;
      used ??= got;
      const m = entry.meta;
      if (slideTime) {           // the finger travels: the old note bends to the new pitch first
        old.src.detune.setValueAtTime(0, when);
        old.src.detune.linearRampToValueAtTime((fret - old.fret) * 100, at);
      }
      const carried = this._levelAt(old, at) + (slideTime ? -1.5 : up ? -2 : -5) + (vel - 64) / 64 * 3;
      const asPlucked = this.velDb(vel);
      const gainDb = clamp(carried - m.l - this.envAt(m, SKIP_ATTACK), asPlucked - 14, asPlucked - 1);
      this._fade(old, at, 0.006);
      this._voice(player, s, entry, fret, at, { gainDb, offset: m.on + SKIP_ATTACK, fadeIn: 0.008, vel, midi, cents: i ? 3 : 0 });
    }
    this.hand.moveTo(fret);
    this.emit('pluck', { s, fret, vel, when: at, art: slideTime ? 'slide' : up ? 'hammer' : 'pull', from, slideFrom: when, ...this._told(s, fret, used) });
    return true;
  }

  // Lift the finger (or damp the string) at a time.
  release(s, when = this.now(), tau) {
    let any = false;
    for (const player of this.players) {
      const v = player.strings[s].voice;
      if (!v || v.released || when >= v.endAt) continue;
      this._fade(v, when, tau ?? (v.fret === this.hand.capo ? this.p.release * 1.8 : this.p.release));
      any = true;
    }
    if (any) this.emit('release', { s, when });
  }

  // Lay the hand across all six strings.
  damp(when = this.now()) {
    for (let s = 0; s < this.tuning.length; s++) this.release(s, when, 0.03);
  }

  // -------------------------------------------------------------- left hand: chords

  // Hold a shape: six frets, -1 for a string left out. null lets go (open strings).
  // Strings whose fret changes stop sounding, as they do when fingers move.
  setChord(frets, when = this.now()) {
    const old = this.chord;
    this.chord = frets ? [...frets] : null;
    if (!this.p.letRing) {
      for (let s = 0; s < this.tuning.length; s++) {
        const v = this.players[0].strings[s].voice;
        if (v && !v.released && v.fret !== this.fretOf(s)) this.release(s, when);
      }
    }
    if (frets) this.prepare(frets);
    this.emit('chord', { frets: this.chord, old });
  }

  fretOf(s) { return this.chord ? this.chord[s] : this.hand.capo; }

  // Load every recording of the frets about to be played.
  prepare(frets) {
    frets.forEach((f, s) => { if (f >= 0) for (let l = 0; l < this.store.layers; l++) for (const e of this.store.takes(s, f, l)) this.store.load(e, true); });
  }

  // Pluck one string of the shape being held.
  pick(s, vel = 80, when = this.now(), opts = {}) {
    const fret = this.fretOf(s);
    if (fret < 0) return this.pluck(s, this.hand.capo, vel * 0.8, when, { art: 'dead' });
    return this.pluck(s, fret, vel, when, opts);
  }

  // Strum the shape. dir 1 = down (low strings first), -1 = up.
  strum(dir = 1, { vel = 84, when = this.now(), art, from = 0, to = 5, time } = {}) {
    const p = this.p;
    let order = [];
    for (let s = from; s <= to; s++) if (art === 'dead' || this.fretOf(s) >= 0) order.push(s);
    if (dir < 0) { order.reverse(); if (order.length > 4 && from === 0) order = order.slice(0, order.length - 1); }
    const n = order.length;
    if (!n) return;
    const total = (time ?? p.strumTime) * (1.35 - 0.7 * vel / 127) * (art === 'dead' ? 0.6 : 1) * (n / 6);
    order.forEach((s, i) => {
      const along = n > 1 ? i / (n - 1) : 0;
      const t = when + total * along ** 0.9 + Math.abs(rnd(0.0012 * p.humanize));
      const v = vel * (1 - (dir < 0 ? 0.3 : 0.16) * along) * (dir < 0 ? 0.92 : 1) + rnd(5 * p.humanize);
      if (art === 'dead') this.pluck(s, Math.max(this.fretOf(s), this.hand.capo), v, t, { art: 'dead' });
      else this.pick(s, v, t, art ? { art } : {});
    });
  }

  // -------------------------------------------------------------- melody: notes by pitch

  // A note by pitch. The hand finds the string and fret; a note that overlaps the
  // last one on the same string becomes a hammer-on, pull-off or slide.
  noteOn(midi, vel = 80, when = this.now()) {
    if (this.held.has(midi)) this.noteOff(midi, when);
    const p = this.p, capo = this.hand.capo;
    let place = null, legato = false;
    if (p.legato !== 'off' && p.articulation === 'sustain' && this.held.size === 1) {
      const [[prevMidi, prev]] = this.held;
      const fret = midi - this.tuning[prev.s];
      const v = this.players[0].strings[prev.s].voice;
      const reach = p.legato === 'slide' ? 12 : 4;
      if (v && v.midi === prevMidi && when < v.endAt && fret >= capo && fret <= this.store.maxFret(prev.s)
        && fret !== prev.fret && Math.abs(fret - prev.fret) <= reach) {
        place = { s: prev.s, fret }; legato = true;
      }
    }
    if (!place) {
      const busy = this.onString.map(list => list.length > 0);
      const ringing = this.players[0].strings.map(st => this._audible(st.voice, when));
      place = this.hand.choose(midi, busy, ringing);
      if (!place) return null;
    }
    this.held.set(midi, place);
    this.onString[place.s].push(midi);
    if (legato) this.legato(place.s, place.fret, vel, when, { midi });
    else this.pluck(place.s, place.fret, vel, when, { midi });
    this.emit('position');
    return place;
  }

  noteOff(midi, when = this.now()) {
    const place = this.held.get(midi);
    if (!place) return;
    this.held.delete(midi);
    const list = this.onString[place.s];
    list.splice(list.indexOf(midi), 1);
    const v = this.players[0].strings[place.s].voice;
    if (!v || v.midi !== midi) return;
    const under = list[list.length - 1];             // a note still held on this string, under the one lifted
    if (under !== undefined && this.p.legato !== 'off' && this.p.articulation === 'sustain') {
      this.legato(place.s, this.held.get(under).fret, 70, when, { midi: under });
    } else if (!this.p.letRing) {
      this.release(place.s, when);
    }
  }

  // Sustain pedal up: stop every string that has no key holding it.
  ringOff(when = this.now()) {
    for (let s = 0; s < this.tuning.length; s++) if (!this.onString[s].length) this.release(s, when);
  }

  allOff(when = this.now()) {
    this.held.clear();
    this.onString.forEach(l => l.splice(0));
    this.damp(when);
  }
}

// A small wooden room: a few early reflections, then a tail that darkens as it fades.
function makeRoom(ctx) {
  const sr = ctx.sampleRate, len = Math.floor(sr * 1.1);
  const buf = ctx.createBuffer(2, len, sr);
  let seed = 20261113;
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    const pre = Math.floor(sr * 0.006);
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const cutoff = 0.5 * Math.exp(-t * 3.2) + 0.06;        // one-pole coefficient: bright early, dark late
      lp += cutoff * (noise() - lp);
      d[i] = lp * Math.exp(-t / 0.15) * Math.min(1, t / 0.012);
    }
    for (const [ms, g] of [[7, 0.5], [11, -0.4], [17, 0.34], [23, -0.27], [31, 0.2], [38, 0.15]]) {
      const i = Math.floor(sr * (ms + ch * 1.7) / 1000);
      d[i] += g * 0.5;
    }
    let e = 0;
    for (let i = 0; i < len; i++) e += d[i] * d[i];
    const k = 1 / Math.sqrt(e);
    for (let i = 0; i < len; i++) d[i] *= k;
  }
  return buf;
}
