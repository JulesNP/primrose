// Plays long Primrose games with a greedy 2-ply search over the TS engine,
// printing "seed actions" lines for tools/golden-harness replay mode.
// Usage: node --experimental-strip-types tools/find-long-games.ts <n> <maxMoves>
import { PrimroseEngine, NUM_SPACES } from '../src/shared/engine.ts';
import { base49Encode } from '../src/shared/base49.ts';

const n = Number(process.argv[2] ?? 4);
const maxMoves = Number(process.argv[3] ?? 1500);
let rs = 987654321;
const rand = () => ((rs = (Math.imul(rs, 1103515245) + 12345) >>> 0) / 2 ** 32);

const empties = (e: PrimroseEngine) => {
  let k = 0;
  for (let i = 0; i < NUM_SPACES; i++) if (e.board[i]! < 0) k++;
  return k;
};
const evalState = (e: PrimroseEngine) =>
  e.gameOver ? -1e9 : e.score + empties(e) * 400;

for (let g = 0; g < n; g++) {
  const seed = Math.floor(rand() * 2 ** 32) >>> 0;
  const e = new PrimroseEngine(seed);
  let actions = '';
  while (!e.gameOver && e.moves.length < maxMoves) {
    // occasional undo to exercise the rewind path at all levels
    if (e.canUndo && rand() < 0.05) {
      e.undoMove();
      actions += '-';
    }
    let best = -Infinity;
    let bestMove = -1;
    for (const m of e.legalMoves()) {
      const c = e.clone();
      c.place(m);
      let v = evalState(c);
      if (!c.gameOver && c.isSecondPiece()) {
        // look ahead at the best second piece
        let b2 = -Infinity;
        for (const m2 of c.legalMoves()) {
          const c2 = c.clone();
          c2.place(m2);
          b2 = Math.max(b2, evalState(c2));
        }
        v = b2;
      }
      v += rand();
      if (v > best) {
        best = v;
        bestMove = m;
      }
    }
    e.place(bestMove);
    actions += base49Encode(bestMove);
  }
  process.stderr.write(`seed ${seed}: ${e.moves.length} moves, level ${e.pool.level}, score ${e.score}, over ${e.gameOver}\n`);
  console.log(`${seed} ${actions}`);
}
