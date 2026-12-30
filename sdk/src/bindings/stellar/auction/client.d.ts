import { Lot } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    lot(args: {
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Lot, Error>>>;
    /**
     * How many lots there have been. The next one gets this number.
     */
    lots(options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Puts something up for sale and returns its number. Bids from
     * `least` to `top` are taken for `time_ms` milliseconds.
     */
    open(args: {
        seller: string | Address;
        title: string;
        least: bigint;
        top: bigint;
        time_ms: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Up to twenty lots, starting from `from`.
     */
    page(args: {
        from: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Array<Lot>, Error>>>;
    /**
     * Calls the auction off. Nobody buys, and bidders get their money back, but for what false bids cost.
     */
    cancel(args: {
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Gives a lot back to its seller once its operator is closed and the hub's wait after `cancel` is over.
     * Bidders take their money out at the hub. A seller who may have been paid for it gets nothing back here.
     */
    rollback(args: {
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The rule that Stellar holds a session to: a buyer pays no less than the lot's `least` and no more than its `top`. Every
     * honest end passes, as there is no other way home for a lot.
     */
    flyby_check(args: {
        key: Uint8Array;
        old: Uint8Array;
        new: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Chooses where auctions go. Whoever runs the session decides what becomes of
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
        lot: (json: string) => AssembledTransaction<Result<Lot, Error>>;
        lots: (json: string) => AssembledTransaction<bigint>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        page: (json: string) => AssembledTransaction<Result<Lot[], Error>>;
        cancel: (json: string) => AssembledTransaction<Result<number, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        lot: (json: string) => AssembledTransaction<Result<Lot, Error>>;
        lots: (json: string) => AssembledTransaction<bigint>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        page: (json: string) => AssembledTransaction<Result<Lot[], Error>>;
        cancel: (json: string) => AssembledTransaction<Result<number, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
