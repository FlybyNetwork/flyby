import { Count } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Hands the coin to a session. The hub refuses one that is away already.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Asks the session to bring the coin home.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * How many landed so far, once one has.
     */
    count(options?: MethodOptions): Promise<AssembledTransaction<Result<Count | null, Error>>>;
    /**
     * Takes the coin back from a session that did not answer `close`.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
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
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        count: (json: string) => AssembledTransaction<Result<Count | null, Error>>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        count: (json: string) => AssembledTransaction<Result<Count | null, Error>>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
