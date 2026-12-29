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
};
/**
 * Struct: Stream
 */
export interface Stream {
    /**
     * Whether the session said an amount that these terms don't allow. It comes home all the same: refusing it would
     * also keep back the other streams of the same commit.
     */
    broke: boolean;
    /**
     * All that was earned. None while it runs, and if the session never said an amount.
     */
    earned: bigint | null;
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
    payer: string;
    per_second: bigint;
    /**
     * The stream's number on that session.
     */
    session: bigint;
    /**
     * The seconds it runs, once money is put in on the session.
     */
    time: bigint;
    /**
     * Who earns.
     */
    to: string;
}
