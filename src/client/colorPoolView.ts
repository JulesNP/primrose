// Visual port of ColorPool.cpp: the row of active colors, with countdowns to
// the next color change. The logic state comes from the shared engine.

import type { PoolState } from '../shared/engine.ts';
import { NUM_COLORS, poolSlotActive } from '../shared/engine.ts';
import { GridSpace, LEFT, RIGHT } from './gridSpace.ts';
import { gfx, rgb255 } from './gfx.ts';
import type { Color } from './gfx.ts';
import { drawCounter, drawCounterBig } from './text.ts';
import type { CounterFn } from './text.ts';
import { prefs } from './prefs.ts';

const addCountColor = rgb255(76, 76, 255);
const removeCountColor = rgb255(0, 0, 0);

const initialPool = (): PoolState => ({
  numActiveColors: 3,
  colorsToSkip: 0,
  endPhase: false,
  endPhaseFirstColor: false,
  stepsBetweenUpdates: 96,
  stepsUntilUpdate: 96,
  level: 1,
});

export class ColorPoolView {
  readonly x: number;
  readonly y: number;
  readonly spaces: GridSpace[] = [];
  private p: PoolState = initialPool();
  private someMovesMade = false;
  private lastStepCount = 96;
  private transition = 1;
  private rewinding = false;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
    for (let i = 0; i < NUM_COLORS; i++) this.spaces.push(new GridSpace(x + (i - 3) * 40, y));
    for (let i = 0; i < NUM_COLORS - 1; i++) {
      this.spaces[i]!.neighbors[RIGHT] = this.spaces[i + 1]!;
      this.spaces[i + 1]!.neighbors[LEFT] = this.spaces[i]!;
    }
    for (let i = 0; i < 3; i++) this.spaces[i]!.setColor(i);
  }

  private applyColors(): void {
    for (let i = 0; i < NUM_COLORS; i++) {
      const want = poolSlotActive(this.p, i) ? i : -1;
      if (this.spaces[i]!.pieceColor !== want) this.spaces[i]!.setColor(want);
    }
  }

  /** ColorPool::restoreFromSavedState: everything fades in together */
  restore(p: PoolState, someMovesMade: boolean): void {
    this.p = { ...p };
    for (const s of this.spaces) s.setColor(-1);
    for (const s of this.spaces) s.setColor(-1);
    this.applyColors();
    this.someMovesMade = someMovesMade;
    this.lastStepCount = p.stepsUntilUpdate;
    this.transition = 1;
    this.rewinding = false;
  }

  /** after ColorPool::registerMove */
  registerMove(p: PoolState): void {
    this.someMovesMade = true;
    this.transition = 0;
    this.p = { ...p };
    this.applyColors();
  }

  /** after ColorPool::deRegisterMove */
  deRegisterMove(p: PoolState): void {
    this.p = { ...p };
    this.transition = 0;
    this.rewinding = true;
  }

  step(): void {
    for (const s of this.spaces) s.step();
    if (this.transition < 1) {
      this.transition += 0.2;
      if (this.transition >= 1) {
        this.transition = 1;
        this.lastStepCount = this.p.stepsUntilUpdate;
        this.rewinding = false;
      }
    }
  }

  draw(alpha = 1): void {
    const p = this.p;
    const s = this.spaces;
    for (const sp of s) sp.drawGrid(alpha);
    for (const sp of s) sp.drawPieceCenter(alpha);
    for (const sp of s) sp.drawPieceHalo(alpha);

    // in colorblind mode removal counters move aside so symbols stay visible
    const addFn: CounterFn = drawCounterBig;
    const removeFn: CounterFn = prefs.colorblind ? drawCounter : drawCounterBig;
    const rmX = prefs.colorblind ? -20 + 8 : 0;
    const rmY = prefs.colorblind ? -20 + 5 : 0;

    type Style = { fn: CounterFn; color: Color; dx: number; dy: number; blend: 'add' | 'normal' };
    const addStyle: Style = { fn: addFn, color: addCountColor, dx: 0, dy: 0, blend: 'add' };
    const removeStyle: Style = { fn: removeFn, color: removeCountColor, dx: rmX, dy: rmY, blend: 'normal' };
    const counter = (st: Style, n: number, i: number, a: number) => {
      gfx.blend = st.blend;
      st.fn(n, s[i]!.x + st.dx, s[i]!.y + st.dy, st.color, a);
    };
    const showLast = () =>
      this.transition < 1 && (this.lastStepCount > 1 || this.rewinding) && this.someMovesMade;

    // counters are hidden during the end game to thwart planning
    if (!p.endPhase) {
      let i: number;
      let st: Style;
      if (p.numActiveColors < NUM_COLORS || p.endPhase) {
        i = p.numActiveColors;
        if (p.endPhase && p.numActiveColors > NUM_COLORS - 1) i = 0;
        st = addStyle;
      } else {
        i = p.colorsToSkip;
        st = removeStyle;
      }
      counter(st, p.stepsUntilUpdate, i, this.transition * alpha);
      if (showLast()) counter(st, this.lastStepCount, i, (1 - this.transition) * alpha);

      let lastSpaceIndex = -1;
      if (i > 0 && p.numActiveColors < NUM_COLORS) lastSpaceIndex = i - 1;
      else if (p.numActiveColors === NUM_COLORS && p.colorsToSkip === 0) lastSpaceIndex = NUM_COLORS - 1;
      else if (p.numActiveColors === NUM_COLORS && p.colorsToSkip > 0) lastSpaceIndex = i - 1;

      if (lastSpaceIndex >= 0 && this.someMovesMade) {
        const dc = s[lastSpaceIndex]!.drawColor;
        if (
          dc === null ||
          (p.colorsToSkip <= 0 && dc.a < 1) ||
          (p.colorsToSkip > 0 && dc.a > 0)
        ) {
          // fade the "1" out on the last space as its color fades in/out
          if (p.colorsToSkip === 0) {
            const a = dc ? 1 - dc.a : 1;
            if (a > 0) counter(addStyle, 1, lastSpaceIndex, a * alpha);
          } else {
            const a = dc ? dc.a : 0;
            if (a > 0) counter(removeStyle, 1, lastSpaceIndex, a * alpha);
          }
        }
      }
    }

    if (p.endPhase && p.endPhaseFirstColor) {
      // smooth "1" fade-out on the last color when the end phase begins
      const last = NUM_COLORS - 2;
      const dc = s[last]!.drawColor;
      if (dc && dc.a > 0) counter(removeStyle, 1, last, dc.a * alpha);
    }
    gfx.blend = 'normal';
  }
}
