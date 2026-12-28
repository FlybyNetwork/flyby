/**
* A bet that ended. Who made it stays on the session.
*/
export interface Bet {
    end: bigint;
    /**
     * When it ended, in Unix milliseconds. It ran for ten seconds.
     */
    ends: bigint;
    /**
     * Later bets have higher ones.
     */
    id: bigint;
    /**
     * Twice the stake for a win, nothing for a loss, and the stake for one whose price did not change or was missing.
     */
    paid: bigint;
    stake: bigint;
    /**
     * Bitcoin's price in dollars, with eight decimal places. The end is zero if there was none.
     */
    start: bigint;
    /**
     * Whether it was on a higher price or on a lower one.
     */
    up: boolean;
}
/**
 * Error Enum: Error
 */
export declare const Error: {
    1: {
        message: string;
    };
};
/**
 * The market as it was when the session last wrote it. Its operator signs it, and Stellar does not check it.
 */
export interface Market {
    /**
     * All bets that ended so far, and how many of them were won and lost. The others gave the stake back.
     */
    bets: bigint;
    /**
     * What the market held as the latest bet ended, and how much of that was set aside for open bets: their stakes, and as
     * much from the bank. In the token's smallest units. It holds more if somebody sent it some.
     */
    held: bigint;
    /**
     * The newest bets that ended, newest first.
     */
    latest: Array<Bet>;
    lost: bigint;
    owed: bigint;
    won: bigint;
}
