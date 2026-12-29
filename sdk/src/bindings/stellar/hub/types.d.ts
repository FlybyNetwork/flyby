/**
* What an operator holds of one app.
*/
export interface Held {
    /**
     * The number of the last action that ran.
     */
    action: bigint;
    records: number;
}
/**
 * Struct: Note
 */
export interface Note {
    /**
     * The arrival before this one, whoever brought it. Its number is 0 if there was none.
     */
    before: Place;
    brought: Arrival;
    number: bigint;
}
/**
 * One operator's holding of one token.
 */
export interface Pool {
    /**
     * Most it may hold. Zero, the default, refuses deposits.
     */
    cap: bigint;
    deposited: bigint;
    paid: bigint;
}
/**
 * Error Enum: Error
 */
export declare const Error: {
    1: {
        message: string;
    };
    2: {
        message: string;
    };
    3: {
        message: string;
    };
    4: {
        message: string;
    };
    5: {
        message: string;
    };
    6: {
        message: string;
    };
    7: {
        message: string;
    };
    8: {
        message: string;
    };
    9: {
        message: string;
    };
    10: {
        message: string;
    };
    11: {
        message: string;
    };
    12: {
        message: string;
    };
    13: {
        message: string;
    };
    14: {
        message: string;
    };
    15: {
        message: string;
    };
    16: {
        message: string;
    };
    17: {
        message: string;
    };
    20: {
        message: string;
    };
    21: {
        message: string;
    };
    22: {
        message: string;
    };
    23: {
        message: string;
    };
    30: {
        message: string;
    };
    31: {
        message: string;
    };
    32: {
        message: string;
    };
    33: {
        message: string;
    };
    34: {
        message: string;
    };
    35: {
        message: string;
    };
    /**
     * The app's `flyby_check` did not allow a commit.
     */
    40: {
        message: string;
    };
};
/**
 * Most of a token that an operator pays out in a day.
 */
export interface Limit {
    /**
     * The first ledger of the day that is counted, and all that was paid before it.
     */
    day: number;
    most: bigint;
    /**
     * What takes its place, and from which ledger.
     */
    next: bigint;
    next_from: number;
    paid_before: bigint;
}
/**
 * No deposits and no payouts from one ledger until before another.
 */
export interface Pause {
    from: number;
    until: number;
}
/**
 * Where the hub keeps what an arrival brought.
 */
export interface Place {
    /**
     * The hash of who brought it.
     */
    by: Uint8Array;
    number: bigint;
}
/**
 * Struct: Commit
 */
export interface Commit {
    /**
     * The record's `commits` until now. A bundle sent again after it landed
     * unseen no longer fits.
     */
    after: bigint;
    delegation: bigint;
    key: Uint8Array;
    /**
     * Higher than `after`. A gap means newer state replaced what had not been
     * sent yet.
     */
    number: bigint;
    /**
     * Give the record back to the app.
     */
    release: boolean;
    state: Uint8Array;
}
/**
 * What the hub counts for one player, of one token with one operator.
 */
export interface Account {
    deposited: bigint;
    paid: bigint;
    /**
     * What they won on the session less what they lost, as last posted.
     */
    result: bigint;
}
/**
 * What an arrival brought. Stellar's servers forget its event after about a week.
 */
export type Arrival = 
/**
 * Token, player and amount.
 */
{
    tag: "Deposit";
    values: readonly [string, Uint8Array, bigint];
} | 
/**
 * App, key, engine app, the SHA-256 of the state, and data. The record itself has the state.
 */
{
    tag: "Record";
    values: readonly [string, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
};
/**
 * Struct: Operator
 */
export interface Operator {
    /**
     * Delegations and deposits so far. They share one gapless sequence, so
     * the session can process them in order and see if it missed one.
     */
    arrivals: bigint;
    owner: string;
    /**
     * Ed25519 keys. A statement needs `threshold` of them.
     */
    signers: Array<Uint8Array>;
    threshold: number;
}
/**
 * Whether an operator still answers.
 */
export interface Standing {
    /**
     * Set once somebody asks: the ledger from which `close` works. Results clear it.
     */
    close_from: number | null;
    closed: boolean;
    /**
     * That of the last results. The next ones have the number after it: with any higher one,
     * whoever stole a key could use up all numbers, and the operator could never answer again.
     */
    number: bigint;
}
/**
 * Event: LimitSet
 */
export interface LimitSetEvent {
    name: "LimitSet";
    data: {
        operator: number;
        token: string;
        most?: bigint;
        /**
         * The ledger from which it counts.
         */
        from?: number;
    };
}
/**
 * Struct: Signature
 */
export interface Signature {
    signature: Uint8Array;
    /**
     * Position in the operator's signer list.
     */
    signer: number;
}
/**
 * Event: ActionRan
 */
export interface ActionRanEvent {
    name: "ActionRan";
    data: {
        operator: number;
        app: string;
        number?: bigint;
        contract?: string;
        ok?: boolean;
    };
}
/**
 * Event: CashedOut
 */
export interface CashedOutEvent {
    name: "CashedOut";
    data: {
        operator: number;
        token: string;
        player?: Uint8Array;
        to?: string;
        /**
         * What was paid now, which a limit can make less than what is due.
         */
        amount?: bigint;
        /**
         * What the operator signed.
         */
        total?: bigint;
    };
}
/**
 * Event: Committed
 */
export interface CommittedEvent {
    name: "Committed";
    data: {
        operator: number;
        app: string;
        key?: Uint8Array;
        delegation?: bigint;
        number?: bigint;
        released?: boolean;
    };
}
/**
 * Event: Delegated
 */
export interface DelegatedEvent {
    name: "Delegated";
    data: {
        operator: number;
        app: string;
        arrival?: bigint;
        engine_app?: Uint8Array;
        key?: Uint8Array;
        state?: Uint8Array;
        data?: Uint8Array;
    };
}
/**
 * Event: Deposited
 */
export interface DepositedEvent {
    name: "Deposited";
    data: {
        operator: number;
        token: string;
        arrival?: bigint;
        player?: Uint8Array;
        from?: string;
        amount?: bigint;
    };
}
/**
 * Struct: ActionCall
 */
export interface ActionCall {
    contract: string;
    data: Uint8Array;
    /**
     * Rises with each action of an app, and may skip. One that is not above
     * the last to run has had its turn, so sending it again does nothing.
     */
    number: bigint;
}
/**
 * Event: PlayerLeft
 */
export interface PlayerLeftEvent {
    name: "PlayerLeft";
    data: {
        operator: number;
        token: string;
        player?: Uint8Array;
        to?: string;
        amount?: bigint;
    };
}
/**
 * Event: RolledBack
 */
export interface RolledBackEvent {
    name: "RolledBack";
    data: {
        operator: number;
        app: string;
        key?: Uint8Array;
        delegation?: bigint;
    };
}
/**
 * Struct: PlayerResult
 */
export interface PlayerResult {
    player: Uint8Array;
    /**
     * All they won so far less all they lost, not the change since the last time.
     */
    result: bigint;
}
/**
 * The last change of an operator's signers.
 */
export interface SignerChange {
    /**
     * The ledger from which they can take over. Nothing once they have.
     */
    from: number | null;
    /**
     * Counts the operator's changes, so that none is signed for twice.
     */
    number: bigint;
    signers: Array<Uint8Array>;
    threshold: number;
}
/**
 * Struct: TokenResults
 */
export interface TokenResults {
    players: Array<PlayerResult>;
    token: string;
}
/**
 * Event: OwnerChanged
 */
export interface OwnerChangedEvent {
    name: "OwnerChanged";
    data: {
        operator: number;
        owner?: string;
    };
}
/**
 * Event: OwnerOffered
 */
export interface OwnerOfferedEvent {
    name: "OwnerOffered";
    data: {
        operator: number;
        to?: string;
    };
}
/**
 * Event: PayoutsPaused
 */
export interface PayoutsPausedEvent {
    name: "PayoutsPaused";
    data: {
        operator: number;
        until?: number;
    };
}
/**
 * Event: ResultsPosted
 */
export interface ResultsPostedEvent {
    name: "ResultsPosted";
    data: {
        operator: number;
        number?: bigint;
        block?: bigint;
        state?: Uint8Array | null;
    };
}
/**
 * Event: SenderChanged
 */
export interface SenderChangedEvent {
    name: "SenderChanged";
    data: {
        operator: number;
        sender?: string;
    };
}
/**
 * Event: OperatorClosed
 */
export interface OperatorClosedEvent {
    name: "OperatorClosed";
    data: {
        operator: number;
    };
}
/**
 * Event: SignersChanged
 */
export interface SignersChangedEvent {
    name: "SignersChanged";
    data: {
        operator: number;
        number?: bigint;
    };
}
/**
 * Event: SignersChanging
 */
export interface SignersChangingEvent {
    name: "SignersChanging";
    data: {
        operator: number;
        number?: bigint;
        signers?: Array<Uint8Array>;
        threshold?: number;
        from?: number;
    };
}
/**
 * Event: ClosingRequested
 */
export interface ClosingRequestedEvent {
    name: "ClosingRequested";
    data: {
        operator: number;
        close_from?: number;
    };
}
/**
 * Event: OperatorRegistered
 */
export interface OperatorRegisteredEvent {
    name: "OperatorRegistered";
    data: {
        operator: number;
        owner?: string;
    };
}
/**
 * Event: UndelegationRequested
 */
export interface UndelegationRequestedEvent {
    name: "UndelegationRequested";
    data: {
        operator: number;
        app: string;
        key?: Uint8Array;
        delegation?: bigint;
        rollback_from?: number;
    };
}
/**
 * Struct: Record
 */
export interface Record {
    /**
     * The number of the last commit received; numbers may be skipped.
     */
    commits: bigint;
    /**
     * Unique per operator; tells this delegation apart from earlier ones of the same key.
     */
    delegation: bigint;
    /**
     * The contract on the session engine that may change this record.
     */
    engine_app: Uint8Array;
    operator: number;
    /**
     * Set once the app asks for its record back: the ledger from which it may
     * take it without the operator.
     */
    rollback_from: number | null;
    /**
     * The last committed state.
     */
    state: Uint8Array;
}
export type ContractEvent = LimitSetEvent | ActionRanEvent | CashedOutEvent | CommittedEvent | DelegatedEvent | DepositedEvent | PlayerLeftEvent | RolledBackEvent | OwnerChangedEvent | OwnerOfferedEvent | PayoutsPausedEvent | ResultsPostedEvent | SenderChangedEvent | OperatorClosedEvent | SignersChangedEvent | SignersChangingEvent | ClosingRequestedEvent | OperatorRegisteredEvent | UndelegationRequestedEvent;
