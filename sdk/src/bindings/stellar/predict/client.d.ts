import { Market } from './types.js';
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
     * The last that kept every rule, and nothing before the first bet ended.
     */
    market(options?: MethodOptions): Promise<AssembledTransaction<Market | null>>;
    /**
     * Takes the market back from a session that did not answer `close`. If it breaks a rule, the one from before stays.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    /**
     * The market, right after it was committed. An error here is a refusal: the hub's `ActionRan` event says so, and `market`
     * stays as it was.
     */
    flyby_action(args: {
        app: string | Address;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The market comes home whatever it says. If it breaks a rule, the one from before stays.
     */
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
        guard: string | Address | null;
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
        market: (json: string) => AssembledTransaction<Market | null>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        market: (json: string) => AssembledTransaction<Market | null>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
