/**
 * Error Enum: Error
 */
export const Error = {
    /**
     * One of the oracles does not have the asset, or no price above zero for it.
     */
    1: { message: "NoPrice" },
    2: { message: "TooOld" },
    /**
     * The two are over 10% apart.
     */
    3: { message: "Disagree" }
};
