import { Asset, PriceData, Save } from './types.js';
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
     * The last price saved in the minute that `timestamp` is in, one of the latest ten. None if
     * nothing was saved in it, or if it is yet to come.
     */
    price(args: {
        asset: Asset;
        timestamp: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<PriceData | null>>;
    assets(options?: MethodOptions): Promise<AssembledTransaction<Array<Asset>>>;
    /**
     * The last price saved in each of the latest ten minutes, newest first, and `records` of them
     * at most. A minute in which nothing was saved is left out.
     */
    prices(args: {
        asset: Asset;
        records: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Array<PriceData> | null>>;
    /**
     * Replaces this contract's code. The address and the prices stay.
     */
    upgrade(args: {
        wasm_hash: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    decimals(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * Takes the prices back from a session that did not answer `close`.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    /**
     * The last price with its exact second, and how low and high it went before it.
     */
    last_save(args: {
        asset: Asset;
    }, options?: MethodOptions): Promise<AssembledTransaction<Save | null>>;
    /**
     * However old it is. The timestamp is the start of the price's minute.
     */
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
        upgrade: (json: string) => AssembledTransaction<void>;
        decimals: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        last_save: (json: string) => AssembledTransaction<Save | null>;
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
        upgrade: (json: string) => AssembledTransaction<void>;
        decimals: (json: string) => AssembledTransaction<number>;
        rollback: (json: string) => AssembledTransaction<void>;
        last_save: (json: string) => AssembledTransaction<Save | null>;
        lastprice: (json: string) => AssembledTransaction<PriceData | null>;
        resolution: (json: string) => AssembledTransaction<number>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
