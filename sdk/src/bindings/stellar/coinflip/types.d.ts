/**
* All coins that landed on sessions.
*/
export interface Count {
    flips: bigint;
    /**
     * One hash over all of them. Whoever has the session's events can work it out again, as the page does.
     */
    hash: Uint8Array;
    heads: bigint;
    /**
     * All that was put on them, by both sides.
     */
    staked: bigint;
}
/**
 * Error Enum: Error
 */
export declare const Error: {
    1: {
        message: string;
    };
};
