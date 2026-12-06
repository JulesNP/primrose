// Port of Panel.cpp: full-screen fading overlay with buttons and sub-panels.

import { Button } from './button.ts';
import { gfx, SCREEN_H, SCREEN_W } from './gfx.ts';

export abstract class Panel {
  protected w = SCREEN_W;
  protected h = SCREEN_H;
  protected fadeProgress = 0;
  protected visible = false;
  private closeButton = new Button(19 + 21, 19 + 21, 'back');
  private buttons: Button[] = [];
  private subPanels: Panel[] = [];

  constructor() {
    this.closeButton.setVisible(false);
    this.addButton(this.closeButton);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    for (const b of this.buttons) b.setVisible(v);
  }

  isVisible(): boolean {
    return this.visible;
  }

  isFullyVisible(): boolean {
    return this.visible && this.fadeProgress === 1;
  }

  forceVisible(): void {
    this.setVisible(true);
    this.fadeProgress = 1;
    for (const b of this.buttons) b.forceVisible();
  }

  forceInvisible(): void {
    this.setVisible(false);
    this.fadeProgress = 0;
    for (const b of this.buttons) b.forceInvisible();
  }

  isSubPanelVisible(): boolean {
    return this.subPanels.some((p) => p.isVisible());
  }

  protected isSubPanelFullyVisible(): boolean {
    return this.subPanels.some((p) => p.isFullyVisible());
  }

  pointerUp(x: number, y: number): boolean {
    let somePanelVisible = false;
    for (let i = this.subPanels.length - 1; i >= 0; i--) {
      const p = this.subPanels[i]!;
      if (p.isVisible()) {
        somePanelVisible = true;
        if (p.isFullyVisible() && p.pointerUp(x, y)) return true;
      }
    }
    if (!somePanelVisible && this.closeButton.isInside(x, y)) {
      this.closePressed();
      this.setVisible(false);
      return true;
    }
    return false;
  }

  step(): void {
    if (this.visible && this.fadeProgress < 1) {
      this.fadeProgress = Math.min(1, this.fadeProgress + 0.1);
    } else if (!this.visible && this.fadeProgress > 0) {
      this.fadeProgress = Math.max(0, this.fadeProgress - 0.1);
    }
    for (const b of this.buttons) b.step();
    for (const p of this.subPanels) p.step();
  }

  draw(): void {
    if (this.fadeProgress > 0 && !this.isSubPanelFullyVisible()) this.drawBase();
    for (const p of this.subPanels) p.draw();
  }

  protected addSubPanel(p: Panel): void {
    this.subPanels.push(p);
  }

  protected addButton(b: Button): void {
    this.buttons.push(b);
  }

  protected drawBase(): void {
    if (this.fadeProgress <= 0) return;
    gfx.fillBlack(this.fadeProgress);
    for (const b of this.buttons) b.draw();
  }

  protected closePressed(): void {}
}
