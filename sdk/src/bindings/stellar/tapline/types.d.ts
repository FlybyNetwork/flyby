/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
};
/**
 * Of every tap settled since the market was made. Amounts are in the smallest unit of its token.
 */
export interface Totals {
    /**
     * The tokens in the market's contract: the pool, and the stakes of open taps.
     */
    held: bigint;
    /**
     * Payouts of wins, and stakes given back.
     */
    paid: bigint;
    /**
     * When the market was made, in Unix seconds.
     */
    since: bigint;
    staked: bigint;
    taps: bigint;
}
