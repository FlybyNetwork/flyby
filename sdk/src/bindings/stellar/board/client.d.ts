import { Rounds } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Lends the board to a session. Only the owner may, as whoever runs the session decides who wins.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Asks the session to give the board back.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * As the session last committed them, or as they came home.
     */
    rounds(options?: MethodOptions): Promise<AssembledTransaction<Result<Rounds, Error>>>;
    /**
     * Takes it back from a session that didn't answer `close`.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Stellar refuses a commit that takes a round away.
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
        rounds: (json: string) => AssembledTransaction<Result<Rounds, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        rounds: (json: string) => AssembledTransaction<Result<Rounds, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
