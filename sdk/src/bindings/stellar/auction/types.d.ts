/**
* Struct: Lot
*/
export interface Lot {
    /**
     * The auction's number on that session.
     */
    auction: bigint;
    /**
     * None while it runs, and if nobody bought.
     */
    buyer: string | null;
    /**
     * What the seller also got, of bids that couldn't be opened.
     */
    kept: bigint;
    /**
     * The least a bid can be. A tenth of it is lost with one that can't be opened.
     */
    least: bigint;
    /**
     * Whose session it went to. Another one uses the same numbers for its own.
     */
    operator: number;
    over: boolean;
    price: bigint;
    seller: string;
    title: string;
    /**
     * The most a bid can be, and what every bidder puts down.
     */
    top: bigint;
}
/**
 * Error Enum: Error
 */
export declare const Error: {
    1: {
        message: string;
    };
    /**
     * The owner has not chosen a session yet.
     */
    2: {
        message: string;
    };
    3: {
        message: string;
    };
    4: {
        message: string;
    };
    5: {
        message: string;
    };
    6: {
        message: string;
    };
    /**
     * The price is more than the seller signed as the most, or nothing at all.
     */
    7: {
        message: string;
    };
};
