import { Stream } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Ends a stream early. Pay builds up until the session acts on this. What was
     * earned by then is paid out, and the rest comes back.
     */
    end(args: {
        payer: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Lets `to` earn on the session for `time` seconds, and returns the number
     * that the stream has among its payer's. The money is added there.
     */
    open(args: {
        payer: string | Address;
        to: string | Address;
        per_second: bigint;
        time: bigint;
        from: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    stream(args: {
        payer: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Stream, Error>>>;
    /**
     * How many streams a payer has opened. The next one gets this number.
     */
    streams(args: {
        payer: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Ends a stream whose session did not answer `end`. This moves no money: the worker keeps what was paid out,
     * and only the session can send the worker and the payer what is still theirs, and only once.
     */
    rollback(args: {
        payer: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The rule that Stellar holds a session to: a stream never pays faster than its payer signed.
     */
    flyby_check(args: {
        key: Uint8Array;
        old: Uint8Array;
        new: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Chooses where streams go. Whoever runs the session decides what becomes of
     * them there, so this is not up to the user.
     */
    set_session(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    flyby_undelegate(args: {
        key: Uint8Array;
        state: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
}
export declare class Client extends ContractClient {
    readonly options: ContractClientOptions;
    constructor(options: ContractClientOptions);
    static deploy<T = Client>(args: {
        hub: string | Address;
        owner: string | Address;
    }, options: MethodOptions & Omit<ContractClientOptions, 'contractId'> & {
        salt?: Uint8Array;
        address?: string;
    } & ({
        wasmHash: Uint8Array | string;
        format?: "hex" | "base64";
        externalRef?: never;
    } | {
        externalRef: ExternalExecutableRef;
        wasmHash?: never;
        format?: never;
    })): Promise<AssembledTransaction<T>>;
    readonly fromJson: {
        end: (json: string) => AssembledTransaction<Result<number, Error>>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        stream: (json: string) => AssembledTransaction<Result<Stream, Error>>;
        streams: (json: string) => AssembledTransaction<bigint>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        end: (json: string) => AssembledTransaction<Result<number, Error>>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        stream: (json: string) => AssembledTransaction<Result<Stream, Error>>;
        streams: (json: string) => AssembledTransaction<bigint>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
