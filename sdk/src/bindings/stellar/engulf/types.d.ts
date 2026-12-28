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
     * More or less went out and stayed than came in, or somebody got more than everybody.
     */
    3: {
        message: string;
    };
    /**
     * The round is not newer than the last, or a total is less than the last one and this round make.
     */
    4: {
        message: string;
    };
};
/**
 * Amounts are in the smallest unit of XLM. The operator of the session signs them, and Stellar checks only that they add up.
 */
export interface Round {
    /**
     * The most that one of them got.
     */
    best: bigint;
    /**
     * In Unix seconds. A round ends early when nobody is in it any more.
     */
    ended: bigint;
    /**
     * How often somebody came in. Whoever was eaten and came back counts again, and so do bots.
     */
    entries: number;
    /**
     * What was added to what lies in the arena. The house does that.
     */
    given: bigint;
    /**
     * What nobody ate. It lies in the arena for the next round.
     */
    left: bigint;
    number: number;
    /**
     * To those who got out or were in it at the end.
     */
    paid: bigint;
    staked: bigint;
    totals: Totals;
}
/**
 * Of all rounds up to this one, also those that are not kept any more.
 */
export interface Totals {
    given: bigint;
    paid: bigint;
    staked: bigint;
}
