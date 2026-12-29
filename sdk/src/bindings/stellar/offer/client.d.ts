import { Prices, Offer } from './types.js';
import { AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    lend(args: {
        to: string | Address;
        operator: number;
        engine_app: Uint8Array;
        player: Uint8Array;
        floor: Prices;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    trade(args: {
        buyer: string | Address;
        buy_token_amount: bigint;
        min_sell_token_amount: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    create(args: {
        seller: string | Address;
        sell_token: string | Address;
        buy_token: string | Address;
        sell_price: number;
        buy_price: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    withdraw(args: {
        token: string | Address;
        amount: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    get_offer(options?: MethodOptions): Promise<AssembledTransaction<Offer>>;
    updt_price(args: {
        sell_price: number;
        buy_price: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    flyby_undelegate(args: {
        key: Uint8Array;
        state: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    request_undelegation(options?: MethodOptions): Promise<AssembledTransaction<number>>;
}
export declare class Client extends ContractClient {
    readonly options: ContractClientOptions;
    constructor(options: ContractClientOptions);
    static deploy<T = Client>(options: MethodOptions & Omit<ContractClientOptions, 'contractId'> & {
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
        lend: (json: string) => AssembledTransaction<bigint>;
        trade: (json: string) => AssembledTransaction<void>;
        create: (json: string) => AssembledTransaction<void>;
        rollback: (json: string) => AssembledTransaction<void>;
        withdraw: (json: string) => AssembledTransaction<void>;
        get_offer: (json: string) => AssembledTransaction<Offer>;
        updt_price: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<void>;
        request_undelegation: (json: string) => AssembledTransaction<number>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        lend: (json: string) => AssembledTransaction<bigint>;
        trade: (json: string) => AssembledTransaction<void>;
        create: (json: string) => AssembledTransaction<void>;
        rollback: (json: string) => AssembledTransaction<void>;
        withdraw: (json: string) => AssembledTransaction<void>;
        get_offer: (json: string) => AssembledTransaction<Offer>;
        updt_price: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<void>;
        request_undelegation: (json: string) => AssembledTransaction<number>;
    };
}
