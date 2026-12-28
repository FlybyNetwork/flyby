import { Round } from './types.js';
import { Result, AssembledTransaction, Client as ContractClient, ClientOptions as ContractClientOptions, MethodOptions, ExternalExecutableRef } from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';
export interface Client {
    /**
     * One of the last ten.
     */
    round(args: {
        number: number;
    }, options?: MethodOptions): Promise<AssembledTransaction<Round | null>>;
    /**
     * The last ten rounds, newest first.
     */
    rounds(options?: MethodOptions): Promise<AssembledTransaction<Array<Round>>>;
    /**
     * A round that just ended. An error here is a refusal: the hub's `ActionRan` event says so, and all stays as it was.
     */
    flyby_action(args: {
        app: string | Address;
        data: Uint8Array;
    }, options?: MethodOptions): Promise<AssembledTransaction<Result<null, Error>>>;
}
export declare class Client extends ContractClient {
    readonly options: ContractClientOptions;
    constructor(options: ContractClientOptions);
    static deploy<T = Client>(args: {
        hub: string | Address;
        room: string | Address;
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
        round: (json: string) => AssembledTransaction<Round | null>;
        rounds: (json: string) => AssembledTransaction<Round[]>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
    /** @deprecated Use fromJson instead. */
    readonly fromJSON: {
        round: (json: string) => AssembledTransaction<Round | null>;
        rounds: (json: string) => AssembledTransaction<Round[]>;
        flyby_action: (json: string) => AssembledTransaction<Result<null, Error>>;
    };
}
