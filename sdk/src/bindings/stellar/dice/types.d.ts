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
    best: number;
    user: string;
}
/**
 * Everything a player banked, and the largest pot they banked at once.
 */
export interface Score {
    best: number;
    total: bigint;
}
