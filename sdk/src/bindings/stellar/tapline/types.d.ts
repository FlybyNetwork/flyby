/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
    2: {
        message: string;
    };
    /**
     * Open taps could win more than the market holds.
     */
    3: {
        message: string;
    };
    /**
     * The market says that it holds more dollars than the hub has for all sessions.
     */
    4: {
        message: string;
    };
    /**
     * A total fell, or the prices end before those that are here. The same ones may come again.
     */
    5: {
        message: string;
    };
    /**
     * The lowest or the highest price is too far from the guard's.
     */
    6: {
        message: string;
    };
    /**
     * The prices end at a time that has not come yet.
     */
    7: {
        message: string;
    };
};
/**
 * Of every tap settled since the market was made. Amounts are in the smallest unit of its token.
 */
export interface Totals {
    /**
     * When such prices were last near the guard's, in Unix seconds, and zero before that.
     */
    compared: bigint;
    /**
     * The seconds whose prices are in the hash: from this one,
     */
    from: bigint;
    /**
     * The tokens in the market's contract: the pool, and the stakes of open taps.
     */
    held: bigint;
    high: bigint;
    /**
     * The lowest and the highest of them, with 8 decimals. Zeros if there was none.
     */
    low: bigint;
    /**
     * What all open taps would get if every one of them won.
     */
    owed: bigint;
    /**
     * Payouts of wins, and stakes given back.
     */
    paid: bigint;
    /**
     * The SHA-256 of each second's lowest and highest price, eight bytes each, and zeros for a second without one.
     */
    prices: Uint8Array;
    /**
     * When the market was made, in Unix seconds.
     */
    since: bigint;
    staked: bigint;
    taps: bigint;
    /**
     * up to and without this one.
     */
    until: bigint;
}
/**
 * Totals that kept every rule. It leads whoever checks a bet to the transaction that has its prices.
 */
export interface AcceptedEvent {
    name: "Accepted";
    data: {
        from?: bigint;
        until?: bigint;
        prices?: Uint8Array;
    };
}
export type ContractEvent = AcceptedEvent;
