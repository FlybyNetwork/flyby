import { Held, Pool, Commit, ActionCall, Signature, Record, Operator, SignerChange, ContractEvent } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address, xdr } from '@stellar/stellar-sdk';
export interface Client {
    url(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<string | null>>;
    held(args: {
        operator: number;
        app: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Held>>;
    /**
     * Total paid to `to` on behalf of `player` through this operator so far.
     */
    paid(args: {
        operator: number;
        token: string | Address;
        player: Uint8Array;
        to: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    pool(args: {
        operator: number;
        token: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Pool>>;
    /**
     * Applies commits of `app`'s records, then runs the actions that have not
     * run yet. The commits land together or not at all. A failed action is
     * reported in an event, does not undo them, and has had its turn.
     *
     * Actions may come without commits, but only from an operator that holds
     * a record of `app`: that is what lets it speak for the app.
     *
     * Only the operator's owner may send it: a stranger could send the same
     * bundle with too few resources and make its actions fail.
     */
    commit(args: {
        operator: number;
        app: string | Address;
        commits: Array<Commit>;
        actions: Array<ActionCall>;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    record(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Record | null>>;
    /**
     * Credits `amount` to `player`, any address on the session engine.
     */
    deposit(args: {
        from: string | Address;
        operator: number;
        token: string | Address;
        player: Uint8Array;
        amount: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    set_cap(args: {
        operator: number;
        token: string | Address;
        cap: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Says where the operator's session answers, so that whoever finds one of its
     * records here can reach it.
     */
    set_url(args: {
        operator: number;
        url: string;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Pays `to` whatever part of `total` it has not had yet.
     * Anyone may send it: the signatures fix who is paid and how much.
     */
    cash_out(args: {
        operator: number;
        token: string | Address;
        player: Uint8Array;
        to: string | Address;
        total: bigint;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    delegate(args: {
        app: string | Address;
        key: Uint8Array;
        state: Uint8Array;
        operator: number;
        engine_app: Uint8Array;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    operator(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Operator, Error>>>;
    rollback(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Uint8Array, Error>>>;
    signer_change(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<SignerChange | null>>;
    /**
     * Puts the announced signers in place of the present ones, within a week of the
     * announcement. Every new one signs, not only the threshold, so a mistyped or lost
     * key cannot get in unseen. Anyone may send it.
     */
    accept_signers(args: {
        operator: number;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Announces new signers, who can take over a day later with `accept_signers`.
     * It needs all that a commit needs, so nobody gains a way to the money: the
     * owner, and the threshold of the present signers with the operator's own first.
     *
     * Until then the present signers stay, and what they signed can still be sent.
     * Another change replaces this one, and one to the present signers cancels it.
     */
    change_signers(args: {
        operator: number;
        signers: Array<Uint8Array>;
        threshold: number;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * The first signer is the operator itself: nothing is taken without it. The
     * others are its council. `threshold` counts all of them. An operator could show
     * its members different histories and have each signed by some, so any two sets
     * of signers must share two members, or be everyone.
     */
    register_operator(args: {
        owner: string | Address;
        signers: Array<Uint8Array>;
        threshold: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    request_undelegation(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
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
        url: (json: string) => AssembledTransaction<string | null>;
        held: (json: string) => AssembledTransaction<Held>;
        paid: (json: string) => AssembledTransaction<bigint>;
        pool: (json: string) => AssembledTransaction<Pool>;
        commit: (json: string) => AssembledTransaction<Result<null, Error>>;
        record: (json: string) => AssembledTransaction<Record | null>;
        deposit: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        set_cap: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_url: (json: string) => AssembledTransaction<Result<null, Error>>;
        cash_out: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        operator: (json: string) => AssembledTransaction<Result<Operator, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<Uint8Array<ArrayBufferLike>, Error>>;
        signer_change: (json: string) => AssembledTransaction<SignerChange | null>;
        accept_signers: (json: string) => AssembledTransaction<Result<null, Error>>;
        change_signers: (json: string) => AssembledTransaction<Result<number, Error>>;
        register_operator: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<Result<number, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        url: (json: string) => AssembledTransaction<string | null>;
        held: (json: string) => AssembledTransaction<Held>;
        paid: (json: string) => AssembledTransaction<bigint>;
        pool: (json: string) => AssembledTransaction<Pool>;
        commit: (json: string) => AssembledTransaction<Result<null, Error>>;
        record: (json: string) => AssembledTransaction<Record | null>;
        deposit: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        set_cap: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_url: (json: string) => AssembledTransaction<Result<null, Error>>;
        cash_out: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        operator: (json: string) => AssembledTransaction<Result<Operator, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<Uint8Array<ArrayBufferLike>, Error>>;
        signer_change: (json: string) => AssembledTransaction<SignerChange | null>;
        accept_signers: (json: string) => AssembledTransaction<Result<null, Error>>;
        change_signers: (json: string) => AssembledTransaction<Result<number, Error>>;
        register_operator: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<Result<number, Error>>;
    };
    /**
     * Parse a raw contract event (topics + data) into a typed {@link ContractEvent}.
     */
    parseEvent(topics: xdr.ScVal[] | string[], data: xdr.ScVal | string): ContractEvent | undefined;
    /**
     * Build a topics filter row for the "ActionRan" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    actionRanEventFilter(topicValues?: {
        operator?: number;
        app?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "CashedOut" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    cashedOutEventFilter(topicValues?: {
        operator?: number;
        token?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "Committed" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    committedEventFilter(topicValues?: {
        operator?: number;
        app?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "Delegated" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    delegatedEventFilter(topicValues?: {
        operator?: number;
        app?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "Deposited" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    depositedEventFilter(topicValues?: {
        operator?: number;
        token?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "RolledBack" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    rolledBackEventFilter(topicValues?: {
        operator?: number;
        app?: string | Address;
    }): string[];
    /**
     * Build a topics filter row for the "SignersChanged" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    signersChangedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "SignersChanging" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    signersChangingEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "OperatorRegistered" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    operatorRegisteredEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "UndelegationRequested" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    undelegationRequestedEventFilter(topicValues?: {
        operator?: number;
        app?: string | Address;
    }): string[];
}
