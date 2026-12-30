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
     * `PAYS` hundredths of the stake for a win, nothing for a loss, and the stake for one whose price did not change or was missing.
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
    2: {
        message: string;
    };
    /**
     * More is set aside for open bets than the market holds.
     */
    3: {
        message: string;
    };
    /**
     * A count fell, a bet that is here was changed, or there are more new bets than were counted.
     */
    4: {
        message: string;
    };
    /**
     * A new bet started or ended at a price too far from the guard's.
     */
    5: {
        message: string;
    };
    /**
     * A bet ended at a time that has not come yet.
     */
    6: {
        message: string;
    };
};
/**
 * The market as the session last wrote it, if that kept every rule here. Its operator signs it. The rules don't show that each
 * bet was real, or its price right to the cent.
 */
export interface Market {
    /**
     * All bets that ended so far, and how many of them were won and lost. The others gave the stake back.
     */
    bets: bigint;
    checked: Checked;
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
/**
 * What came of comparing bets with the price guard.
 */
export interface Checked {
    at: bigint;
    /**
     * The bets whose prices were near the guard's. The guard had no price for the others, or they came here late or not at all.
     */
    bets: bigint;
    /**
     * The guard's price the last time, with 14 decimals, and when that was, in Unix seconds.
     */
    price: bigint;
}
