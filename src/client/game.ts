// Port of game.cpp's frame loop and input handling. The shared engine owns
// the rules. This controller plays the engine's results back with the
// original animations, buttons, and playback controls.

import type { GameMode, InitResponse, LeaderboardResponse, SavedGame, ScoreEntry, SubmitResponse } from '../shared/api.ts';
import { SyncQueue, addBackup, afterRefusal, shouldResumeBackup, type Backup, type SyncJob } from '../shared/sync.ts';
import type { ClearRound } from '../shared/engine.ts';
import { GRID_W, NUM_SPACES, PrimroseEngine, computeEarLoudness } from '../shared/engine.ts';
import { base49Decode } from '../shared/base49.ts';
import { shortDailyLabel } from '../shared/rules.ts';
import { ApiError, api, isRetryable, retryAfterMs, withRetry } from './api.ts';
import { notify } from './notify.ts';
import { Button } from './button.ts';
import { ColorPoolView } from './colorPoolView.ts';
import { gfx, rgb255, SCREEN_H } from './gfx.ts';
import { GridSpace, linkGrid, scoreSink } from './gridSpace.ts';
import { MenuPanel } from './panels.ts';
import { NextPieceView } from './nextPieceView.ts';
import { prefs, updatePrefs } from './prefs.ts';
import { sound } from './sound.ts';
import { drawScoreBig, drawStringBig } from './text.ts';

type Mode = GameMode | 'replay';
type QueueItem = ClearRound | 'settle';

const scoreColor = rgb255(255, 255, 160);
const STEPS_BETWEEN_AUTO_MOVES = 25;
const LOCAL_KEY = 'primrose.local';

/** logged-out progress: one move history per daily post, plus free play */
type LocalGames = { dailies: Record<string, string>; free: { seed: number; moves: string } | null };
const LOCAL_DAILIES_KEPT = 14;
/** logged-in games with progress not yet on the server, kept in localStorage */
const UNSENT_KEPT = 20;

const randomSeed = () => (Math.floor(Math.random() * 2 ** 32) >>> 0);

export class Game {
  // --- session / persistence ---
  private loggedIn: boolean;
  private username: string | null;
  private dateKey: string;
  private todayKey: string;
  private daily: SavedGame;
  private free: SavedGame | null;
  private lastLeaderboard: LeaderboardResponse | null = null;
  /** the history the server is known to have, per game seed */
  private serverMoves = new Map<number, string>();
  /** sends progress and scores, retrying until they get through */
  private sync = new SyncQueue({
    send: (j) => (j.submit ? api.submit(j.mode, j.seed, j.moves) : api.save(j.mode, j.seed, j.moves)),
    isRetryable,
    onSent: (j, result, recovered) => this.onSynced(j, result, recovered),
    onDropped: (j, e, newer) => this.onSyncRefused(j, e, newer),
    onRetrying: (j, e, failures) => this.onSyncRetrying(j, e, failures),
    retryAfterMs,
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  });
  private offlineNotified = false;
  /** a game replaced by the server's newer copy, to reload once idle */
  private pendingReload: GameMode | null = null;

  // --- current game ---
  private mode: Mode = 'daily';
  private engine!: PrimroseEngine;
  private replayEntry: ScoreEntry | null = null;

  // --- visuals (rebuilt per game, as newGame() did) ---
  private spaces: GridSpace[] = [];
  private pool!: ColorPoolView;
  private next!: NextPieceView;
  private undoButton!: Button;
  private menuButton!: Button;
  private doneButton!: Button;
  private playStopButton!: Button;
  private stepButton!: Button;
  private fastSlowButton!: Button;
  private buttons: Button[] = [];
  private menu: MenuPanel;

  private queue: QueueItem[] = [];
  private piecePlaced = false;
  private score = 0;
  private lastScore = 0;
  private scoreTransitionProgress = 1;
  private titleFade = 1;
  private titleBlocked = false;

  // playback of a leaderboard game
  private playbackStep = 0;
  private playbackDone = false;
  private autoPlay = false;
  private stepsSinceLastAutoMove = 0;
  private manualStep = false;
  private playbackFast = false;

  constructor(init: InitResponse) {
    this.loggedIn = init.username !== null;
    this.username = init.username;
    this.dateKey = init.dateKey;
    this.todayKey = init.todayKey;
    if (init.username) {
      updatePrefs(init.settings, false);
      this.daily = init.daily ?? { seed: init.dailySeed, moves: '', done: false, score: 0 };
      this.free = init.free;
      for (const g of [this.daily, this.free]) if (g) this.serverMoves.set(g.seed, g.moves);
      this.resumeUnsent();
      window.addEventListener('online', () => this.sync.wake());
    } else {
      const local = this.loadLocal();
      const dailyMoves = local?.dailies[init.dateKey] ?? '';
      this.daily = { seed: init.dailySeed, moves: dailyMoves, done: false, score: 0 };
      this.free = local?.free ? { seed: local.free.seed, moves: local.free.moves, done: false, score: 0 } : null;
    }

    scoreSink.add = (n) => this.addToScore(n);

    this.menu = new MenuPanel(
      {
        startDaily: () => this.startDaily(),
        startFree: () => this.startFree(),
        dailyDone: () => this.daily.done,
        freeLabel: () => (this.mode === 'free' ? 'new game' : 'free play'),
        username: () => this.username,
        onSettingsChanged: () => {
          updatePrefs({});
          if (this.loggedIn) void api.settings({ ...prefs }).catch(() => {});
        },
      },
      {
        load: async () => {
          this.lastLeaderboard = await api.leaderboard();
          return this.lastLeaderboard;
        },
        play: (e) => this.playReplay(e),
        dayLabel: () => (this.dateKey === this.todayKey ? 'today' : shortDailyLabel(this.dateKey)),
      }
    );

    // A finished game may not be marked done: logged-out saves don't keep the
    // flag, and a reload can beat the score submission. Replaying tells.
    this.recordIfFinished('daily', this.daily);
    if (this.free) this.recordIfFinished('free', this.free);

    // a post always opens on its daily (finished or not); an unfinished
    // free-play game is resumed from the menu
    this.loadGame('daily', this.replaySaved(this.daily));

    if (prefs.colorblind) {
      for (let i = 0; i < 4; i++) if (!this.spaces[5 * GRID_W + 2 + i]!.isEmpty()) this.titleBlocked = true;
    }
  }

  // ---------------------------------------------------------------------------
  // persistence

  private loadLocal(): LocalGames | null {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw) as Partial<LocalGames> & { dateKey?: string; daily?: string };
      // older format kept a single daily
      const dailies = o.dailies ?? (o.dateKey && o.daily ? { [o.dateKey]: o.daily } : {});
      return { dailies, free: o.free ?? null };
    } catch {
      return null;
    }
  }

  private replaySaved(g: SavedGame): PrimroseEngine {
    try {
      return PrimroseEngine.replay(g.seed, g.moves);
    } catch {
      // corrupt local data: start over rather than fail
      g.moves = '';
      return new PrimroseEngine(g.seed);
    }
  }

  private persist(): void {
    if (this.mode === 'replay') return;
    const mode = this.mode;
    const moves = this.engine.moves;
    const game = mode === 'daily' ? this.daily : this.free;
    if (!game || game.done) return;
    // the shown game is about to be replaced by the server's: don't let the
    // old board's moves overwrite it
    if (this.pendingReload === mode) return;
    game.moves = moves;
    if (!this.loggedIn) {
      this.writeLocal();
      return;
    }
    // The server is only sent completed pairs: the first tile of a pair can
    // be undone, so it is not worth a request (at worst, closing the post
    // mid-pair loses that one tile). Placing a first tile and undoing it
    // leaves the history already on its way, so nothing is sent then.
    const seed = game.seed;
    if (moves.length % 2 === 1) return;
    if ((this.sync.pendingFor(seed)?.moves ?? this.serverMoves.get(seed)) === moves) return;
    this.queueSync({ mode, seed, moves, submit: false });
  }

  // ---------------------------------------------------------------------------
  // getting progress to the server (logged in)
  //
  // Every queued history is also kept in localStorage until the server has
  // it, so progress made offline survives closing the post.

  private queueSync(job: SyncJob): void {
    this.writeUnsent(job);
    this.sync.put(job);
  }

  private onSynced(job: SyncJob, result: unknown, recovered: boolean): void {
    this.serverMoves.set(job.seed, job.moves);
    this.removeUnsent(job.seed, job.moves);
    if (job.submit) this.lastLeaderboard = (result as SubmitResponse).leaderboard;
    const earlier = job.submit && job.seed !== this.daily.seed && job.seed !== this.free?.seed;
    if (earlier) {
      this.offlineNotified = false;
      notify(`Your earlier game's score of ${(result as SubmitResponse).score} was posted.`);
      return;
    }
    if (recovered && this.offlineNotified) {
      this.offlineNotified = false;
      notify(job.submit ? 'Back online. Your score was posted.' : 'Back online. Your game is saved.');
    }
  }

  private onSyncRefused(job: SyncJob, e: unknown, newer: SyncJob | undefined): void {
    console.warn('server refused', job, e);
    const current = e instanceof ApiError && e.status === 409 ? e.body?.game : undefined;
    const action = afterRefusal(newer, current);
    // the game's score is still queued (and backed up); it gets its own answer
    if (action === 'keep') return;
    // out of date: another window played on, finished the game, or started
    // a new free game. The server's copy wins; this window switches to it.
    if (action === 'adopt' && current) {
      this.adoptServerGame(job, current);
      return;
    }
    this.removeUnsent(job.seed, job.moves);
    const reason = (e as Error).message;
    notify(
      job.submit
        ? `Your score couldn't be posted (${reason}).`
        : `Your progress couldn't be saved (${reason}).`,
      60_000
    );
  }

  /** Replaces this window's copy of a game with the server's newer one. */
  private adoptServerGame(job: SyncJob, current: SavedGame): void {
    this.sync.drop(job.seed);
    this.removeUnsent(job.seed);
    this.serverMoves.set(current.seed, current.moves);
    const mine = job.mode === 'daily' ? this.daily : this.free;
    // only if this window still holds the game the request was about
    if (mine?.seed !== job.seed) return;
    if (job.mode === 'daily') this.daily = current;
    else this.free = current;
    // shown now: reload the board once the current placement has settled
    if (this.mode === job.mode) this.pendingReload = job.mode;
  }

  private onSyncRetrying(job: SyncJob, e: unknown, failures: number): void {
    console.warn('sync failed, will retry', e);
    // one failure is often a blip: speak up when the first retry fails too
    if (failures === 2) {
      this.offlineNotified = true;
      notify(
        job.submit
          ? "You're offline. Your score will be posted when you reconnect."
          : "You're offline. Your game will be saved when you reconnect."
      );
    }
  }

  private unsentKey(): string {
    return `primrose.unsent.${this.username}`;
  }

  private readUnsent(): Record<string, Backup> {
    try {
      return JSON.parse(localStorage.getItem(this.unsentKey()) ?? '{}') as Record<string, Backup>;
    } catch {
      return {};
    }
  }

  private writeUnsentAll(all: Record<string, Backup>): void {
    try {
      localStorage.setItem(this.unsentKey(), JSON.stringify(all));
    } catch {
      // ignore
    }
  }

  private writeUnsent(job: SyncJob): void {
    // games from other posts wait here until that post is opened again
    this.writeUnsentAll(addBackup(this.readUnsent(), job, Date.now(), UNSENT_KEPT));
  }

  /** forgets the backup of `seed`, unless a newer history replaced it */
  private removeUnsent(seed: number, moves?: string): void {
    const all = this.readUnsent();
    const b = all[seed];
    if (!b || (moves !== undefined && b.moves !== moves)) return;
    delete all[seed];
    this.writeUnsentAll(all);
  }

  /** At startup: continues games that got further here than on the server. */
  private resumeUnsent(): void {
    const all = this.readUnsent();
    for (const g of [this.daily, this.free]) {
      if (!g) continue;
      const b = all[g.seed];
      if (!b) continue;
      if (!shouldResumeBackup(g, b)) {
        this.removeUnsent(g.seed);
        continue;
      }
      g.moves = b.moves;
      // a finished one is submitted by recordIfFinished
      if (!b.submit) this.queueSync({ ...b, submit: false });
    }
    // a free game finished here while offline, since replaced by a new game
    // from another device: the server keeps the old game, so post its score
    const current = new Set([this.daily.seed, this.free?.seed]);
    for (const b of Object.values(all)) {
      if (b.mode === 'free' && b.submit && !current.has(b.seed)) this.sync.put(b);
    }
  }

  private writeLocal(): void {
    try {
      const dailies = { ...(this.loadLocal()?.dailies ?? {}), [this.dateKey]: this.daily.moves };
      // keep only the most recent dailies
      const keep = Object.keys(dailies).sort().slice(-LOCAL_DAILIES_KEPT);
      const local: LocalGames = {
        dailies: Object.fromEntries(keep.map((k) => [k, dailies[k]!])),
        free: this.free ? { seed: this.free.seed, moves: this.free.moves } : null,
      };
      localStorage.setItem(LOCAL_KEY, JSON.stringify(local));
    } catch {
      // ignore
    }
  }

  /** At the final placement: records the finished game (the shown one). */
  private recordGameOver(): void {
    const mode = this.mode;
    if (mode === 'replay') return;
    const game = mode === 'daily' ? this.daily : this.free;
    const e = this.engine;
    // only the game this board belongs to (it always is: taps are ignored
    // while a switch to another game is waiting)
    if (!game || game.seed !== e.seed || game.done) return;
    game.moves = e.moves;
    game.score = e.score;
    this.recordFinished(mode, game, true);
  }

  /** Once the final placement has played out. */
  private onGameOver(): void {
    if (this.mode === 'replay') return;
    this.doneButton.setVisible(true);
  }

  /** At startup: marks a saved game done (and records it) if its moves end the game. */
  private recordIfFinished(mode: GameMode, game: SavedGame): void {
    if (game.done || game.moves === '') return;
    let engine: PrimroseEngine;
    try {
      engine = PrimroseEngine.replay(game.seed, game.moves);
    } catch {
      return; // corrupt data is handled when the game loads
    }
    if (!engine.gameOver) return;
    game.score = engine.score;
    this.recordFinished(mode, game, false);
  }

  /** Marks a finished game done and posts its score (logged in) or saves it locally. */
  private recordFinished(mode: GameMode, game: SavedGame, justEnded: boolean): void {
    game.done = true;
    if (!this.loggedIn) {
      this.writeLocal();
      if (justEnded) notify('Log in to Reddit to post your scores.');
      return;
    }
    this.queueSync({ mode, seed: game.seed, moves: game.moves, submit: true });
  }

  // ---------------------------------------------------------------------------
  // starting games

  private startDaily(): void {
    if (this.mode === 'daily') return;
    // each daily has its own post, so this post's daily never changes
    this.loadGame('daily', this.replaySaved(this.daily));
  }

  private startFree(): void {
    const resume = this.mode !== 'free' && this.free && !this.free.done;
    if (resume) {
      this.loadGame('free', this.replaySaved(this.free!));
      return;
    }
    if (!this.loggedIn) {
      this.free = { seed: randomSeed(), moves: '', done: false, score: 0 };
      this.loadGame('free', new PrimroseEngine(this.free.seed));
      this.persist();
      return;
    }
    const old = this.free;
    // a finished game's score must reach the server before the game is
    // replaced there, or the server refuses it as belonging to an old game
    if (old && this.sync.pendingFor(old.seed)?.submit) {
      this.sync.wake();
      notify('Posting your last score first. Try again in a moment.');
      return;
    }
    // after the old game's requests: a late one must not reach the server
    // after the new game exists. The old game's progress and backup stay
    // until the server has the new game: if starting it fails, the old game
    // is still being played.
    this.sync.exclusive(() => withRetry(() => api.newFree())).then(
      (r) => {
        if (old && !old.done) {
          this.sync.drop(old.seed);
          this.removeUnsent(old.seed);
        }
        this.free = r.game;
        this.serverMoves.set(r.game.seed, r.game.moves);
        this.loadGame('free', new PrimroseEngine(r.game.seed));
      },
      (e) => {
        console.warn('new game failed', e);
        notify("Couldn't start a new game. Check your connection.");
      }
    );
  }

  private playReplay(entry: ScoreEntry): void {
    this.replayEntry = entry;
    this.playbackStep = 0;
    this.playbackDone = false;
    this.autoPlay = false;
    this.stepsSinceLastAutoMove = 0;
    this.manualStep = false;
    this.loadGame('replay', new PrimroseEngine(entry.seed));
  }

  /** newGame() + restore: builds fresh visuals showing the engine's state */
  private loadGame(mode: Mode, engine: PrimroseEngine): void {
    this.mode = mode;
    this.engine = engine;
    this.queue = [];
    this.piecePlaced = false;
    this.playbackFast = false;

    this.spaces = [];
    for (let i = 0; i < NUM_SPACES; i++) {
      this.spaces.push(new GridSpace((i % GRID_W) * 40 + 19 + 21, Math.floor(i / GRID_W) * 40 + 19 + 21));
    }
    linkGrid(this.spaces, GRID_W, GRID_W);
    const showActive = engine.isSecondPiece();
    this.spaces.forEach((s, i) => {
      const c = engine.board[i]!;
      if (c >= 0) s.setColor(c);
      s.active = showActive && engine.active[i] === 1;
    });

    const bottomCenter = this.spaces[6 * GRID_W + 3]!;
    this.pool = new ColorPoolView(bottomCenter.x, SCREEN_H - 20 - 19 - 1);
    if (engine.moves.length > 0) this.pool.restore(engine.pool, true);
    this.next = new NextPieceView(bottomCenter.x, bottomCenter.y + 40 + 20 + 19 + 1, engine.next);

    this.undoButton = new Button(this.next.x - 60, this.next.y - 20, 'undo');
    this.menuButton = new Button(this.spaces[0]!.x, this.pool.y - 41 - 19, 'p');
    this.doneButton = new Button(this.undoButton.x, this.menuButton.y, 'rank');
    this.stepButton = new Button(this.undoButton.x, this.undoButton.y - 10, 'step');
    this.fastSlowButton = new Button(this.menuButton.x, this.stepButton.y, 'fast');
    this.playStopButton = new Button(this.doneButton.x, this.doneButton.y, 'run');
    this.buttons = [this.undoButton, this.menuButton, this.doneButton, this.playStopButton, this.stepButton, this.fastSlowButton];
    this.menuButton.forceVisible();

    if (mode === 'replay') {
      this.playStopButton.setVisible(true);
      this.stepButton.setVisible(true);
    } else if (engine.gameOver) {
      this.doneButton.setVisible(true);
    } else if (engine.canUndo) {
      this.undoButton.setVisible(true);
    }

    this.score = engine.score;
    this.lastScore = engine.score;
    this.scoreTransitionProgress = 1;
    if (mode !== 'replay') {
      const g = mode === 'daily' ? this.daily : this.free;
      // a finished game that was never recorded (offline, failed submit)
      if (engine.gameOver && g && !g.done) this.recordGameOver();
      else this.persist();
    }
  }

  // ---------------------------------------------------------------------------
  // play

  private addToScore(n: number): void {
    this.score += n;
    this.scoreTransitionProgress = 0;
  }

  private placeAt(i: number): void {
    this.undoButton.setVisible(false);
    const res = this.engine.place(i);

    const [l, r] = computeEarLoudness(i % GRID_W);
    sound.playPlacement(res.color, l, r);

    this.next.takeNext();
    this.spaces[i]!.setColor(res.color);
    this.pool.registerMove(this.engine.pool);
    if (res.wasSecondPiece) for (const s of this.spaces) s.active = false;

    this.queue = [...res.rounds, 'settle'];
    this.piecePlaced = true;
    // the result is recorded now, from the engine, not after the clearing
    // animation: by then this window may have switched to another game
    if (this.engine.gameOver) this.recordGameOver();
  }

  private applyRound(round: ClearRound): void {
    this.lastScore = this.score;
    round.groups.forEach((g, k) => {
      for (const i of g.indices) this.spaces[i]!.startClear(g.spaceScore);
      // at most one clearing sound per round
      if (k === 0) {
        let lw = 0;
        let rw = 0;
        for (const i of g.indices) {
          const [l, r] = computeEarLoudness(i % GRID_W);
          lw += l;
          rw += r;
        }
        sound.playClearing(g.color, g.indices.length, round.chainLength, lw / g.indices.length, rw / g.indices.length);
      }
    });
    for (const f of round.flips) this.spaces[f.index]!.setColor(f.color);
  }

  private settle(): void {
    const e = this.engine;
    if (e.gameOver) {
      if (this.mode === 'replay') {
        this.playStopButton.setVisible(false);
        this.stepButton.setVisible(false);
        this.fastSlowButton.setVisible(false);
        this.playbackFast = false;
        this.playbackDone = true;
      } else {
        this.onGameOver();
      }
    }
    this.next.update(e.next);
    this.piecePlaced = false;

    if (e.isSecondPiece()) {
      if (e.canUndo && this.mode !== 'replay') this.undoButton.setVisible(true);
      this.spaces.forEach((s, i) => {
        s.active = e.active[i] === 1;
      });
    } else {
      this.undoButton.setVisible(false);
    }

    // the animated tally should already equal the engine's score
    if (this.score !== e.score) {
      this.lastScore = this.score;
      this.score = e.score;
      this.scoreTransitionProgress = 0;
    }
    if (!e.gameOver) this.persist();
  }

  private undoMove(): void {
    this.engine.undoMove();
    const e = this.engine;
    this.spaces.forEach((s, i) => {
      s.active = e.active[i] === 1;
      if (s.pieceColor !== e.board[i]) s.setColor(e.board[i]!);
    });
    this.next.set(e.next);
    this.pool.deRegisterMove(e.pool);
    this.lastScore = this.score;
    this.score = e.score;
    this.scoreTransitionProgress = 0;
    this.undoButton.setVisible(false);
    this.persist();
  }

  // ---------------------------------------------------------------------------
  // frame (drawFrame in game.cpp), run at the original 25 steps per second

  tick(): void {
    if (this.titleFade > 0) this.titleFade = Math.max(0, this.titleFade - 0.02);

    let animDone = true;
    for (const s of this.spaces) {
      s.step();
      if (this.playbackFast) s.step();
      animDone = s.isAnimationDone() && animDone;
    }
    for (const b of this.buttons) b.step();
    this.menu.step();
    this.next.step();
    this.pool.step();
    if (this.playbackFast) {
      this.next.step();
      this.pool.step();
    }

    if (this.piecePlaced && animDone) {
      const item = this.queue.shift();
      if (item === 'settle' || item === undefined) this.settle();
      else this.applyRound(item);
    }

    if (this.pendingReload && !this.piecePlaced) {
      const mode = this.pendingReload;
      this.pendingReload = null;
      const g = mode === 'daily' ? this.daily : this.free;
      if (this.mode === mode && g) {
        this.loadGame(mode, this.replaySaved(g));
        notify("This game was continued in another window, so it's been updated.");
      }
    }

    if (animDone) {
      animDone = true;
      for (const s of this.spaces) {
        s.step();
        animDone = s.isAnimationDone() && animDone;
      }
    }

    const somePanelVisible = this.menu.isVisible();
    const somePanelFullyVisible = this.menu.isFullyVisible();

    if (animDone && !somePanelVisible && this.mode === 'replay' && !this.playbackDone && !this.piecePlaced) {
      const moves = this.replayEntry?.moves ?? '';
      if ((this.autoPlay && (this.playbackFast || this.stepsSinceLastAutoMove > STEPS_BETWEEN_AUTO_MOVES)) || this.manualStep) {
        if (this.playbackStep < moves.length) {
          const i = base49Decode(moves[this.playbackStep]!);
          if (this.engine.isLegal(i)) this.placeAt(i);
          else this.playbackDone = true;
          this.playbackStep++;
        }
        this.stepsSinceLastAutoMove = 0;
        this.manualStep = false;
      } else if (this.autoPlay) {
        this.stepsSinceLastAutoMove++;
      } else {
        this.stepButton.setVisible(true);
      }
    }

    this.draw(somePanelFullyVisible);
  }

  private draw(skipBoard: boolean): void {
    gfx.beginFrame();
    if (!skipBoard) {
      for (const s of this.spaces) s.drawGrid();
      for (const b of this.buttons) b.draw();
      for (const s of this.spaces) s.drawPieceCenter();
      for (const s of this.spaces) s.drawPieceHalo();
      this.next.draw();
      this.pool.draw();

      gfx.blend = 'add';
      const sx = 320 - 19;
      const sy = this.next.y + 41;
      if (this.scoreTransitionProgress < 1) {
        drawScoreBig(this.lastScore, sx, sy, scoreColor, 1 - this.scoreTransitionProgress);
      }
      if (this.scoreTransitionProgress > 0) {
        drawScoreBig(this.score, sx, sy, scoreColor, this.scoreTransitionProgress);
      }
      if (this.titleFade > 0 && !this.titleBlocked) {
        const t = this.spaces[5 * GRID_W + 2]!;
        drawStringBig('primrose', 'left', t.x, t.y, scoreColor, this.titleFade);
      }
      gfx.blend = 'normal';
      if (this.scoreTransitionProgress < 1) {
        this.scoreTransitionProgress = Math.min(1, this.scoreTransitionProgress + 0.075);
      }
    }
    this.menu.draw();
  }

  // ---------------------------------------------------------------------------
  // input (pointerUp in game.cpp)

  pointerUp(x: number, y: number): void {
    if (this.menu.isVisible() || this.menu.isSubPanelVisible()) {
      this.menu.pointerUp(x, y);
      return;
    }

    for (const b of this.buttons) {
      if (!b.isVisible() || !b.isInside(x, y)) continue;
      if (b === this.undoButton) this.undoMove();
      else if (b === this.menuButton) this.menu.setVisible(true);
      else if (b === this.doneButton) this.menu.showScores(this.lastLeaderboard);
      else if (b === this.playStopButton) {
        if (this.autoPlay) {
          this.playStopButton.setString('run');
          this.playbackFast = false;
        } else {
          this.playStopButton.setString('stop');
          this.playbackFast = false;
          this.fastSlowButton.setString('fast');
        }
        this.autoPlay = !this.autoPlay;
        this.stepButton.setVisible(!this.autoPlay);
        this.fastSlowButton.setVisible(this.autoPlay);
        for (const s of this.spaces) s.activeMarkerVisible = !this.playbackFast;
      } else if (b === this.stepButton) {
        this.manualStep = true;
        this.stepButton.setVisible(false);
      } else if (b === this.fastSlowButton) {
        this.fastSlowButton.setString(this.playbackFast ? 'fast' : 'slow');
        this.playbackFast = !this.playbackFast;
        // active markers flicker annoyingly in fast mode
        for (const s of this.spaces) s.activeMarkerVisible = !this.playbackFast;
      }
      return;
    }

    // no placing on a copy that is about to be replaced by the server's
    if (this.mode === 'replay' || this.piecePlaced || this.engine.gameOver || this.pendingReload) return;

    // no grid clicks below the grid, to avoid placing a piece by accident
    if (y > this.spaces[6 * GRID_W]!.y + 29) return;

    // sloppy pointing: if no space is hit, use the closest allowed one
    const considerNonActive = !this.engine.isSecondPiece();
    let closestIndex = -1;
    let hit = false;
    let closestD = Infinity;
    let closestDX = Infinity;
    let closestDY = Infinity;
    for (let i = 0; i < NUM_SPACES && !hit; i++) {
      const s = this.spaces[i]!;
      if (this.engine.board[i]! >= 0) continue;
      if (!considerNonActive && this.engine.active[i] !== 1) continue;
      if (s.isInside(x, y)) {
        closestIndex = i;
        hit = true;
      } else {
        const dx = (s.x - x) ** 2;
        const dy = (s.y - y) ** 2;
        if (dx + dy < closestD) {
          closestD = dx + dy;
          closestIndex = i;
          closestDX = dx;
          closestDY = dy;
        }
      }
    }
    const limit = 30 * 30;
    if (hit || (closestIndex >= 0 && closestDX < limit && closestDY < limit)) {
      this.placeAt(closestIndex);
    }
  }
}
