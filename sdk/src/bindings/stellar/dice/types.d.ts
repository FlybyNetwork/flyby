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
     * The owner has not chosen a session yet.
     */
    3: {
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
