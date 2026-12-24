import { Asset, PriceData } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    base(options?: MethodOptions): Promise<AssembledTransaction<Asset>>;
    /**
     * Hands the prices to a session.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Asks the session to bring the prices home.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * Only the last price is kept, so there is none for a time before it, long after it, or yet to come.
     */
    price(args: {
        asset: Asset;
        timestamp: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<PriceData | null>>;
    assets(options?: MethodOptions): Promise<AssembledTransaction<Array<Asset>>>;
    /**
     * Only the last price is kept, however many `records` are asked for.
     */
    prices(args: {
        asset: Asset;
        records: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Array<PriceData> | null>>;
    decimals(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * Takes the prices back from a session that did not answer `close`.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    lastprice(args: {
        asset: Asset;
    }, options?: MethodOptions): Promise<AssembledTransaction<PriceData | null>>;
    resolution(options?: MethodOptions): Promise<AssembledTransaction<number>>;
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
        assets: Array<string>;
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
        base: (json: string) => AssembledTransaction<Asset>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        close: (json: string) => AssembledTransaction<number>;
        price: (json: string) => AssembledTransaction<PriceData | null>;
        assets: (json: string) => AssembledTransaction<Asset[]>;
        prices: (json: string) => AssembledTransaction<PriceData[] | null>;
        decimals: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        lastprice: (json: string) => AssembledTransaction<PriceData | null>;
        resolution: (json: string) => AssembledTransaction<number>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        base: (json: string) => AssembledTransaction<Asset>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        close: (json: string) => AssembledTransaction<number>;
        price: (json: string) => AssembledTransaction<PriceData | null>;
        assets: (json: string) => AssembledTransaction<Asset[]>;
        prices: (json: string) => AssembledTransaction<PriceData[] | null>;
        decimals: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        lastprice: (json: string) => AssembledTransaction<PriceData | null>;
        resolution: (json: string) => AssembledTransaction<number>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
