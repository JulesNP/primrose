// Port of Button.cpp: a grid cell with a fading label.

import { GridSpace } from './gridSpace.ts';
import { gfx, rgb255 } from './gfx.ts';
import { drawString, drawStringBig } from './text.ts';

const buttonStringColor = rgb255(76, 76, 255);

export class Button {
  readonly x: number;
  readonly y: number;
  private label: string;
  private lastLabel: string | null = null;
  private space: GridSpace;
  private visible = false;
  private fadeProgress = 0;
  private labelTransition = 1;

  constructor(x: number, y: number, label: string) {
    this.x = x;
    this.y = y;
    this.label = label;
    this.space = new GridSpace(x, y);
  }

  setString(s: string): void {
    this.lastLabel = this.label;
    this.label = s;
    this.labelTransition = 0;
  }

  forceString(s: string): void {
    this.lastLabel = this.label;
    this.label = s;
    this.labelTransition = 1;
  }

  getString(): string {
    return this.label;
  }

  isInside(x: number, y: number): boolean {
    return Math.abs(x - this.x) < 23 && Math.abs(y - this.y) < 23;
  }

  setVisible(v: boolean): void {
    this.visible = v;
  }

  isVisible(): boolean {
    return this.visible;
  }

  forceVisible(): void {
    this.visible = true;
    this.fadeProgress = 1;
  }

  forceInvisible(): void {
    this.visible = false;
    this.fadeProgress = 0;
  }

  step(): void {
    if (this.visible && this.fadeProgress < 1) {
      this.fadeProgress = Math.min(1, this.fadeProgress + 0.1);
    } else if (!this.visible && this.fadeProgress > 0) {
      this.fadeProgress = Math.max(0, this.fadeProgress - 0.1);
    }
    if (this.labelTransition < 1) this.labelTransition = Math.min(1, this.labelTransition + 0.2);
  }

  draw(): void {
    if (this.fadeProgress <= 0) return;
    this.space.drawGrid(this.fadeProgress);
    gfx.blend = 'add';
    // short labels use the big font, as in the original
    const draw = (s: string, a: number) =>
      (this.label.length < 3 ? drawStringBig : drawString)(s, 'center', this.x, this.y, buttonStringColor, a);
    if (this.labelTransition > 0) draw(this.label, this.fadeProgress * this.labelTransition);
    if (this.labelTransition < 1 && this.lastLabel !== null) {
      draw(this.lastLabel, this.fadeProgress * (1 - this.labelTransition));
    }
    gfx.blend = 'normal';
  }
}
