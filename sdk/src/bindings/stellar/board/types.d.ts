/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
    /**
     * A round that was played can't be taken back.
     */
    2: {
        message: string;
    };
};
/**
 * How many rounds each side won, and how many nobody did. This is what Stellar keeps.
 */
export interface Rounds {
    blue: number;
    even: number;
    red: number;
}
