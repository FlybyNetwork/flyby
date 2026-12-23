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
