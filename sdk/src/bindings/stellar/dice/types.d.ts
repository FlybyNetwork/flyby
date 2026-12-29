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
    3: {
        message: string;
    };
    /**
     * Another account has the user's place.
     */
    4: {
        message: string;
    };
    /**
     * A score or a best round is less than before.
     */
    5: {
        message: string;
    };
};
/**
 * Struct: Place
 */
export interface Place {
    /**
     * The account that the user has put it under, if any.
     */
    account: string | null;
    best: number;
    user: string;
}
/**
 * Everything a player banked, and the most they banked in one round.
 */
export interface Score {
    best: number;
    total: bigint;
}
