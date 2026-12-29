import { Allowance, Context } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * The ledger that took the payment whose signature is of `payload`, or none. This stays, so whoever lost an answer can
     * tell at any time whether it was paid.
     */
    paid(args: {
        payload: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<number | null>>;
    /**
     * Ends it and sends what is left to the owner, who can do so at any time. Once its time is up anyone can, so
     * that no money hangs on the owner.
     */
    close(options?: MethodOptions): Promise<AssembledTransaction<bigint>>;
    allowance(options?: MethodOptions): Promise<AssembledTransaction<Allowance>>;
    /**
     * Stellar asks this before each transfer that the program signed, and counts none that then fails. It logs no
     * event: who settles payments for shops may refuse one that brings any besides the token's own.
     */
    __check_auth(args: {
        payload: Uint8Array;
        signature: Uint8Array;
        contexts: Array<Context>;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
}
export declare class Client extends ContractClient {
    readonly options: ContractClientOptions;
    constructor(options: ContractClientOptions);
    static deploy<T = Client>(args: {
        owner: string | Address;
        agent: Uint8Array;
        token: string | Address;
        to: Array<string | Address>;
        per_minute: bigint;
        time: bigint;
        total: bigint;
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
        paid: (json: string) => AssembledTransaction<number | null>;
        close: (json: string) => AssembledTransaction<bigint>;
        allowance: (json: string) => AssembledTransaction<Allowance>;
        __check_auth: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        paid: (json: string) => AssembledTransaction<number | null>;
        close: (json: string) => AssembledTransaction<bigint>;
        allowance: (json: string) => AssembledTransaction<Allowance>;
        __check_auth: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
