// Sympathetic resonance: six open strings that answer what the others play.
//
// Input: one channel per string (what that string is sounding).
// Each string is a delay one period long, fed back on itself through a one-pole
// low-pass. It is driven by the other five strings, never by itself.
// Output: the sum of the six, mono.
//
// This runs in a worklet because the loop has to be exact to the sample; a
// feedback loop built from Web Audio nodes is a whole block (128 samples) late.

class Resonance extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048; this.mask = this.size - 1; this.w = 0;
    this.lines = Array.from({ length: 6 }, () => new Float32Array(this.size));
    this.state = new Float64Array(6);
    this.delay = new Float64Array(6);      // loop length in samples, 0 = string off
    this.feedback = 0.972;
    this.pole = 0.75;
    this.port.onmessage = ({ data }) => {
      if (data.delay) this.delay.set(data.delay);
      if (data.feedback !== undefined) this.feedback = data.feedback;
      if (data.pole !== undefined) this.pole = data.pole;
    };
  }

  process(inputs, outputs) {
    const input = inputs[0], out = outputs[0][0];
    const { lines, state, delay, mask, size, feedback, pole } = this;
    const x = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < out.length; i++) {
      let sum = 0;
      for (let c = 0; c < 6; c++) { x[c] = input[c] ? input[c][i] : 0; sum += x[c]; }
      let y = 0;
      for (let r = 0; r < 6; r++) {
        const d = delay[r];
        if (d < 2) continue;
        let pos = this.w - d; if (pos < 0) pos += size;
        const i0 = pos | 0, frac = pos - i0;
        const a = lines[r][i0], b = lines[r][(i0 + 1) & mask];
        state[r] += (1 - pole) * (a + (b - a) * frac - state[r]);
        let v = sum - x[r] + feedback * state[r];
        if (v < 1e-18 && v > -1e-18) v = 0;
        lines[r][this.w] = v;
        y += state[r];
      }
      out[i] = y;
      this.w = (this.w + 1) & mask;
    }
    return true;
  }
}

registerProcessor('resonance', Resonance);
