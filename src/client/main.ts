import type { InitResponse } from '../shared/api.ts';
import { DEFAULT_SETTINGS, fnv1a32, dailyKey } from '../shared/rules.ts';
import { api, withRetry } from './api.ts';
import { Game } from './game.ts';
import { gfx, rgb255 } from './gfx.ts';
import { drawStringBig } from './text.ts';
import { RETRY_MAX_MS, RETRY_MIN_MS } from '../shared/sync.ts';
import { prefs } from './prefs.ts';
import { sound } from './sound.ts';

const FRAME_MS = 40; // the original ran at 25 frames per second
const TURBO_FRAME_MS = 1000 / 60; // turbo: 60 steps per second

const offlineInit = (): InitResponse => {
  const dateKey = dailyKey(new Date());
  return {
    type: 'init',
    username: null,
    dateKey,
    todayKey: dateKey,
    dailySeed: fnv1a32(`local:${dateKey}`),
    daily: null,
    free: null,
    settings: DEFAULT_SETTINGS,
  };
};

/** served from a plain local web server, with no Devvit backend (testing) */
const isLocalTest = ['localhost', '127.0.0.1'].includes(location.hostname);

const messageColor = rgb255(255, 255, 160);

let showingNoConnection = false;

/** shown while the server can't be reached; there is no game to show without it */
const drawNoConnection = () => {
  showingNoConnection = true;
  gfx.beginFrame();
  gfx.blend = 'add';
  drawStringBig('cannot connect', 'center', 160, 220, messageColor, 1);
  drawStringBig('retrying', 'center', 160, 260, messageColor, 0.6);
  gfx.blend = 'normal';
};

// gfx.init sizes the canvas; this keeps the message through resizes
window.addEventListener('resize', () => {
  if (!showingNoConnection) return;
  gfx.resize();
  drawNoConnection();
});

/** waits `ms`, or less if the browser reports it is back online */
const waitToRetry = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      window.removeEventListener('online', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    window.addEventListener('online', done);
  });

/** On Reddit, keeps trying until the server answers. */
const loadInit = async (gfxReady: Promise<void>): Promise<InitResponse> => {
  for (let failures = 0; ; failures++) {
    try {
      return await withRetry(() => api.init());
    } catch (e) {
      if (isLocalTest) {
        console.warn('offline mode', e);
        return offlineInit();
      }
      console.warn('cannot reach the server', e);
      await gfxReady;
      drawNoConnection();
      await waitToRetry(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures));
    }
  }
};

const start = async () => {
  const canvas = document.getElementById('screen') as HTMLCanvasElement;
  // sprites and the server's answer load in parallel
  const gfxReady = gfx.init(canvas);
  const [init] = await Promise.all([loadInit(gfxReady), gfxReady]);
  showingNoConnection = false;
  window.addEventListener('resize', () => gfx.resize());

  const game = new Game(init);

  canvas.addEventListener('pointerdown', () => sound.unlock());
  canvas.addEventListener('pointerup', (ev) => {
    const p = gfx.toScreen(ev.clientX, ev.clientY);
    game.pointerUp(p.x, p.y);
  });

  let last = performance.now();
  let acc = 0;
  // Paused while nobody can see the game: the tab is hidden, or the post is
  // scrolled out of view in the feed. Game time stops too (nothing happens
  // without the player), and the game carries on where it was.
  let tabVisible = document.visibilityState !== 'hidden';
  let onScreen = true;
  let running = true;
  let frame = 0;
  const updateRunning = () => {
    const shouldRun = tabVisible && onScreen;
    if (shouldRun === running) return;
    running = shouldRun;
    if (running) {
      last = performance.now();
      acc = 0;
      frame = requestAnimationFrame(loop);
    } else {
      cancelAnimationFrame(frame);
    }
  };
  document.addEventListener('visibilitychange', () => {
    tabVisible = document.visibilityState !== 'hidden';
    updateRunning();
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      updateRunning();
    }).observe(canvas);
  }

  const loop = (now: number) => {
    // turbo runs the original frame loop at 60 steps per second, a
    // fixed rate so game speed doesn't depend on the display refresh rate
    const frameMs = prefs.turbo ? TURBO_FRAME_MS : FRAME_MS;
    acc += now - last;
    last = now;
    // never run more than a few catch-up frames after the tab was hidden
    if (acc > frameMs * 4) acc = frameMs;
    while (acc >= frameMs) {
      acc -= frameMs;
      // logic and drawing are interleaved (drawing has side effects, as in
      // the original), but only the last tick of this frame reaches the canvas
      gfx.skipDraw = acc >= frameMs;
      game.tick();
    }
    gfx.skipDraw = false;
    frame = requestAnimationFrame(loop);
  };
  frame = requestAnimationFrame(loop);
};

void start();
