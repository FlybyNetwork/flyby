/**
* All coins that landed on sessions.
*/
export interface Count {
    flips: bigint;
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
