/**
 * Error Enum: Error
 */
export const Error = {
    /**
     * Fewer than three sources have a price that is not stale.
     */
    1: { message: "TooFew" },
    /**
     * Three have one, but not three that agree.
     */
    2: { message: "Apart" },
    /**
     * The guard has BTC and XLM.
     */
    3: { message: "Unknown" }
};
