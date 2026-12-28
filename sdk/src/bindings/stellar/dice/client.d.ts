import { Score, Place } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Puts the user's place, now and later, under an account. The account signs the call. The
     * user, a key in a browser, has signed this contract's address and the account's. It is for
     * good, or an account that had it once could use that signature again.
     */
    keep(args: {
        user: string | Address;
        account: string | Address;
        signature: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Puts a player or an account back into the table with the best round that this contract has of
     * them. Somebody can push others out with many keys and then make one place of their own. So
     * anyone may ask for this, for anyone.
     */
    offer(args: {
        who: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The score on Stellar: the last one banked while on a session.
     */
    score(args: {
        user: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Score, Error>>>;
    /**
     * The best rounds, best first, one for each player.
     */
    table(options?: MethodOptions): Promise<AssembledTransaction<Array<Place>>>;
    /**
     * The best round of a player, or of all the players of an account, whatever its place. Of a
     * player with an account it is the account's, and the answer names that.
     */
    best_of(args: {
        who: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Place, Error>>>;
    /**
     * Hands the user's score to a session, where `player` may roll.
     */
    delegate(args: {
        user: string | Address;
        player: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Takes the score back from a session that did not answer the request. A session can commit
     * anything: if it is no score, the one it was lent stays.
     */
    rollback(args: {
        user: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Chooses where scores go. Whoever runs the session decides what becomes of
     * them there, so this is not up to the user.
     */
    set_session(args: {
        operator: number;
        engine_app: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<void>>;
    /**
     * A player beat their own best round: `data` is its sum, then their address.
     */
    flyby_action(args: {
        app: string | Address;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    flyby_undelegate(args: {
        key: Uint8Array;
        state: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Asks the session to bring the score home. A pot not banked is lost.
     */
    request_undelegation(args: {
        user: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<number>>;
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
        keep: (json: string) => AssembledTransaction<Result<null, Error>>;
        offer: (json: string) => AssembledTransaction<Result<null, Error>>;
        score: (json: string) => AssembledTransaction<Result<Score, Error>>;
        table: (json: string) => AssembledTransaction<Place[]>;
        best_of: (json: string) => AssembledTransaction<Result<Place, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<number>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        keep: (json: string) => AssembledTransaction<Result<null, Error>>;
        offer: (json: string) => AssembledTransaction<Result<null, Error>>;
        score: (json: string) => AssembledTransaction<Result<Score, Error>>;
        table: (json: string) => AssembledTransaction<Place[]>;
        best_of: (json: string) => AssembledTransaction<Result<Place, Error>>;
        delegate: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
        request_undelegation: (json: string) => AssembledTransaction<number>;
    };
}
