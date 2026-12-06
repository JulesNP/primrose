export declare class CustomRandomSource {
    private state;
    private savedState;
    constructor(seed: number);
    private genRand32;
    getRandomInt(): number;
    /** float in [0,1], computed in single precision like the C++ */
    getRandomFloat(): number;
    /** int in [start, end] inclusive */
    getRandomBoundedInt(start: number, end: number): number;
    reseed(seed: number): void;
    saveState(): void;
    rewindState(): void;
    clone(): CustomRandomSource;
    getState(): number;
}
