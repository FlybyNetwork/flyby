/**
* The first two are the guard's.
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
     * The amount times the price does not fit.
     */
    3: { message: "TooLarge" }
};
