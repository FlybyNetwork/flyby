import { Program, Budget } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * Ends a budget early. The rest of the money comes back as if its time were up.
     */
    end(args: {
        owner: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Lets `programs` pay on the session for `time` seconds, out of one sum, and returns the number that
     * the budget has among its owner's. The money is added there, `total` at most.
     */
    open(args: {
        owner: string | Address;
        programs: Array<Program>;
        time: bigint;
        total: bigint;
        from: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    /**
     * Stops one of a budget's programs for good. The others go on, and what this one can't spend any more stays for them. The
     * session gets that as a record of its own, which comes back at once.
     */
    stop(args: {
        owner: string | Address;
        id: bigint;
        agent: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<bigint, Error>>>;
    budget(args: {
        owner: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<Budget, Error>>>;
    /**
     * How many budgets an owner has had. The next one gets this number.
     */
    budgets(args: {
        owner: string | Address;
    }, options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    /**
     * Ends a budget whose session did not answer `end`. This moves no money: whom the program paid keeps that,
     * and only the session can send the owner the rest, and only once.
     */
    rollback(args: {
        owner: string | Address;
        id: bigint;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * The rule that Stellar holds a session to: a budget pays only whom its owner named, and no more than they signed.
     */
    flyby_check(args: {
        key: Uint8Array;
        old: Uint8Array;
        new: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Chooses where budgets go. Whoever runs the session decides what becomes of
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
        end: (json: string) => AssembledTransaction<Result<number, Error>>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        stop: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        budget: (json: string) => AssembledTransaction<Result<Budget, Error>>;
        budgets: (json: string) => AssembledTransaction<bigint>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        end: (json: string) => AssembledTransaction<Result<number, Error>>;
        open: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        stop: (json: string) => AssembledTransaction<Result<bigint, Error>>;
        budget: (json: string) => AssembledTransaction<Result<Budget, Error>>;
        budgets: (json: string) => AssembledTransaction<bigint>;
        rollback: (json: string) => AssembledTransaction<Result<null, Error>>;
        flyby_check: (json: string) => AssembledTransaction<Result<null, Error>>;
        set_session: (json: string) => AssembledTransaction<void>;
        flyby_undelegate: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
