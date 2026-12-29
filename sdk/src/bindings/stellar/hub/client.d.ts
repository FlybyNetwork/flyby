import { Held, Pool, Limit, Commit, ActionCall, Signature, Place, Pause, Record, Account, Note, Operator, Standing, TokenResults, SignerChange, ContractEvent } from './types.js';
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
     * Closes a silent operator for good. It takes in nothing more and posts no results, and
     * `leave` works. Records come home by `rollback`, as ever.
     */
    close(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Pays a player of a closed operator all that the hub counts for them. `key` is their
     * session key, which signed a `Leave`. Anyone may send it.
     */
    leave(args: {
        operator: number;
        token: string | Address;
        key: Uint8Array;
        to: string | Address;
        signature: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Nothing if payouts of this token have no limit.
     */
    limit(args: {
        operator: number;
        token: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Limit | null>>;
    /**
     * Stops deposits and payouts for that many ledgers from now, or for longer if they
     * are stopped already. Nothing ends it early, as a thief may have the owner's key too.
     * After it they are open for at least as long as they were stopped.
     */
    pause(args: {
        operator: number;
        ledgers: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Applies commits of `app`'s records, then runs the actions that have not
     * run yet. The commits land together or not at all, so one that its app
     * refuses stops the others and the actions. A failed action is reported in
     * an event, does not undo them, and has had its turn.
     *
     * None once the operator is closed, as whoever left can have paid for it with money that
     * they took along. The app takes its records back then.
     *
     * Actions may come without commits, but only from an operator that holds
     * a record of `app`: that is what lets it speak for the app.
     *
     * Only the operator's `sender` may send it: a stranger could send the same
     * bundle with too few resources and make its actions fail.
     */
    commit(args: {
        operator: number;
        app: string | Address;
        commits: Array<Commit>;
        actions: Array<ActionCall>;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The operator's last arrival, from which `arrivals` goes back.
     */
    newest(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Place | null>>;
    /**
     * The last pause, also when it is over.
     */
    paused(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Pause | null>>;
    record(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Record | null>>;
    /**
     * Who may send commits: the owner, until it names another.
     */
    sender(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<string, Error>>>;
    /**
     * What the hub counts for `player`.
     */
    account(args: {
        operator: number;
        token: string | Address;
        player: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Account>>;
    /**
     * Whether the app has to allow each commit of this record.
     */
    checked(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<boolean>>;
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
     * What this arrival and up to `most` in all brought, the newest first. `before` of the
     * last one says where to go on.
     */
    arrivals(args: {
        operator: number;
        from: Place;
        most: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Array<Note>>>;
    /**
     * Pays `to` whatever part of `total` it has not had yet, or as much of that as the
     * operator's limit leaves for today, if the hub counts as much for `player`. The same
     * signatures then bring the rest later. If the player won it, the results have to be
     * posted first. It also works once the operator is closed, for what a session contract
     * holds: that has no key to leave with, and the hub can't tell it from a player. So by
     * then an operator has to go by the last results, and not by its session.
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
    /**
     * Pays a Stellar address all that the hub counts for it with a closed operator, like
     * earned pay that was not collected. It can go nowhere else, so anyone may send it.
     */
    leave_to(args: {
        operator: number;
        token: string | Address;
        to: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    operator(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Operator, Error>>>;
    rollback(args: {
        app: string | Address;
        key: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Uint8Array, Error>>>;
    standing(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Standing>>;
    /**
     * Sets the most of a token that is paid out in a day. A lower one counts at once and a
     * higher one a day later. A tenth of what the pool held that day can always go.
     */
    set_limit(args: {
        operator: number;
        token: string | Address;
        most: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    next_owner(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<string | null>>;
    /**
     * Names the account that may send commits, so that the owner's key can be kept elsewhere.
     */
    set_sender(args: {
        operator: number;
        sender: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Whether an app took this delegation back without its operator, so that no commit brought it home.
     */
    taken_back(args: {
        operator: number;
        delegation: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<boolean>>;
    /**
     * Nothing if apps have no limit.
     */
    app_records(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<number | null>>;
    /**
     * Offers the operator to a new owner, who takes it with `accept_owner`. Another offer
     * replaces this one, and one to the present owner calls it off.
     */
    offer_owner(args: {
        operator: number;
        to: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Whoever sent the commits goes on until the new owner names another with `set_sender`.
     */
    accept_owner(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Says what players have won or lost, in place of what was said of them before. Those
     * it leaves out keep theirs. With nobody in it, it only says that the operator is there.
     * Nothing else stops a closing. Anyone may send it.
     */
    post_results(args: {
        operator: number;
        number: bigint;
        block: bigint;
        state: Uint8Array | null;
        tokens: Array<TokenResults>;
        signatures: Array<Signature>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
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
     * Asks an operator for a sign of life. Anyone may. Returns the ledger from which
     * `close` works if it posts no results until then.
     */
    request_closing(args: {
        operator: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Sets how many records each app may bring in a day. Each costs the operator at least
     * one commit to give back.
     */
    set_app_records(args: {
        operator: number;
        most: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The same, but the app's `flyby_check` has to allow each commit and the release.
     */
    delegate_checked(args: {
        app: string | Address;
        key: Uint8Array;
        state: Uint8Array;
        operator: number;
        engine_app: Uint8Array;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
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
        close: (json: string) => AssembledTransaction<Result<null, Error>>;
        leave: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        limit: (json: string) => AssembledTransaction<Limit | null>;
        pause: (json: string) => AssembledTransaction<Result<number, Error>>;
        commit: (json: string) => AssembledTransaction<Result<null, Error>>;
        newest: (json: string) => AssembledTransaction<Place | null>;
        paused: (json: string) => AssembledTransaction<Pause | null>;
        record: (json: string) => AssembledTransaction<Record | null>;
        sender: (json: string) => AssembledTransaction<Result<string, Error>>;
        account: (json: string) => AssembledTransaction<Account>;
        checked: (json: string) => AssembledTransaction<boolean>;
        deposit: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        set_cap: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_url: (json: string) => AssembledTransaction<Result<null, Error>>;
        arrivals: (json: string) => AssembledTransaction<Note[]>;
        cash_out: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        leave_to: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        operator: (json: string) => AssembledTransaction<Result<Operator, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<Uint8Array<ArrayBufferLike>, Error>>;
        standing: (json: string) => AssembledTransaction<Standing>;
        set_limit: (json: string) => AssembledTransaction<Result<number, Error>>;
        next_owner: (json: string) => AssembledTransaction<string | null>;
        set_sender: (json: string) => AssembledTransaction<Result<null, Error>>;
        taken_back: (json: string) => AssembledTransaction<boolean>;
        app_records: (json: string) => AssembledTransaction<number | null>;
        offer_owner: (json: string) => AssembledTransaction<Result<null, Error>>;
        accept_owner: (json: string) => AssembledTransaction<Result<null, Error>>;
        post_results: (json: string) => AssembledTransaction<Result<null, Error>>;
        signer_change: (json: string) => AssembledTransaction<SignerChange | null>;
        accept_signers: (json: string) => AssembledTransaction<Result<null, Error>>;
        change_signers: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_closing: (json: string) => AssembledTransaction<Result<number, Error>>;
        set_app_records: (json: string) => AssembledTransaction<Result<null, Error>>;
        delegate_checked: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        register_operator: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<Result<number, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        url: (json: string) => AssembledTransaction<string | null>;
        held: (json: string) => AssembledTransaction<Held>;
        paid: (json: string) => AssembledTransaction<bigint>;
        pool: (json: string) => AssembledTransaction<Pool>;
        close: (json: string) => AssembledTransaction<Result<null, Error>>;
        leave: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        limit: (json: string) => AssembledTransaction<Limit | null>;
        pause: (json: string) => AssembledTransaction<Result<number, Error>>;
        commit: (json: string) => AssembledTransaction<Result<null, Error>>;
        newest: (json: string) => AssembledTransaction<Place | null>;
        paused: (json: string) => AssembledTransaction<Pause | null>;
        record: (json: string) => AssembledTransaction<Record | null>;
        sender: (json: string) => AssembledTransaction<Result<string, Error>>;
        account: (json: string) => AssembledTransaction<Account>;
        checked: (json: string) => AssembledTransaction<boolean>;
        deposit: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        set_cap: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_url: (json: string) => AssembledTransaction<Result<null, Error>>;
        arrivals: (json: string) => AssembledTransaction<Note[]>;
        cash_out: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        leave_to: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        operator: (json: string) => AssembledTransaction<Result<Operator, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<Uint8Array<ArrayBufferLike>, Error>>;
        standing: (json: string) => AssembledTransaction<Standing>;
        set_limit: (json: string) => AssembledTransaction<Result<number, Error>>;
        next_owner: (json: string) => AssembledTransaction<string | null>;
        set_sender: (json: string) => AssembledTransaction<Result<null, Error>>;
        taken_back: (json: string) => AssembledTransaction<boolean>;
        app_records: (json: string) => AssembledTransaction<number | null>;
        offer_owner: (json: string) => AssembledTransaction<Result<null, Error>>;
        accept_owner: (json: string) => AssembledTransaction<Result<null, Error>>;
        post_results: (json: string) => AssembledTransaction<Result<null, Error>>;
        signer_change: (json: string) => AssembledTransaction<SignerChange | null>;
        accept_signers: (json: string) => AssembledTransaction<Result<null, Error>>;
        change_signers: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_closing: (json: string) => AssembledTransaction<Result<number, Error>>;
        set_app_records: (json: string) => AssembledTransaction<Result<null, Error>>;
        delegate_checked: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        register_operator: (json: string) => AssembledTransaction<Result<number, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<Result<number, Error>>;
    };
    /**
     * Parse a raw contract event (topics + data) into a typed {@link ContractEvent}.
     */
    parseEvent(topics: xdr.ScVal[] | string[], data: xdr.ScVal | string): ContractEvent | undefined;
    /**
     * Build a topics filter row for the "LimitSet" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    limitSetEventFilter(topicValues?: {
        operator?: number;
        token?: string | Address;
    }): string[];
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
     * Build a topics filter row for the "PlayerLeft" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    playerLeftEventFilter(topicValues?: {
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
     * Build a topics filter row for the "OwnerChanged" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    ownerChangedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "OwnerOffered" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    ownerOfferedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "PayoutsPaused" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    payoutsPausedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "ResultsPosted" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    resultsPostedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "SenderChanged" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    senderChangedEventFilter(topicValues?: {
        operator?: number;
    }): string[];
    /**
     * Build a topics filter row for the "OperatorClosed" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    operatorClosedEventFilter(topicValues?: {
        operator?: number;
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
     * Build a topics filter row for the "ClosingRequested" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    closingRequestedEventFilter(topicValues?: {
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
