export type GameMode = 'daily' | 'free';
export type SavedGame = {
    seed: number;
    moves: string;
    /** game over and score recorded */
    done: boolean;
    score: number;
};
export type Settings = {
    colorblind: boolean;
    sound: boolean;
    /** run at 60 steps per second instead of the original 25 */
    turbo: boolean;
};
export type InitResponse = {
    type: 'init';
    /** null when the viewer is logged out */
    username: string | null;
    /** the daily this post plays (each daily has its own post) */
    dateKey: string;
    /** the current daily, so older daily posts can be labeled */
    todayKey: string;
    dailySeed: number;
    daily: SavedGame | null;
    free: SavedGame | null;
    settings: Settings;
};
/** `seed` names the game, so a request for a game that was since replaced is refused */
export type SaveRequest = {
    mode: GameMode;
    seed: number;
    moves: string;
};
export type SaveResponse = {
    type: 'save';
    ok: true;
};
export type NewFreeResponse = {
    type: 'newFree';
    game: SavedGame;
};
export type SubmitRequest = {
    mode: GameMode;
    seed: number;
    moves: string;
};
export type ScoreEntry = {
    name: string;
    score: number;
    seed: number;
    moves: string;
    mode?: GameMode;
    /** the daily this score was made on (daily games only) */
    dateKey?: string;
    /**
     * Set when the moves are withheld: a daily's replay is only shown to
     * players who have finished that daily, so it can't be copied.
     */
    locked?: boolean;
};
export type LeaderboardResponse = {
    type: 'leaderboard';
    dateKey: string;
    allTime: ScoreEntry[];
    today: ScoreEntry[];
};
export type SubmitResponse = {
    type: 'submit';
    score: number;
    leaderboard: LeaderboardResponse;
};
export type ErrorResponse = {
    status: 'error';
    message: string;
    /**
     * With HTTP 409: the request's copy of the game is out of date (another
     * window played on, finished it, or started a new free game). This is the
     * server's current game, for the client to switch to; null if there is none.
     */
    game?: SavedGame | null;
};
/** entries shown per leaderboard (the original showed 8 + 8) */
export declare const LEADERBOARD_SIZE = 8;
