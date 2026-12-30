/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
    /**
     * There are fewer spins than before, or a newer round without one more, or the last round is an older one or not as it was.
     */
    2: {
        message: string;
    };
};
/**
 * Struct: Table
 */
export interface Table {
    /**
     * What the bank had after the last ball, as the session says. Of a table that came home, when it left the session.
     */
    bank: bigint;
    /**
     * The SHA-256 of the request and the answer behind the newest round, as `digest` in the session's contract makes it.
     */
    digest: Uint8Array;
    /**
     * The latest numbers, newest first.
     */
    numbers: Array<number>;
    /**
     * What players had won until then and not collected yet.
     */
    owed: bigint;
    paid: bigint;
    /**
     * The last of them: its round, what was bet on it, and what it paid.
     */
    round: bigint;
    /**
     * Spins that someone had bet on and whose ball landed while the table was on a session, since it was made.
     */
    spins: bigint;
    staked: bigint;
}
