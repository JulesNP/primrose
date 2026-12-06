// Visual port of GridSpace.cpp: color cross-fades, clear halos, score pips,
// active markers. Game rules live in the shared engine; this class only
// animates what the engine decided. Colors are palette indices (-1 = empty).

import { COLORBLIND_SYMBOLS, PIECE_COLORS } from '../shared/engine.ts';
import { gfx, linearSum, rgb, rgb255 } from './gfx.ts';
import type { Color } from './gfx.ts';
import { drawScorePip, drawStringBig } from './text.ts';
import { prefs } from './prefs.ts';

export const TOP = 0;
export const RIGHT = 1;
export const BOTTOM = 2;
export const LEFT = 3;

export const paletteColor = (i: number): Color => {
  const c = PIECE_COLORS[i]!;
  return rgb255(c[0], c[1], c[2]);
};

const gridLineColor = rgb(1, 1, 1);
const scorePipColor = rgb255(255, 255, 160);
const white = rgb(1, 1, 1);

/** hook for GridSpace's addToScore() calls (set by the game) */
export const scoreSink: { add: (n: number) => void } = { add: () => {} };

const invertedFor = (i: number): Color => {
  const c = paletteColor(i);
  const v = c.r + c.g + c.b > 1.5 ? 0 : 1;
  return rgb(v, v, v);
};

export class GridSpace {
  x: number;
  y: number;
  neighbors: (GridSpace | null)[] = [null, null, null, null];

  active = false;
  activeMarkerVisible = true;
  markedForClearing = false;
  score = 0;
  addToGlobalScore = true;

  drawColor: Color | null = null;
  pieceColor = -1;
  lastColor = -1;
  colorShiftProgress = 0;
  brightHalo = false;
  brightHaloProgress = 0;
  activeProgress = 0;
  scoreFade = 0;
  scoreSent = false;
  private pauseStepsAfterAnimationDone = 999;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }

  isInside(x: number, y: number): boolean {
    return Math.abs(x - this.x) < 20 && Math.abs(y - this.y) < 20;
  }

  isEmpty(): boolean {
    return this.pieceColor < 0;
  }

  setColor(c: number): void {
    this.lastColor = this.pieceColor;
    this.pieceColor = c;
    this.colorShiftProgress = 0;
  }

  /** visual part of GridSpace::flipToClear (neighbor flips come from the engine) */
  startClear(score: number): void {
    this.score = score;
    this.brightHaloProgress = 0;
    this.brightHalo = true;
    this.scoreFade = 1;
    this.scoreSent = false;
  }

  /** full GridSpace::flipToClear, used by the tutorial demos */
  flipToClear(): void {
    this.startClear(this.score);
    for (const n of this.neighbors) {
      if (n && !n.isEmpty() && !n.markedForClearing && n.pieceColor !== this.pieceColor) {
        n.setColor(this.pieceColor);
      }
    }
  }

  drawGrid(alpha = 1): void {
    gfx.blend = 'normal';
    gfx.drawSprite('gridLineTop', this.x, this.y, 32, 32, gridLineColor, alpha);
    gfx.drawSprite('gridLineLeft', this.x, this.y, 32, 32, gridLineColor, alpha);
    if (!this.neighbors[BOTTOM]) gfx.drawSprite('gridLineBottom', this.x, this.y, 32, 32, gridLineColor, alpha);
    if (!this.neighbors[RIGHT]) gfx.drawSprite('gridLineRight', this.x, this.y, 32, 32, gridLineColor, alpha);
    if (this.activeProgress > 0) {
      gfx.drawSprite('plus', this.x, this.y, 16, 16, gridLineColor, alpha * this.activeProgress);
    }
  }

  drawPieceCenter(alpha = 1): void {
    gfx.blend = 'normal';
    const dc = this.drawColor;
    if (dc && dc.a > 0) {
      gfx.drawSprite('pieceCenter', this.x, this.y, 32, 32, dc, dc.a * alpha);
      if (prefs.colorblind) {
        if (this.pieceColor >= 0) {
          drawStringBig(COLORBLIND_SYMBOLS[this.pieceColor]!, 'center', this.x, this.y,
            invertedFor(this.pieceColor), this.colorShiftProgress * alpha);
        }
        if (this.lastColor >= 0) {
          drawStringBig(COLORBLIND_SYMBOLS[this.lastColor]!, 'center', this.x, this.y,
            invertedFor(this.lastColor), (1 - this.colorShiftProgress) * alpha);
        }
      }
    }
    if (this.pieceColor < 0 && this.score > 0) {
      const pipAlpha = this.colorShiftProgress * this.scoreFade * alpha;
      if (pipAlpha > 0) drawScorePip(this.score, this.x, this.y, scorePipColor, pipAlpha);
    }
    this.pauseStepsAfterAnimationDone++;
  }

  drawPieceHalo(alpha = 1): void {
    gfx.blend = 'normal';
    const dc = this.drawColor;
    if (dc && dc.a > 0) {
      gfx.drawSprite('pieceHalo', this.x, this.y, 32, 32, dc, dc.a * alpha);
      if (this.brightHalo && this.brightHaloProgress > 0) {
        gfx.drawSprite('pieceBrightHalo', this.x, this.y, 32, 32, dc, this.brightHaloProgress * dc.a * alpha);
        gfx.blend = 'add';
        gfx.drawSprite('pieceBrightCenter', this.x, this.y, 32, 32, white, this.brightHaloProgress * dc.a * alpha);
        gfx.blend = 'normal';
      }
    }
  }

  step(): void {
    this.drawColor = null;
    if (this.lastColor >= 0 || this.pieceColor >= 0) {
      const blendA =
        this.lastColor < 0
          ? { ...paletteColor(this.pieceColor), a: 0 }
          : paletteColor(this.lastColor);
      const blendB =
        this.pieceColor < 0
          ? { ...paletteColor(this.lastColor), a: 0 }
          : paletteColor(this.pieceColor);
      this.drawColor = linearSum(blendB, blendA, this.colorShiftProgress);

      if (this.colorShiftProgress < 1) {
        // slow shift between colors, faster shift to on or off
        this.colorShiftProgress += this.lastColor >= 0 && this.pieceColor >= 0 ? 0.1 : 0.2;
      }
      if (this.colorShiftProgress > 1) this.colorShiftProgress = 1;
    }

    if (this.brightHalo) {
      if (this.brightHaloProgress === 1) {
        if (this.pieceColor >= 0) {
          this.setColor(-1);
        } else if (this.colorShiftProgress === 1) {
          this.brightHaloProgress = 0;
          this.brightHalo = false;
        }
      } else {
        this.brightHaloProgress += 0.1;
        if (this.brightHaloProgress > 1) this.brightHaloProgress = 1;
      }
    }

    if (this.scoreFade > 0 && !this.brightHalo && this.colorShiftProgress === 1) {
      if (!this.scoreSent) {
        if (this.addToGlobalScore) scoreSink.add(this.score);
        this.scoreSent = true;
      }
      this.scoreFade -= 0.075;
      if (this.scoreFade < 0) {
        this.scoreFade = 0;
        this.score = 0;
      }
    }

    if (this.active && this.activeMarkerVisible && this.activeProgress < 1) {
      this.activeProgress += 0.2;
      if (this.activeProgress > 1) this.activeProgress = 1;
    } else if (!this.active && this.activeProgress > 0) {
      this.activeProgress -= 0.2;
      if (this.activeProgress < 0) this.activeProgress = 0;
    }
  }

  isAnimationDone(): boolean {
    if (this.drawColor === null) return true;
    if (this.colorShiftProgress === 1 && !this.brightHalo && this.scoreFade === 0) {
      return this.pauseStepsAfterAnimationDone >= 4;
    }
    this.pauseStepsAfterAnimationDone = 0;
    return false;
  }
}

/** Links a row-major grid of spaces as neighbors (as newGame() did). */
export const linkGrid = (spaces: GridSpace[], w: number, h: number): void => {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = spaces[y * w + x]!;
      if (y > 0) s.neighbors[TOP] = spaces[(y - 1) * w + x]!;
      if (y < h - 1) s.neighbors[BOTTOM] = spaces[(y + 1) * w + x]!;
      if (x > 0) s.neighbors[LEFT] = spaces[y * w + x - 1]!;
      if (x < w - 1) s.neighbors[RIGHT] = spaces[y * w + x + 1]!;
    }
  }
};
