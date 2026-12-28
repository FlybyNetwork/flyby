/**
* The first four are the guard's.
*/
export declare const Error: {
    /**
     * Fewer than three oracles have a price that is not stale.
     */
    1: {
        message: string;
    };
    /**
     * Three have one, but not three that agree.
     */
    2: {
        message: string;
    };
    /**
     * The guard does not have the asset.
     */
    3: {
        message: string;
    };
    /**
     * The guard could not ask one of its oracles.
     */
    4: {
        message: string;
    };
    /**
     * The amount times the price does not fit.
     */
    5: {
        message: string;
    };
};
/**
 * Event: Worth
 */
export interface WorthEvent {
    name: "Worth";
    data: {
        asset: string;
        amount?: bigint;
        dollars?: bigint;
    };
}
export type ContractEvent = WorthEvent;
