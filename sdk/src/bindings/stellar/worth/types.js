/**
* The first three are the guard's.
*/
export const Error = {
    /**
     * Fewer than three oracles have a price that is not stale.
     */
    1: { message: "TooFew" },
    /**
     * Three have one, but not three that agree.
     */
    2: { message: "Apart" },
    /**
     * The guard does not have the asset.
     */
    3: { message: "Unknown" },
    /**
     * The amount times the price does not fit.
     */
    4: { message: "TooLarge" }
};
