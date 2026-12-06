// Visual port of NextPieceDisplay.cpp: the upcoming pair, with a blinking
// glow on the piece to be placed next.

import { GridSpace, BOTTOM, TOP } from './gridSpace.ts';
import { gfx, rgb } from './gfx.ts';

const lineWhite = rgb(1, 1, 1);
const white = rgb(1, 1, 1);

export class NextPieceView {
  readonly x: number;
  readonly y: number;
  readonly spaces: [GridSpace, GridSpace];
  private blinkTime = 0;

  constructor(x: number, y: number, colors: [number, number] = [-1, -1]) {
    this.x = x;
    this.y = y;
    const a = new GridSpace(x, y - 20);
    const b = new GridSpace(x, y + 20);
    a.neighbors[BOTTOM] = b;
    b.neighbors[TOP] = a;
    this.spaces = [a, b];
    a.setColor(colors[0]);
    b.setColor(colors[1]);
  }

  /** NextPieceDisplay::getNextPiece (the color itself comes from the engine) */
  takeNext(): void {
    this.spaces[0].setColor(-1);
  }

  /** NextPieceDisplay::update, given the engine's resulting pair */
  update(next: readonly [number, number]): void {
    const [a, b] = this.spaces;
    if (b.isEmpty()) {
      a.setColor(next[0]);
      b.setColor(next[1]);
    } else {
      a.setColor(b.pieceColor);
      b.setColor(-1);
    }
  }

  /** jump straight to a state (restore / undo), fading in */
  set(next: readonly [number, number]): void {
    for (let i = 0; i < 2; i++) {
      const s = this.spaces[i]!;
      if (s.pieceColor !== next[i]) s.setColor(next[i]!);
    }
  }

  draw(alpha = 1): void {
    const [a] = this.spaces;
    const border = 10;
    gfx.blend = 'normal';
    gfx.drawSprite('gridLineTop', a.x, a.y - border, 32, 32, lineWhite, alpha);
    gfx.drawSprite('gridLineLeft', a.x - border, a.y, 32, 32, lineWhite, alpha);
    gfx.drawSprite('gridLineRight', a.x + border, a.y, 32, 32, lineWhite, alpha);

    for (const s of this.spaces) s.drawGrid(alpha);
    for (const s of this.spaces) s.drawPieceCenter(alpha);

    if (a.drawColor) {
      let glow = Math.sin(this.blinkTime - Math.PI / 2) * 0.5 + 0.5;
      glow *= a.drawColor.a * 0.5;
      if (glow > 0) {
        gfx.blend = 'normal';
        gfx.drawSprite('pieceBrightHalo', a.x, a.y, 32, 32, a.drawColor, glow * alpha);
        gfx.blend = 'add';
        gfx.drawSprite('pieceBrightCenter', a.x, a.y, 32, 32, white, glow * alpha);
        gfx.blend = 'normal';
      }
      if (a.drawColor.a === 0) this.blinkTime = 0;
    } else {
      this.blinkTime = 0;
    }

    for (const s of this.spaces) s.drawPieceHalo(alpha);
  }

  step(): void {
    for (const s of this.spaces) s.step();
    this.blinkTime += 0.2;
  }
}
