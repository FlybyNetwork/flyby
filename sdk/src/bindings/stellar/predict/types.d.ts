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
    /**
     * It ran from 12 seconds times one more than this after 1970, for 12 seconds.
     */
    number: bigint;
    outcome: Outcome;
    /**
     * Bitcoin's price in dollars, with eight decimal places. Zero for one that was missing.
     */
    start: bigint;
    /**
     * What was staked on each side.
     */
    up: bigint;
}
/**
 * The market as it was when its newest round ended. The operator of its session signs it, and Stellar does not check it.
 */
export interface Market {
    downs: bigint;
    /**
     * What the market held as the latest round ended, and what the stakes that nobody had claimed by then can take out, in
     * the token's smallest units. It holds more if somebody sent it some, and what rounding leaves stays in both.
     */
    held: bigint;
    owed: bigint;
    /**
     * All rounds so far that somebody had a stake in, and how many of them ended up and down. The others gave every stake back.
     */
    played: bigint;
    /**
     * The latest of the rounds, newest first.
     */
    rounds: Array<Round>;
    ups: bigint;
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
     * Every stake can be claimed back.
     */
    Void = 2
}
