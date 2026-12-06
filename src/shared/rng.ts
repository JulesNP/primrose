// Bit-exact port of minorGems CustomRandomSource (RandomSource32 subclass)
// used by the original Primrose. All arithmetic is unsigned 32-bit.

const custNum1 = (s: number): number => (Math.imul(s, 0xfea09b9d) + 1) >>> 0;
const custNum2 = (s: number): number =>
  (Math.imul((s ^ custNum1(s)) >>> 0, 0x9c129511) + 1) >>> 0;
const custNum3 = (s: number): number => (Math.imul(s, 0x2512cfb8) + 1) >>> 0;
const custNum4 = (s: number): number =>
  (Math.imul((s ^ custNum3(s)) >>> 0, 0xb89c8895) + 1) >>> 0;
const custNum5 = (s: number): number => (Math.imul(s, 0x6bf962c1) + 1) >>> 0;
const custNum6 = (s: number): number =>
  (Math.imul((s ^ custNum5(s)) >>> 0, 0x4bf962c1) + 1) >>> 0;

// RandomSource32: invMAX = (float)1 / (float)MAX, where (float)4294967295
// rounds to 2^32, so invMAX is exactly 2^-32.
const INV_MAX_F = Math.fround(1 / Math.fround(4294967295));
// mInvMAXPlusOne = 1.0 / ( (float)MAX + 1.0 ) = 1 / (2^32 + 1) in double
const INV_MAX_PLUS_ONE = 1.0 / (Math.fround(4294967295) + 1.0);

export class CustomRandomSource {
  private state: number;
  private savedState: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
    this.savedState = this.state;
  }

  private genRand32(): number {
    const s = this.state;
    this.state = (custNum2(s) ^ (custNum4(s) >>> 11) ^ (custNum6(s) >>> 22)) >>> 0;
    return this.state;
  }

  getRandomInt(): number {
    return this.genRand32();
  }

  /** float in [0,1], computed in single precision like the C++ */
  getRandomFloat(): number {
    return Math.fround(Math.fround(this.genRand32()) * INV_MAX_F);
  }

  /** int in [start, end] inclusive */
  getRandomBoundedInt(start: number, end: number): number {
    const randFloat = this.genRand32() * INV_MAX_PLUS_ONE;
    const onePastRange = end + 1;
    const magnitude = Math.trunc(randFloat * (onePastRange - start));
    return magnitude + start;
  }

  reseed(seed: number): void {
    this.state = seed >>> 0;
  }

  saveState(): void {
    this.savedState = this.state;
  }

  rewindState(): void {
    this.state = this.savedState;
  }

  clone(): CustomRandomSource {
    const r = new CustomRandomSource(this.state);
    r.savedState = this.savedState;
    return r;
  }

  getState(): number {
    return this.state;
  }
}
