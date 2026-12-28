import { Round, Market } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Hands the market to a session. The hub refuses one that is away already.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Asks the session to bring the market home.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * How a round ended, if it is among the latest: for a contract that pays by it.
     */
    round(args: {
        number: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Round | null, Error>>>;
    /**
     * The market as it last wrote it, and nothing before the first round.
     */
    market(options?: MethodOptions): Promise<AssembledTransaction<Result<Market | null, Error>>>;
    /**
     * Takes the market back from a session that did not answer `close`.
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
        round: (json: string) => AssembledTransaction<Result<Round | null, Error>>;
        market: (json: string) => AssembledTransaction<Result<Market | null, Error>>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        round: (json: string) => AssembledTransaction<Result<Round | null, Error>>;
        market: (json: string) => AssembledTransaction<Result<Market | null, Error>>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
