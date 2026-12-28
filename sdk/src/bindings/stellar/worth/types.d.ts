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
     * One of the oracles does not have the asset, or no price above zero for it.
     */
    1: {
        message: string;
    };
    2: {
        message: string;
    };
    /**
     * The two are over 10% apart.
     */
    3: {
        message: string;
    };
};
/**
 * Event: Worth
 */
export interface WorthEvent {
    name: "Worth";
    data: {
        asset: Asset;
        amount?: bigint;
        dollars?: bigint;
    };
}
export type ContractEvent = WorthEvent;
