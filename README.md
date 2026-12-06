# Primrose for Reddit

Primrose is a color puzzle game you play right inside a Reddit post. It is a
port of Jason Rohrer's [Primrose](https://primrose.sourceforge.net/) (2009),
which he released into the public domain. The rules, look and sound follow
the original.

Each day the app posts a new daily game to the subreddit. Everyone gets the
same game that day, plays it once, and competes on that day's leaderboard.
Between dailies, players can play as many free games as they like. It suits
subreddits that want a short daily game, and players who like puzzles.

The game plays inline in the feed. It only uses taps, so scrolling past a
post works normally.

## How to play

The board is a 7×7 grid. Colored tiles come in pairs, shown below the grid.

- Tap an empty square to place the first tile of the pair. The second tile
  must go in the same row or column.
- Clear a group of tiles of one color by surrounding it with tiles of another
  color. The grid edges count as walls. Cleared tiles score points, and the
  surrounding tiles flip to the color that was cleared.
- Bigger groups score more. A clear that causes further clears is a chain,
  and longer chains score even more.
- You start with three colors. A new color is added every 96 moves; the
  counter in the bottom row shows how many moves are left. Later phases
  score more.
- The game ends when the grid is full.
- **undo** takes back the first tile of a pair, before you place the second.

Tap **p** to open the menu:

| Menu item | What it does |
| --- | --- |
| daily game | Play this post's daily. Shows "daily done" once you have played it. |
| free play / new game | Continue your free game, or start a new one. Starting a new one discards the game in progress. |
| instructions | The game's illustrated rules. |
| high scores | The all-time board and this post's daily board, 8 each. Tap **play** next to a score to watch the game. |
| colorblind | Adds a symbol to each color. |
| sound | Sound on or off. |
| turbo | Runs the game at 60 steps per second instead of the original 25, so animations finish sooner. On by default. |

Your progress is saved after every pair of tiles, and your settings
whenever you change them. If you are logged in, both follow you to other
devices. If your connection drops, keep playing: your game is kept in the
browser and saved, or your score posted, as soon as you reconnect.

### Dailies and scores

- A new daily starts every day at 12:00 UTC, in a new post. Each post always
  plays its own day's game.
- You get one try at each daily. Older daily posts stay playable, and scores
  made there count on that day's board.
- Free games count toward the all-time board, not a daily board.
- Each board keeps your best score.
- You can watch a daily's replays only after you have played that daily
  yourself. Replaying a daily's moves gives exactly the same score, so
  hiding them stops people from copying the top game.
- If you are logged out you can still play, and your progress is saved in
  your browser, but your scores are not posted.
- The server checks every score by replaying the moves itself.

## For moderators

**Installing.** Install the app on your subreddit from the Reddit app
directory. Installing creates the first daily post straight away. The daily
changes over at 12:00 UTC, so if you install before then, the first post is
the previous day's daily (it is still running) and the next one follows at
noon.

**Daily posts.** Every day at 12:00 UTC the app posts "Primrose Daily:
<date>" from the app's account. Posts are not pinned; sticky them yourself if
you want them at the top.

**Menu item.** Moderators get "Open today's Primrose Daily" in the
subreddit menu. It opens today's post, and creates it first if it is missing,
for example if the scheduled post failed. It never makes a second post for
the same day.

**Settings.** There is nothing to configure.

**Removing posts or the app.** You can remove daily posts like any other
post. Scores already made stay on the all-time board. Uninstalling the app
stops the daily posts.

**Data the app stores**, per subreddit, in Reddit's app storage (Redis):

- each player's game progress, best scores, and the moves of those games
  (used for replays);
- each player's settings (colorblind, sound, turbo);
- which post belongs to which daily.

Leaderboards show Reddit usernames. Data is kept indefinitely, so older
daily posts keep working.

**Permissions.** The app uses Redis storage and the Reddit API: to create
daily posts, to show usernames on the leaderboards, and to look up when a
post was created.

**Known limitation.** The daily's starting point is sent to the player's
browser, so a determined player could practice a daily, for example while
logged out, before playing it for real. The original game worked the same
way.

## For developers

The app is built with [Devvit Web](https://developers.reddit.com/docs): a
TypeScript game client drawn with Canvas 2D, and a Hono server that stores
games and scores in Redis.

### Layout

| Path | What |
| --- | --- |
| `src/shared/engine.ts` | Deterministic game engine ported from `game.cpp`, `GridSpace.cpp`, `ColorPool.cpp`, `NextPieceDisplay.cpp` |
| `src/shared/rng.ts` | Bit-exact port of minorGems `CustomRandomSource` |
| `src/shared/rules.ts` | Move-history validation, daily keys and seeds, settings |
| `src/client/` | Canvas 2D renderer and WebAudio synth ports of the original visuals, panels, tutorial and sound |
| `src/server/routes/api.ts` | `/api/init`, `/save`, `/new-free`, `/submit`, `/leaderboard`, `/settings` |
| `src/server/core/post.ts` | Daily post creation, and which daily a post plays |
| `src/server/routes/` | Also the moderator menu item, install trigger and the 12:00 UTC scheduler task |
| `src/server/server.test.ts` | Server route tests; `src/server/testing/fakes.ts` fakes Devvit's redis, reddit and request context |
| `public/sprites/` | The original 18 TGA sprites, converted to PNG |
| `assets/icon.png` | App directory icon, from the original's iPhone icon |
| `tools/golden-harness/` | Builds the original C++ logic headlessly (GL, SDL and UI stubbed) to generate test fixtures |
| `tools/find-long-games.ts` | Search player that reaches the late levels and end phase, for cross-checking |
| `Primrose_V6_1_UnixSource/` | The original V6.1 source, unchanged (from [SourceForge](https://sourceforge.net/projects/primrose/)) |

### Commands

```sh
npm install
npm test            # engine and rules tests against the C++ fixtures,
                    # server tests against fake Redis/Reddit, and client
                    # sync tests (the game runs in Node with drawing off)
npm run test:types  # typecheck
npm run build       # vite build -> dist/
npm run dev         # devvit playtest (needs `devvit login` and a registered app)
npm run deploy      # typecheck, test, devvit upload
npx devvit publish  # submit a version for Reddit's review
```

The playtest subreddit is set in `devvit.json` (`dev.subreddit`).

### How scores are verified

The engine is deterministic, so a seed plus a move history always gives the
same game. Players send their move history, never a score. The server
replays the history with the same engine and computes the score itself. A
saved history may only grow, except for the original's undo of the first
tile of a pair. Save and submit requests carry the game's seed, so requests
for a game that has since been replaced are refused.

Each save and submission reads, checks and writes the game in one Redis
transaction (`updateGame` in `src/server/core/store.ts`), so two windows
playing the same game can't overwrite each other's progress. A window
whose copy has fallen behind gets HTTP 409 with the current game, and
switches to it. A game is marked finished in the same transaction that
writes its leaderboard entries, and submitting a finished game again
rewrites its entries, so a retried submission can't leave a score off the
boards. Submissions also watch a per-player version key (`lbv:<userId>`)
that every score write bumps, so two games submitted at once can't both
compare against the same old best and lower it. Starting a new free game
keeps an unfinished one it replaces for 30 days
(`game:<userId>:free:<seed>`), so a device that finished that game offline
can still post its score when it reconnects.

Logged-in progress goes to the server once per completed pair
(`src/shared/sync.ts`). Failed requests are retried with backoff until they
succeed, and the unsent history is kept in `localStorage` meanwhile, so a
game played or finished offline is sent on reconnect or on the next load.

### Test fixtures from the original

The engine is tested against fixtures generated by the original C++ code, so
it matches the original move for move. The fixtures are committed, so you
don't need a C++ toolchain to build or test. To regenerate them (needs
`g++`):

```sh
npm run golden
node --experimental-strip-types tools/find-long-games.ts 12 1500 > /tmp/long.txt
tools/golden-harness/build/harness r < /tmp/long.txt  # wrap lines as {"games":[...]} into src/shared/golden-long.fixture.json
```

### Differences from the original

- The original ran its logic and drawing at 25 frames per second on a
  320×480 screen. The port keeps the 320×480 screen, scaled to the post.
  Turbo, on by default, runs the same frame loop at 60 steps per second.
- Clearing chains advance only after their animations finish, as in the
  original. The engine resolves a placement at once and the client plays the
  rounds back.
- "edit name" became the Reddit username, and "new game" split into the
  daily game and free play.
- Logged-out viewers can play. Their progress is kept in `localStorage`, but
  they can't post scores.
