/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
};
/**
 * Struct: Round
 */
export interface Round {
    down: bigint;
    end: bigint;
    number: bigint;
    outcome: Outcome;
    /**
     * Prices with eight decimal places; zero for one that was missing.
     */
    start: bigint;
    /**
     * What was staked on each side.
     */
    up: bigint;
}
/**
 * Enum: Outcome
 */
export declare enum Outcome {
    /**
     * Enum Case: Up
     */
    Up = 0,
    /**
     * Enum Case: Down
     */
    Down = 1,
    /**
     * Everyone got their stake back.
     */
    Void = 2
}
