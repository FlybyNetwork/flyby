/**
* What the session saved last.
*/
export interface Save {
    high: bigint;
    /**
     * The lowest and highest price posted from the second `since` up to this one: 100 seconds, or
     * fewer after a silence. They leave out what came after an earlier save and before `since`.
     */
    low: bigint;
    price: bigint;
    /**
     * The exact Unix second of the price. It can be a few seconds ahead of the ledger's time.
     */
    second: bigint;
    since: bigint;
}
/**
 * Union: Asset
 */
export type Asset = {
    tag: "Stellar";
    values: readonly [string];
} | {
    tag: "Other";
    values: readonly [string];
};
/**
 * Error Enum: Error
 */
export declare const Error: {
    /**
     * The prices are already on a session.
     */
    1: {
        message: string;
    };
    2: {
        message: string;
    };
};
/**
 * Struct: PriceData
 */
export interface PriceData {
    price: bigint;
    timestamp: bigint;
}
