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
     * All that was earned. None while it runs, and if the session never said.
     */
    earned: bigint | null;
    /**
     * The second it ends, in Unix time.
     */
    ends: bigint;
    over: boolean;
    payer: string;
    per_second: bigint;
    /**
     * The stream's number on the session.
     */
    session: bigint;
    /**
     * Who earns.
     */
    to: string;
}
