/**
 * Error Enum: Error
 */
export const Error = {
    /**
     * One of the oracles does not have the asset.
     */
    1: { message: "NoPrice" },
    2: { message: "TooOld" },
    /**
     * The two are over 10% apart.
     */
    3: { message: "Disagree" }
};
