// Ports of MenuPanel.cpp, TutorialPanel{,B,C}.cpp and HighScorePanel.cpp.
// On Reddit the menu's "new game"/"edit name" rows become "daily game" and
// "free play", because players are identified by their Reddit username.

import type { LeaderboardResponse, ScoreEntry } from '../shared/api.ts';
import { computeEarLoudness } from '../shared/engine.ts';
import { Button } from './button.ts';
import { ColorPoolView } from './colorPoolView.ts';
import { gfx, rgb, rgb255 } from './gfx.ts';
import { GridSpace, linkGrid } from './gridSpace.ts';
import { NextPieceView } from './nextPieceView.ts';
import { Panel } from './panel.ts';
import { prefs } from './prefs.ts';
import { sound } from './sound.ts';
import { drawScore, drawString, drawStringBig } from './text.ts';

const menuItemColor = rgb255(76, 76, 255);
const tutorialTextColor = rgb255(255, 255, 160);
const scoreHeaderColor = rgb255(76, 76, 255);
const scoreNumberColor = rgb255(255, 255, 160);
const scoreRuleColor = rgb(1, 1, 1);

// demo colors (indices into the palette): orange, green, purple
const DEMO = [0, 1, 2] as const;

const makeDemoGrid = (yOffset: number, addToGlobalScore: boolean): GridSpace[] => {
  const spaces: GridSpace[] = [];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 7; x++) {
      const s = new GridSpace(x * 40 + 19 + 21, y * 40 + yOffset + 21);
      s.addToGlobalScore = addToGlobalScore;
      spaces.push(s);
    }
  }
  linkGrid(spaces, 7, 4);
  return spaces;
};

const drawDemoGrid = (spaces: GridSpace[], alpha: number) => {
  for (const s of spaces) s.drawGrid(alpha);
  for (const s of spaces) s.drawPieceCenter(alpha);
  for (const s of spaces) s.drawPieceHalo(alpha);
};

const placementSound = (s: GridSpace, x: number) => {
  const [l, r] = computeEarLoudness(x);
  sound.playPlacement(s.pieceColor, l, r);
};

const clearDemo = (spaces: GridSpace[], xs: number[], score: number, chain: number) => {
  let lw = 0;
  let rw = 0;
  const color = spaces[0]!.pieceColor;
  spaces.forEach((s, k) => {
    s.score = score;
    s.flipToClear();
    const [l, r] = computeEarLoudness(xs[k]!);
    lw += l;
    rw += r;
  });
  sound.playClearing(color, spaces.length, chain, lw / spaces.length, rw / spaces.length);
};

// ---------------------------------------------------------------------------

class TutorialPanelC extends Panel {
  private pool: ColorPoolView;
  private grid: GridSpace[];
  private at = (y: number, x: number) => this.grid[y * 7 + x]!;
  private innerA: GridSpace[];
  private innerB: GridSpace[];
  private outerA: GridSpace[];
  private outerB: GridSpace[];
  private key: GridSpace;
  private stage = 0;
  private stepCount = 0;

  constructor() {
    super();
    this.pool = new ColorPoolView(this.w / 2, this.h - 20 - 19 - 1 - 20);
    this.grid = makeDemoGrid(Math.trunc(this.h / 3) - 12, false);
    this.innerA = [this.at(1, 2)];
    this.innerB = [this.at(1, 4), this.at(1, 5), this.at(1, 6), this.at(2, 6)];
    this.outerA = [this.at(0, 2), this.at(1, 3), this.at(2, 2)];
    this.outerB = [this.at(0, 4), this.at(0, 5), this.at(0, 6), this.at(3, 6), this.at(2, 5), this.at(2, 4)];
    this.key = this.at(1, 1);
    this.setStageZero();
  }

  private setStageZero() {
    for (const s of this.innerA) s.setColor(DEMO[1]);
    for (const s of this.innerB) s.setColor(DEMO[2]);
    for (const s of this.outerA) s.setColor(DEMO[0]);
    for (const s of this.outerB) s.setColor(DEMO[1]);
    this.key.setColor(-1);
  }

  override step(): void {
    super.step();
    this.pool.step();
    for (const s of this.grid) s.step();
    if (this.isVisible() && !this.isSubPanelVisible()) this.stepCount++;
    else {
      this.stage = 0;
      this.stepCount = 0;
    }
    if (
      this.stage === 0 &&
      (!this.key.isEmpty() || this.innerA[0]!.isEmpty() || this.innerB[0]!.isEmpty()) &&
      this.innerA[0]!.isAnimationDone() &&
      this.innerB[0]!.isAnimationDone()
    ) {
      this.setStageZero();
    }
    if (this.stepCount >= 50) {
      this.stepCount = 0;
      this.stage++;
      if (this.stage > 6) this.stage = 0;
      if (this.stage === 0) this.setStageZero();
      else if (this.stage === 2) {
        this.key.setColor(DEMO[0]);
        placementSound(this.key, 1);
      } else if (this.stage === 3) clearDemo(this.innerA, [2], 10, 1);
      else if (this.stage === 4) clearDemo(this.innerB, [4, 5, 6, 6], 320, 2);
      else if (this.stage === 6) {
        for (const s of this.grid) s.setColor(-1);
        this.stepCount += 25;
      }
    }
  }

  protected override drawBase(): void {
    super.drawBase();
    if (this.fadeProgress <= 0) return;
    const a = this.fadeProgress;
    gfx.blend = 'normal';
    const top = this.at(0, 0).y;
    const bottom = this.at(3, 0).y;
    drawString('chain reactions are possible', 'left', 19, top - 20 - 60, tutorialTextColor, a);
    drawString('and longer chains score even', 'left', 19, top - 20 - 40, tutorialTextColor, a);
    drawString('more points', 'left', 19, top - 20 - 20, tutorialTextColor, a);
    drawString('make use of grid edges too', 'left', 19, bottom + 20 + 20, tutorialTextColor, a);
    drawString('three colors to start and new', 'left', 19, this.pool.y - 20 - 40, tutorialTextColor, a);
    drawString('color added in ninety six moves', 'left', 19, this.pool.y - 20 - 20, tutorialTextColor, a);
    drawString('score even more in later phases', 'left', 19, this.pool.y + 20 + 20, tutorialTextColor, a);
    drawDemoGrid(this.grid, a);
    this.pool.draw(a);
  }

  protected override closePressed(): void {
    this.stage = 0;
    this.stepCount = 0;
  }
}

class TutorialPanelB extends Panel {
  private nextButton: Button;
  private nextPanel = new TutorialPanelC();
  private grid: GridSpace[];
  private at = (y: number, x: number) => this.grid[y * 7 + x]!;
  private inner: GridSpace[];
  private outer: GridSpace[];
  private key: GridSpace;
  private stage = 0;
  private stepCount = 0;

  constructor() {
    super();
    this.nextButton = new Button(this.w - (19 + 21), 19 + 21, 'next');
    this.addButton(this.nextButton);
    this.addSubPanel(this.nextPanel);
    this.grid = makeDemoGrid(Math.trunc(this.h / 3) - 12, false);
    this.inner = [this.at(1, 2), this.at(1, 3), this.at(2, 3), this.at(2, 4)];
    this.outer = [this.at(0, 3), this.at(1, 4), this.at(2, 5), this.at(3, 4), this.at(3, 3), this.at(2, 2), this.at(1, 1)];
    this.key = this.at(0, 2);
    this.setStageZero();
  }

  private setStageZero() {
    for (const s of this.inner) s.setColor(DEMO[0]);
    for (const s of this.outer) s.setColor(DEMO[1]);
    this.key.setColor(-1);
  }

  override pointerUp(x: number, y: number): boolean {
    if (super.pointerUp(x, y)) return true;
    if (!this.isSubPanelVisible() && this.nextButton.isInside(x, y)) {
      this.nextPanel.setVisible(true);
      return true;
    }
    return false;
  }

  override step(): void {
    super.step();
    for (const s of this.grid) s.step();
    if (this.isVisible() && !this.isSubPanelVisible()) this.stepCount++;
    else {
      this.stage = 0;
      this.stepCount = 0;
    }
    if (
      this.stage === 0 &&
      (!this.key.isEmpty() || this.inner[0]!.isEmpty()) &&
      this.inner[0]!.isAnimationDone()
    ) {
      this.setStageZero();
    }
    if (this.stepCount >= 50) {
      this.stepCount = 0;
      this.stage++;
      if (this.stage > 5) this.stage = 0;
      if (this.stage === 0) this.setStageZero();
      else if (this.stage === 2) {
        this.key.setColor(DEMO[1]);
        placementSound(this.key, 2);
      } else if (this.stage === 3) clearDemo(this.inner, [2, 3, 3, 4], 20, 1);
      else if (this.stage === 5) {
        for (const s of this.grid) s.setColor(-1);
        this.stepCount += 25;
      }
    }
  }

  protected override drawBase(): void {
    super.drawBase();
    if (this.fadeProgress <= 0) return;
    const a = this.fadeProgress;
    gfx.blend = 'normal';
    const top = this.at(0, 0).y;
    const bottom = this.at(3, 0).y;
    drawString('clear a tile group of one color', 'left', 19, top - 20 - 60, tutorialTextColor, a);
    drawString('by surrounding it with another', 'left', 19, top - 20 - 40, tutorialTextColor, a);
    drawString('color and score points', 'left', 19, top - 20 - 20, tutorialTextColor, a);
    drawString('the surrounding tiles flip to', 'left', 19, bottom + 20 + 20, tutorialTextColor, a);
    drawString('the color that was cleared', 'left', 19, bottom + 20 + 40, tutorialTextColor, a);
    drawString('clear bigger groups for even', 'left', 19, bottom + 20 + 91, tutorialTextColor, a);
    drawString('more points', 'left', 19, bottom + 20 + 111, tutorialTextColor, a);
    drawDemoGrid(this.grid, a);
  }

  protected override closePressed(): void {
    this.stage = 0;
    this.stepCount = 0;
  }
}

class TutorialPanel extends Panel {
  private nextButton: Button;
  private nextPanel = new TutorialPanelB();
  private demo: NextPieceView;
  private grid: GridSpace[];
  private stage = 0;
  private stepCount = 0;

  constructor() {
    super();
    this.nextButton = new Button(this.w - (19 + 21), 19 + 21, 'next');
    this.addButton(this.nextButton);
    this.addSubPanel(this.nextPanel);
    this.demo = new NextPieceView(this.w / 2, Math.trunc(this.h / 3), [DEMO[0], DEMO[1]]);
    this.grid = makeDemoGrid(this.demo.y + 41 + 40, true);
  }

  private setStageZero() {
    for (const s of this.grid) {
      s.active = false;
      s.setColor(-1);
    }
  }

  override pointerUp(x: number, y: number): boolean {
    if (super.pointerUp(x, y)) return true;
    if (!this.isSubPanelVisible() && this.nextButton.isInside(x, y)) {
      this.nextPanel.setVisible(true);
      return true;
    }
    return false;
  }

  override step(): void {
    super.step();
    this.demo.step();
    for (const s of this.grid) s.step();
    if (this.isVisible() && !this.isSubPanelVisible()) this.stepCount++;
    else {
      this.stage = 0;
      this.stepCount = 0;
      this.setStageZero();
    }
    if (this.stepCount >= 50) {
      this.stepCount = 0;
      this.stage++;
      if (this.stage > 2) this.stage = 0;
      if (this.stage === 0) this.setStageZero();
      else if (this.stage === 1) {
        const s = this.grid[2 * 7 + 2]!;
        s.setColor(DEMO[0]);
        placementSound(s, 2);
        for (const o of this.grid) if (o !== s && (o.y === s.y || o.x === s.x)) o.active = true;
      } else if (this.stage === 2) {
        const s = this.grid[2]!;
        s.setColor(DEMO[1]);
        placementSound(s, 2);
        for (const o of this.grid) o.active = false;
      }
    }
  }

  protected override drawBase(): void {
    super.drawBase();
    if (this.fadeProgress <= 0) return;
    const a = this.fadeProgress;
    gfx.blend = 'normal';
    const bottom = this.grid[21]!.y;
    drawString('colored tiles come in pairs', 'left', 19, this.demo.y - 41 - 30, tutorialTextColor, a);
    drawString('press grid to place first tile', 'left', 19, this.demo.y + 41 + 20, tutorialTextColor, a);
    drawString('second tile of pair must go in', 'left', 19, bottom + 20 + 20, tutorialTextColor, a);
    drawString('the same row or column', 'left', 19, bottom + 20 + 40, tutorialTextColor, a);
    this.demo.draw(a);
    drawDemoGrid(this.grid, a);
  }

  protected override closePressed(): void {
    this.stage = 0;
    this.stepCount = 0;
    this.setStageZero();
  }
}

// ---------------------------------------------------------------------------

export type ScoreSource = {
  load(): Promise<LeaderboardResponse>;
  play(entry: ScoreEntry): void;
  /** header for the daily board: "today", or the date of an older daily post */
  dayLabel(): string;
};

const NAME_MAX = 10;

export class HighScorePanel extends Panel {
  private allTimeButtons: Button[] = [];
  private todayButtons: Button[] = [];
  private allTime: ScoreEntry[] = [];
  private today: ScoreEntry[] = [];
  private status: 'loading' | 'failed' | 'ready' = 'loading';
  private loadToken = 0;
  onPlay: (() => void) | null = null;
  private source: ScoreSource;

  constructor(source: ScoreSource) {
    super();
    this.source = source;
    const xStep = this.w / 2 - 10;
    const xStart = this.w / 2 - (21 + 9);
    let yStart = 19 + 21 + 40;
    const yStep = Math.trunc((this.h / 2 - yStart - 21) / 3);
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 4; y++) {
        const b = new Button(xStart + x * xStep, yStart + y * yStep, 'play');
        this.allTimeButtons.push(b);
        this.addButton(b);
      }
    }
    yStart += this.h / 2 - 18;
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 4; y++) {
        const b = new Button(xStart + x * xStep, yStart + y * yStep, 'play');
        this.todayButtons.push(b);
        this.addButton(b);
      }
    }
  }

  private hideEmptyButtons(): void {
    // no button for empty rows, or for daily replays the viewer may not see yet
    this.allTimeButtons.forEach((b, i) => {
      if (!this.allTime[i] || this.allTime[i].locked) b.forceInvisible();
    });
    this.todayButtons.forEach((b, i) => {
      if (!this.today[i] || this.today[i].locked) b.forceInvisible();
    });
  }

  /** shows a leaderboard already in hand (e.g. after submitting a score) */
  show(lb: LeaderboardResponse | null): void {
    if (lb) {
      this.allTime = lb.allTime;
      this.today = lb.today;
      this.status = 'ready';
      this.setVisible(true);
      return;
    }
    this.status = 'loading';
    this.allTime = [];
    this.today = [];
    this.setVisible(true);
    const token = ++this.loadToken;
    this.source.load().then(
      (r) => {
        if (token !== this.loadToken) return;
        this.allTime = r.allTime;
        this.today = r.today;
        this.status = 'ready';
        if (this.visible) this.setVisible(true);
      },
      () => {
        if (token === this.loadToken) this.status = 'failed';
      }
    );
  }

  override setVisible(v: boolean): void {
    super.setVisible(v);
    this.hideEmptyButtons();
  }

  override pointerUp(x: number, y: number): boolean {
    if (super.pointerUp(x, y)) return true;
    const pick = (buttons: Button[], entries: ScoreEntry[]) => {
      for (let i = 0; i < buttons.length; i++) {
        const b = buttons[i]!;
        const e = entries[i];
        if (e && !e.locked && b.isVisible() && b.isInside(x, y)) return e;
      }
      return null;
    };
    const e = pick(this.allTimeButtons, this.allTime) ?? pick(this.todayButtons, this.today);
    if (!e) return false;
    this.setVisible(false);
    this.onPlay?.();
    this.source.play(e);
    return true;
  }

  protected override drawBase(): void {
    super.drawBase();
    if (this.fadeProgress <= 0) return;
    const a = this.fadeProgress;
    const headerX = this.w / 2;
    gfx.blend = 'normal';

    if (this.status !== 'ready') {
      drawStringBig(this.status === 'loading' ? 'loading' : 'failed', 'center', headerX, this.h / 2, scoreHeaderColor, a);
      return;
    }

    const list = (title: string, buttons: Button[], entries: ScoreEntry[]) => {
      drawStringBig(title, 'center', headerX, buttons[0]!.y - 40, scoreHeaderColor, a);
      entries.slice(0, 8).forEach((e, i) => {
        const b = buttons[i]!;
        const textX = b.x - 21 - 10;
        drawScore(e.score, textX, b.y - 2, scoreNumberColor, a);
        drawString(e.name.slice(0, NAME_MAX).toLowerCase(), 'right', textX, b.y + 5 + 2, scoreHeaderColor, a);
      });
      if (entries.length === 0) drawStringBig('none', 'center', headerX, buttons[1]!.y, scoreHeaderColor, a);
    };
    list('all time', this.allTimeButtons, this.allTime);
    const ruleY = this.todayButtons[0]!.y - 40 + 21;
    gfx.drawSprite('gridLineTop', headerX - this.w / 4, ruleY, 32, 32, scoreRuleColor, a);
    gfx.drawSprite('gridLineTop', headerX + this.w / 4, ruleY, 32, 32, scoreRuleColor, a);
    list(this.source.dayLabel(), this.todayButtons, this.today);
  }
}

// ---------------------------------------------------------------------------

export type MenuActions = {
  startDaily(): void;
  startFree(): void;
  dailyDone(): boolean;
  freeLabel(): string;
  username(): string | null;
  onSettingsChanged(): void;
};

export class MenuPanel extends Panel {
  private dailyButton: Button;
  private freeButton: Button;
  private tutorialButton: Button;
  private highScoreButton: Button;
  private colorblindButton: Button;
  private soundButton: Button;
  private turboButton: Button;
  private tutorial = new TutorialPanel();
  readonly highScores: HighScorePanel;
  private actions: MenuActions;

  constructor(actions: MenuActions, scores: ScoreSource) {
    super();
    this.actions = actions;
    const x = this.w - 21 - 19;
    // seven rows (the original had six, 65 apart from y=100)
    const row = (i: number) => 95 + 56 * i;
    this.dailyButton = new Button(x, row(0), '+');
    this.freeButton = new Button(x, row(1), '+');
    this.tutorialButton = new Button(x, row(2), '+');
    this.highScoreButton = new Button(x, row(3), '+');
    this.colorblindButton = new Button(x, row(4), 'off');
    this.soundButton = new Button(x, row(5), ' on ');
    this.turboButton = new Button(x, row(6), prefs.turbo ? ' on ' : 'off');
    if (prefs.colorblind) this.colorblindButton.forceString(' on ');
    if (!prefs.sound) this.soundButton.forceString('off');
    for (const b of [this.dailyButton, this.freeButton, this.tutorialButton, this.highScoreButton, this.colorblindButton, this.soundButton, this.turboButton]) {
      b.setVisible(false);
      this.addButton(b);
    }
    this.highScores = new HighScorePanel(scores);
    this.highScores.onPlay = () => this.forceInvisible();
    this.addSubPanel(this.tutorial);
    this.addSubPanel(this.highScores);
  }

  /** shown after a game ends: scores over the menu, like the original */
  showScores(lb: LeaderboardResponse | null): void {
    this.forceVisible();
    this.highScores.show(lb);
  }

  override pointerUp(x: number, y: number): boolean {
    if (super.pointerUp(x, y)) return true;
    if (this.isSubPanelVisible()) return false;
    if (this.dailyButton.isInside(x, y)) {
      if (this.actions.dailyDone()) {
        this.highScores.show(null);
      } else {
        this.actions.startDaily();
        this.setVisible(false);
      }
      return true;
    }
    if (this.freeButton.isInside(x, y)) {
      this.actions.startFree();
      this.setVisible(false);
      return true;
    }
    if (this.tutorialButton.isInside(x, y)) {
      this.tutorial.setVisible(true);
      return true;
    }
    if (this.highScoreButton.isInside(x, y)) {
      this.highScores.show(null);
      return true;
    }
    if (this.colorblindButton.isInside(x, y)) {
      this.colorblindButton.setString(prefs.colorblind ? 'off' : ' on ');
      prefs.colorblind = !prefs.colorblind;
      this.actions.onSettingsChanged();
      return true;
    }
    if (this.turboButton.isInside(x, y)) {
      this.turboButton.setString(prefs.turbo ? 'off' : ' on ');
      prefs.turbo = !prefs.turbo;
      this.actions.onSettingsChanged();
      return true;
    }
    if (this.soundButton.isInside(x, y)) {
      this.soundButton.setString(prefs.sound ? 'off' : ' on ');
      prefs.sound = !prefs.sound;
      this.actions.onSettingsChanged();
      return true;
    }
    return false;
  }

  override step(): void {
    super.step();
    // keep the menu behind a sub-panel that was opened directly
    if (!this.visible && this.highScores.isFullyVisible()) this.forceVisible();
  }

  protected override drawBase(): void {
    super.drawBase();
    if (this.fadeProgress <= 0) return;
    const a = this.fadeProgress;
    gfx.blend = 'normal';
    const label = (s: string, b: Button) => drawStringBig(s, 'right', b.x - 21 - 19, b.y, menuItemColor, a);
    label(this.actions.dailyDone() ? 'daily done' : 'daily game', this.dailyButton);
    label(this.actions.freeLabel(), this.freeButton);
    label('instructions', this.tutorialButton);
    label('high scores', this.highScoreButton);
    label('colorblind', this.colorblindButton);
    label('sound', this.soundButton);
    label('turbo', this.turboButton);
    const name = this.actions.username();
    drawString(name ? name.slice(0, 16).toLowerCase() : 'not logged in', 'right', this.w - 19, 40, tutorialTextColor, a * 0.7);
  }
}
