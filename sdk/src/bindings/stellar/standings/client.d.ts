import { Winner } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Hands the room to a session.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Asks the session to bring the room home.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * Takes the room back from a session that did not answer `close`.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    /**
     * The best players, best first, as the session last committed them.
     */
    standings(options?: MethodOptions): Promise<AssembledTransaction<Result<Array<Winner>, Error>>>;
    /**
     * The rule that Stellar holds a session to: 20 players at most, best first, and no place has a lower score than before.
     * A player's own score only rises, and full standings let in only who has more than the last.
     */
    flyby_check(args: {
        key: Uint8Array;
        old: Uint8Array;
        new: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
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
        host: string | Address;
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
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        close: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        standings: (json: string) => AssembledTransaction<Result<Winner[], Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        close: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        standings: (json: string) => AssembledTransaction<Result<Winner[], Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
