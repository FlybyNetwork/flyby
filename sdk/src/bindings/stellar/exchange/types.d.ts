/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
    /**
     * Its open offers could take back more than it holds.
     */
    2: {
        message: string;
    };
    /**
     * It says that it holds more of a token than the hub has for all sessions.
     */
    3: {
        message: string;
    };
    /**
     * It has fewer trades than before, or is from an earlier time.
     */
    4: {
        message: string;
    };
    /**
     * It is from a time that has not come yet.
     */
    5: {
        message: string;
    };
};
/**
 * A market as it was at `at`. The operator of its session signs it, and Stellar checks only what `check` says. Amounts are in the
 * smallest units of the two tokens, and a price is what 10,000,000 units of the base token cost in units of the quote
 * token. What is not known is 0. Times are in Unix seconds. Do not settle anything by the prices or the volume: one person
 * with two accounts can set them. A new session has a new record elsewhere and this one stays as it was, so check `at`.
 */
export interface Market {
    ask: bigint;
    at: bigint;
    /**
     * What the market holds of each token, and what its open offers would take back.
     */
    base_held: bigint;
    base_owed: bigint;
    /**
     * The best offers.
     */
    bid: bigint;
    /**
     * Since when `high`, `low` and `volume` are counted. A save that the next one overtook never came here, and then this
     * is later than the `at` before.
     */
    from: bigint;
    high: bigint;
    /**
     * The price of the newest trade.
     */
    last: bigint;
    /**
     * When the newest trade was.
     */
    last_at: bigint;
    low: bigint;
    quote_held: bigint;
    quote_owed: bigint;
    /**
     * All trades so far, without those that a rollback lost.
     */
    trades: bigint;
    /**
     * Of the base token.
     */
    volume: bigint;
}
