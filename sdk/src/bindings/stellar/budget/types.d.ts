/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
    /**
     * The contract's owner has not chosen a session yet.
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
    /**
     * The session's contract holds the money, so it cannot be paid with it.
     */
    6: {
        message: string;
    };
    7: {
        message: string;
    };
    /**
     * More was spent than the owner signed for, or somebody else was paid.
     */
    8: {
        message: string;
    };
    /**
     * None, too many, or two with the same key.
     */
    9: {
        message: string;
    };
};
/**
 * Struct: Budget
 */
export interface Budget {
    /**
     * The only one who adds money on the session. The first starts the time.
     */
    from: Uint8Array;
    /**
     * When these terms were signed, by the ledger's clock.
     */
    opened: bigint;
    /**
     * Whose session it went to. Another one uses the same numbers for its own.
     */
    operator: number;
    over: boolean;
    owner: string;
    programs: Array<Program>;
    /**
     * The budget's number on that session.
     */
    session: bigint;
    /**
     * None while it runs, and if the session never said an amount that these terms allow.
     */
    spent: bigint | null;
    /**
     * The seconds it runs, once money is put in on the session.
     */
    time: bigint;
    /**
     * The most that can be put in, and so the most that all programs can spend together.
     */
    total: bigint;
}
/**
 * One that spends a budget on the session.
 */
export interface Program {
    /**
     * Its key.
     */
    agent: Uint8Array;
    /**
     * The most it can spend at once. That much comes back over a minute.
     */
    per_minute: bigint;
    /**
     * The only one that it can pay.
     */
    to: Uint8Array;
}
