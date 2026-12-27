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
     * The column of the last tap settled. It starts this many times five seconds after 1970.
     */
    column: bigint;
    /**
     * The tokens in the market's contract: the pool, and the stakes of open taps.
     */
    held: bigint;
    /**
     * Payouts of wins, and stakes given back.
     */
    paid: bigint;
    staked: bigint;
    taps: bigint;
}
