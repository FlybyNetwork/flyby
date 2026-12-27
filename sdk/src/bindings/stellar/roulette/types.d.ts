/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
};
/**
 * Struct: Table
 */
export interface Table {
    /**
     * The latest numbers, newest first.
     */
    numbers: Array<number>;
    paid: bigint;
    /**
     * The last of them: its round, what was bet on it, and what it paid.
     */
    round: bigint;
    /**
     * Spins that someone had bet on, since the table was made.
     */
    spins: bigint;
    staked: bigint;
}
