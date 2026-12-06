// WebAudio port of sound.cpp. The same samples are synthesized at the same
// 11025 Hz rate: band-limited square-wave placement tones (one per color)
// and Shepard-tone clearing chords (one per chain step), panned by column.

import { prefs } from './prefs.ts';

const RATE = 11025;
const placementStepMap = [0, 3, 7, 10, 8, 5, 2];
const clearingStepMap = [0, 2, 4, 5, 7, 9, 11];
const N_LIMIT_MAX = 20;
const twelfthRootOfTwo = Math.pow(2, 1 / 12);

const squareWave = (t: number, nLimit: number): number => {
  let sum = 0;
  for (let n = 1; n < nLimit; n += 2) sum += (1 / n) * Math.sin(n * t);
  return sum;
};

const fillTone = (out: Float32Array, freq: number, numSamples: number, skip = 0): void => {
  const nyquist = RATE / 2;
  const nLimit = Math.min(N_LIMIT_MAX, Math.trunc(nyquist / freq));
  const sinFactor = (1 / RATE) * freq * 2 * Math.PI;
  const envSinFactor = (1 / numSamples) * Math.PI;
  for (let i = skip; i < skip + numSamples; i++) {
    // envelope uses the absolute index i, as in the original
    out[i] = squareWave(i * sinFactor, nLimit) * Math.sin(i * envSinFactor);
  }
};

const makeBank = (): Float32Array[] => {
  const baseFreq = 60;
  const bank: Float32Array[] = [];
  for (let i = 0; i < 7; i++) {
    const n = Math.trunc(0.2 * RATE);
    const s = new Float32Array(n);
    fillTone(s, baseFreq * Math.pow(twelfthRootOfTwo, placementStepMap[i]!), n);
    bank.push(s);
  }
  for (let i = 0; i < 7; i++) {
    let freqA = baseFreq * Math.pow(twelfthRootOfTwo, clearingStepMap[i]!);
    let freqB = baseFreq * Math.pow(twelfthRootOfTwo, clearingStepMap[i]! + 7);
    const n = Math.trunc(0.4 * RATE);
    const half = Math.trunc(n / 2);
    const w0 = i / 12;
    const weights = [w0, 0.5 + w0, 1 - w0, 0.5 - w0].map((w) => w * 0.5);
    const mix = new Float32Array(n);
    for (let t = 0; t < 4; t++) {
      const part = new Float32Array(n);
      fillTone(part, freqA, half, 0);
      fillTone(part, freqB, half, half);
      for (let j = 0; j < n; j++) mix[j]! += weights[t]! * part[j]!;
      freqA *= 2;
      freqB *= 2;
    }
    bank.push(mix);
  }
  return bank;
};

class Sound {
  private ctx: AudioContext | null = null;
  private buffers: AudioBuffer[] = [];
  private master: GainNode | null = null;

  /** must be called from a user gesture (browser autoplay rules) */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
      } catch {
        return;
      }
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.buffers = makeBank().map((data) => {
        const b = this.ctx!.createBuffer(1, data.length, RATE);
        b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
        return b;
      });
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private play(index: number, left: number, right: number): void {
    if (!prefs.sound || !this.ctx || !this.master) return;
    const buf = this.buffers[index];
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const merger = this.ctx.createChannelMerger(2);
    const gl = this.ctx.createGain();
    const gr = this.ctx.createGain();
    gl.gain.value = left;
    gr.gain.value = right;
    src.connect(gl).connect(merger, 0, 0);
    src.connect(gr).connect(merger, 0, 1);
    merger.connect(this.master);
    src.start();
  }

  playPlacement(color: number, left: number, right: number): void {
    this.play(color, left * 0.5, right * 0.5);
  }

  playClearing(color: number, groupSize: number, chainLength: number, left: number, right: number): void {
    void color;
    const loudness = 0.75 * (1 - Math.pow(10, -groupSize / 20)) + 0.25;
    const index = 7 + ((chainLength - 1) % 7);
    this.play(index, loudness * left, loudness * right);
  }
}

export const sound = new Sound();
