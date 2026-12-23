/**
* Struct: Lot
*/
export interface Lot {
    /**
     * The auction's number on the session.
     */
    auction: bigint;
    /**
     * None while it runs, and if nobody bought.
     */
    buyer: string | null;
    over: boolean;
    price: bigint;
    seller: string;
    title: string;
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
};
