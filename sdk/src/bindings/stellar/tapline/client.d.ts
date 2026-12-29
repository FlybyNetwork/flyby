import { Totals, ContractEvent } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address, xdr } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Hands the record to a market on a session. The hub refuses one that is away already.
     */
    open(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Asks the session to bring the record home.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<number>>;
    /**
     * The last that kept every rule. Nothing before the first time. Sent as a transaction, this keeps the contract
     * for 30 more days.
     */
    totals(options?: MethodOptions): Promise<AssembledTransaction<Totals | null>>;
    /**
     * Takes the record back from a session that did not answer `close`. If the hub has less or a price is too far off, the totals from before stay.
     */
    rollback(options?: MethodOptions): Promise<AssembledTransaction<void>>;
    /**
     * The rules that Stellar holds a session to, as an honest one never breaks them. The price is not among them, as the market
     * moves and the other oracles may fail, nor what the hub has, as somebody who took theirs out can be paid before the
     * totals get here. Either could keep the record from coming home.
     */
    flyby_check(args: {
        key: Uint8Array;
        old: Uint8Array;
        new: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The market's totals, right after they were committed. An error here is a refusal: the hub's `ActionRan` event
     * says so, and `totals` stays as it was.
     */
    flyby_action(args: {
        app: string | Address;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The hub asked `flyby_check` before. If the hub has less or a price is too far off, the record comes home and the totals from before stay.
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
        dollar: string | Address;
        asset: string;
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
        totals: (json: string) => AssembledTransaction<Totals | null>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        open: (json: string) => AssembledTransaction<bigint>;
        close: (json: string) => AssembledTransaction<number>;
        totals: (json: string) => AssembledTransaction<Totals | null>;
        rollback: (json: string) => AssembledTransaction<void>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /**
     * Parse a raw contract event (topics + data) into a typed {@link ContractEvent}.
     */
    parseEvent(topics: xdr.ScVal[] | string[], data: xdr.ScVal | string): ContractEvent | undefined;
    /**
     * Build a topics filter row for the "Accepted" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    acceptedEventFilter(): string[];
}
