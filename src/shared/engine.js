// Deterministic Primrose game engine.
//
// A faithful port of the game logic in the original C++ (game.cpp,
// GridSpace.cpp, ColorPool.cpp, NextPieceDisplay.cpp by Jason Rohrer,
// public domain), separated from animation. The original advanced clearing
// chains only when animations finished. Here `place()` resolves the whole
// chain at once and returns the rounds so the client can animate them.
// The final state matches the original exactly, which is what lets the
// server verify scores by replaying move histories.
import { CustomRandomSource } from "./rng.js";
import { base49Decode, base49Encode } from "./base49.js";
export const GRID_W = 7;
export const GRID_H = 7;
export const NUM_SPACES = GRID_W * GRID_H;
export const NUM_COLORS = 7;
/** Piece colors (RGB 0-255), index = color id. From ColorPool.cpp. */
export const PIECE_COLORS = [
    [255, 112, 0], // redder orange
    [128, 255, 0],
    [96, 0, 192], // bluer purple
    [192, 0, 0],
    [0, 96, 0], // dark green
    [255, 128, 255], // lighter pink
    [128, 128, 128], // grey
];
export const COLORBLIND_SYMBOLS = ['z', 'b', 'j', 'm', 'i', 'u', 'p'];
const EMPTY = -1;
// neighbor order matches GridSpace::NeighborDirections { top, right, bottom, left }
const NEIGHBORS = (() => {
    const out = [];
    for (let i = 0; i < NUM_SPACES; i++) {
        const x = i % GRID_W;
        const y = Math.floor(i / GRID_W);
        const n = [];
        if (y > 0)
            n.push(i - GRID_W);
        if (x < GRID_W - 1)
            n.push(i + 1);
        if (y < GRID_H - 1)
            n.push(i + GRID_W);
        if (x > 0)
            n.push(i - 1);
        out.push(n);
    }
    return out;
})();
export const neighborsOf = (i) => NEIGHBORS[i];
export const computeGroupScoreFactor = (groupSize) => groupSize < 11 ? Math.trunc(10 * Math.sqrt(groupSize)) : groupSize + 21;
/** Stereo weights for a column (computeEarLoudness in game.cpp). */
export const computeEarLoudness = (pieceX) => {
    const rightEarX = 4;
    const leftEarX = 2;
    const screenDistance = 5;
    const vLeft = Math.sqrt(screenDistance ** 2 + (leftEarX - pieceX) ** 2);
    const vRight = Math.sqrt(screenDistance ** 2 + (rightEarX - pieceX) ** 2);
    return [screenDistance ** 2 / vLeft ** 2, screenDistance ** 2 / vRight ** 2];
};
// ---------------------------------------------------------------------------
// ColorPool (logic only)
const STARTING_STEPS = 96;
const MIN_STEPS = 6;
const newPool = () => ({
    numActiveColors: 3,
    colorsToSkip: 0,
    endPhase: false,
    endPhaseFirstColor: false,
    stepsBetweenUpdates: STARTING_STEPS,
    stepsUntilUpdate: STARTING_STEPS,
    level: 1,
});
/** Is pool slot i showing a color? (which colors can currently be dealt) */
export const poolSlotActive = (p, i) => i >= p.colorsToSkip && i < p.numActiveColors;
export class PrimroseEngine {
    seed;
    board = new Int8Array(NUM_SPACES).fill(EMPTY);
    active = new Uint8Array(NUM_SPACES);
    /** next pair: [0] is the piece to place now, [1] the one after (or EMPTY) */
    next = [EMPTY, EMPTY];
    pool = newPool();
    score = 0;
    moves = '';
    gameOver = false;
    /** true when the one-step undo of a first piece is allowed */
    canUndo = false;
    rng;
    moveCount = 0;
    lastGridX = -1;
    lastGridY = -1;
    undo = null;
    constructor(seed) {
        this.seed = seed >>> 0;
        this.rng = new CustomRandomSource(this.seed);
        // NextPieceDisplay constructor calls update(), dealing two colors
        this.updateNext();
    }
    /** Replays a base-49 move string. Throws on an illegal move. */
    static replay(seed, moves) {
        const e = new PrimroseEngine(seed);
        for (const ch of moves) {
            const i = base49Decode(ch);
            if (i < 0)
                throw new Error(`bad move character '${ch}'`);
            e.place(i);
        }
        return e;
    }
    /** Deep copy (used by search tools and tests). */
    clone() {
        const e = new PrimroseEngine(this.seed);
        e.board.set(this.board);
        e.active.set(this.active);
        e.next = [this.next[0], this.next[1]];
        e.pool = { ...this.pool };
        e.score = this.score;
        e.moves = this.moves;
        e.gameOver = this.gameOver;
        e.canUndo = this.canUndo;
        e.rng = this.rng.clone();
        e.moveCount = this.moveCount;
        e.lastGridX = this.lastGridX;
        e.lastGridY = this.lastGridY;
        e.undo = this.undo && {
            board: this.undo.board.slice(),
            active: this.undo.active.slice(),
            next: [this.undo.next[0], this.undo.next[1]],
            score: this.undo.score,
            moves: this.undo.moves,
        };
        return e;
    }
    /** The piece about to be placed is the second of its pair. */
    isSecondPiece() {
        return this.next[1] === EMPTY;
    }
    isLegal(i) {
        if (this.gameOver || i < 0 || i >= NUM_SPACES)
            return false;
        if (this.board[i] !== EMPTY)
            return false;
        return !this.isSecondPiece() || this.active[i] === 1;
    }
    legalMoves() {
        const out = [];
        for (let i = 0; i < NUM_SPACES; i++)
            if (this.isLegal(i))
                out.push(i);
        return out;
    }
    // -- ColorPool logic ------------------------------------------------------
    pickColor() {
        return this.rng.getRandomBoundedInt(this.pool.colorsToSkip, this.pool.numActiveColors - 1);
    }
    registerMove() {
        const p = this.pool;
        let updateNow = false;
        p.stepsUntilUpdate--;
        if (!p.endPhase) {
            if (p.stepsUntilUpdate === 0)
                updateNow = true;
        }
        else if (p.stepsUntilUpdate === 0) {
            // weighted coin, P(H) = 1/36, flipped every 2 moves
            if (this.rng.getRandomFloat() <= Math.fround(1 / 36))
                updateNow = true;
            p.stepsUntilUpdate = 2;
        }
        if (!updateNow)
            return;
        if (!p.endPhase) {
            if (p.numActiveColors < NUM_COLORS) {
                p.numActiveColors++;
                p.level++;
            }
            else if (p.colorsToSkip < NUM_COLORS - 1) {
                p.colorsToSkip++;
                p.level++;
                if (p.colorsToSkip >= NUM_COLORS - 1) {
                    p.endPhase = true;
                    p.endPhaseFirstColor = true;
                }
            }
        }
        else {
            // end mode: one color at a time
            p.numActiveColors++;
            p.colorsToSkip++;
            p.endPhaseFirstColor = false;
            if (p.colorsToSkip >= NUM_COLORS) {
                p.numActiveColors = 1;
                p.colorsToSkip = 0;
            }
            p.level++;
        }
        if (!p.endPhase) {
            p.stepsBetweenUpdates = Math.trunc(p.stepsBetweenUpdates / 2);
            if (p.stepsBetweenUpdates < MIN_STEPS)
                p.stepsBetweenUpdates = MIN_STEPS;
        }
        p.stepsUntilUpdate = p.stepsBetweenUpdates;
    }
    // -- NextPieceDisplay logic ----------------------------------------------
    updateNext() {
        if (this.next[1] === EMPTY) {
            const a = this.pickColor();
            const b = this.pickColor();
            this.next = [a, b];
        }
        else {
            this.next = [this.next[1], EMPTY];
        }
    }
    // -- game.cpp logic -------------------------------------------------------
    saveStateForUndo() {
        this.rng.saveState();
        this.undo = {
            board: this.board.slice(),
            active: this.active.slice(),
            next: [this.next[0], this.next[1]],
            score: this.score,
            moves: this.moves,
        };
    }
    /**
     * Places the next piece at grid index i and resolves all clearing.
     * Mirrors placeNextPieceAt() plus the post-animation part of drawFrame().
     */
    place(i) {
        if (!this.isLegal(i))
            throw new Error(`illegal move ${i}`);
        this.canUndo = false;
        const wasSecondPiece = this.isSecondPiece();
        if (this.moveCount === 0)
            this.saveStateForUndo();
        this.moves += base49Encode(i);
        // modulate random source by the player's move
        const numToDraw = this.rng.getRandomBoundedInt(0, i);
        for (let d = 0; d < numToDraw; d++)
            this.rng.getRandomInt();
        this.moveCount++;
        const color = this.next[0];
        this.next = [EMPTY, this.next[1]];
        this.board[i] = color;
        const levelOfPlacement = this.pool.level;
        this.registerMove();
        this.lastGridY = Math.floor(i / GRID_W);
        this.lastGridX = i % GRID_W;
        if (wasSecondPiece)
            this.active.fill(0);
        // --- resolve clears (drawFrame, once animations are done) ---
        const scoreBefore = this.score;
        const rounds = [];
        let chainLength = 1;
        for (;;) {
            const round = this.checkAndClear(chainLength, levelOfPlacement);
            if (!round)
                break;
            rounds.push(round);
            chainLength++;
        }
        let full = true;
        for (let k = 0; k < NUM_SPACES && full; k++) {
            if (this.board[k] === EMPTY)
                full = false;
        }
        if (full)
            this.gameOver = true;
        this.updateNext();
        if (this.gameOver)
            this.saveStateForUndo();
        if (this.isSecondPiece()) {
            if (!full)
                this.canUndo = true;
            let anyActive = false;
            for (let y = 0; y < GRID_H; y++) {
                const k = y * GRID_W + this.lastGridX;
                if (this.board[k] === EMPTY) {
                    this.active[k] = 1;
                    anyActive = true;
                }
            }
            for (let x = 0; x < GRID_W; x++) {
                const k = this.lastGridY * GRID_W + x;
                if (this.board[k] === EMPTY) {
                    this.active[k] = 1;
                    anyActive = true;
                }
            }
            if (!anyActive) {
                for (let k = 0; k < NUM_SPACES; k++) {
                    if (this.board[k] === EMPTY)
                        this.active[k] = 1;
                }
            }
        }
        else {
            this.saveStateForUndo();
        }
        return {
            index: i,
            color,
            wasSecondPiece,
            levelBefore: levelOfPlacement,
            rounds,
            scoreGained: this.score - scoreBefore,
        };
    }
    /** One-step undo of the first piece of a pair (undoMove in game.cpp). */
    undoMove() {
        if (!this.canUndo || !this.undo)
            throw new Error('undo not available');
        const u = this.undo;
        this.board.set(u.board);
        this.active.set(u.active);
        this.next = [u.next[0], u.next[1]];
        // ColorPool::deRegisterMove
        this.pool.stepsUntilUpdate++;
        this.rng.rewindState();
        this.moveCount--;
        this.moves = this.moves.slice(0, -1);
        this.score = u.score;
        this.canUndo = false;
    }
    // GridSpace::checkSurrounded. Returns a color, or null.
    checkSurrounded(i, visited, checked) {
        visited[i] = 1;
        checked[i] = 1;
        const my = this.board[i];
        if (my === EMPTY)
            return null;
        const nbrs = NEIGHBORS[i];
        let surround = null;
        for (const n of nbrs) {
            const c = this.board[n];
            if (c === EMPTY)
                return null;
            if (c !== my) {
                if (surround === null)
                    surround = c;
                else if (c !== surround)
                    return null;
            }
        }
        for (const n of nbrs) {
            if (!visited[n] && this.board[n] === my) {
                const c = this.checkSurrounded(n, visited, checked);
                if (c === null)
                    return null;
                if (c !== my) {
                    if (surround === null)
                        surround = c;
                    else if (surround !== c)
                        return null;
                }
            }
        }
        return surround === null ? my : surround;
    }
    // game.cpp checkAndClear: one round of non-chained clearing
    checkAndClear(chainLength, levelOfPlacement) {
        const visited = new Uint8Array(NUM_SPACES);
        const checked = new Uint8Array(NUM_SPACES);
        const marked = new Uint8Array(NUM_SPACES);
        const spaceScores = new Int32Array(NUM_SPACES);
        const groups = [];
        for (let j = 0; j < NUM_SPACES; j++) {
            visited.fill(0);
            if (checked[j])
                continue;
            const c = this.checkSurrounded(j, visited, checked);
            // must be surrounded by another color (not just edges) to clear
            if (c === null || this.board[j] === c)
                continue;
            const indices = [];
            for (let k = 0; k < NUM_SPACES; k++) {
                if (visited[k]) {
                    marked[k] = 1;
                    indices.push(k);
                }
            }
            const spaceScore = Math.trunc((computeGroupScoreFactor(indices.length) + 12 * (levelOfPlacement - 1)) *
                Math.pow(chainLength, 4));
            for (const k of indices)
                spaceScores[k] = spaceScore;
            groups.push({ color: this.board[j], indices, spaceScore });
        }
        if (groups.length === 0)
            return null;
        // GridSpace::flipToClear on each marked space, in index order
        const flips = [];
        for (let k = 0; k < NUM_SPACES; k++) {
            if (!marked[k])
                continue;
            const my = this.board[k];
            for (const n of NEIGHBORS[k]) {
                const c = this.board[n];
                if (c !== EMPTY && !marked[n] && c !== my) {
                    this.board[n] = my;
                    flips.push({ index: n, color: my });
                }
            }
        }
        // cleared tiles vanish and their points are tallied
        for (let k = 0; k < NUM_SPACES; k++) {
            if (marked[k]) {
                this.score += spaceScores[k];
                this.board[k] = EMPTY;
            }
        }
        return { chainLength, groups, flips };
    }
}
//# sourceMappingURL=engine.js.map