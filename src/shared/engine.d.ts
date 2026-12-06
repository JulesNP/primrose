export declare const GRID_W = 7;
export declare const GRID_H = 7;
export declare const NUM_SPACES: number;
export declare const NUM_COLORS = 7;
/** Piece colors (RGB 0-255), index = color id. From ColorPool.cpp. */
export declare const PIECE_COLORS: readonly (readonly [number, number, number])[];
export declare const COLORBLIND_SYMBOLS: readonly ["z", "b", "j", "m", "i", "u", "p"];
export declare const neighborsOf: (i: number) => readonly number[];
export declare const computeGroupScoreFactor: (groupSize: number) => number;
/** Stereo weights for a column (computeEarLoudness in game.cpp). */
export declare const computeEarLoudness: (pieceX: number) => [number, number];
export type PoolState = {
    numActiveColors: number;
    colorsToSkip: number;
    endPhase: boolean;
    endPhaseFirstColor: boolean;
    stepsBetweenUpdates: number;
    stepsUntilUpdate: number;
    level: number;
};
/** Is pool slot i showing a color? (which colors can currently be dealt) */
export declare const poolSlotActive: (p: PoolState, i: number) => boolean;
export type ClearGroup = {
    color: number;
    indices: number[];
    /** points awarded to each space in the group */
    spaceScore: number;
};
export type ClearRound = {
    chainLength: number;
    groups: ClearGroup[];
    /** neighbor tiles flipped to the cleared color, in application order */
    flips: {
        index: number;
        color: number;
    }[];
};
export type PlaceResult = {
    index: number;
    color: number;
    wasSecondPiece: boolean;
    levelBefore: number;
    rounds: ClearRound[];
    scoreGained: number;
};
export declare class PrimroseEngine {
    readonly seed: number;
    readonly board: Int8Array<ArrayBuffer>;
    readonly active: Uint8Array<ArrayBuffer>;
    /** next pair: [0] is the piece to place now, [1] the one after (or EMPTY) */
    next: [number, number];
    pool: PoolState;
    score: number;
    moves: string;
    gameOver: boolean;
    /** true when the one-step undo of a first piece is allowed */
    canUndo: boolean;
    private rng;
    private moveCount;
    private lastGridX;
    private lastGridY;
    private undo;
    constructor(seed: number);
    /** Replays a base-49 move string. Throws on an illegal move. */
    static replay(seed: number, moves: string): PrimroseEngine;
    /** Deep copy (used by search tools and tests). */
    clone(): PrimroseEngine;
    /** The piece about to be placed is the second of its pair. */
    isSecondPiece(): boolean;
    isLegal(i: number): boolean;
    legalMoves(): number[];
    private pickColor;
    private registerMove;
    private updateNext;
    private saveStateForUndo;
    /**
     * Places the next piece at grid index i and resolves all clearing.
     * Mirrors placeNextPieceAt() plus the post-animation part of drawFrame().
     */
    place(i: number): PlaceResult;
    /** One-step undo of the first piece of a pair (undoMove in game.cpp). */
    undoMove(): void;
    private checkSurrounded;
    private checkAndClear;
}
