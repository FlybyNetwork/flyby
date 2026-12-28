import { Look, Source } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
export interface Client {
    /**
     * The same, with what each source said and why it was left out.
     */
    look(args: {
        asset: string;
    }, options?: MethodOptions): Promise<AssembledTransaction<Look>>;
    /**
     * What one of the asset is worth in dollars: the median of the other oracles that agree. Ours
     * can stop it, and never set or move it. A source that uses up the call's budget makes it fail.
     */
    median(args: {
        asset: string;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    decimals(options?: MethodOptions): Promise<AssembledTransaction<number>>;
}
export declare class Client extends ContractClient {
    readonly options: ContractClientOptions;
    constructor(options: ContractClientOptions);
    static deploy<T = Client>(args: {
        sources: Array<Source>;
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
        look: (json: string) => AssembledTransaction<Look>;
        median: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        decimals: (json: string) => AssembledTransaction<number>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        look: (json: string) => AssembledTransaction<Look>;
        median: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        decimals: (json: string) => AssembledTransaction<number>;
    };
}
