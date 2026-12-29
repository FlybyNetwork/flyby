/**
 * Error Enum: Error
 */
export const Error = {
    1: { message: "BadState" },
    /**
     * The owner has not chosen a session yet.
     */
    2: { message: "NoSession" },
    3: { message: "NoLot" },
    4: { message: "BadTitle" },
    5: { message: "BadTime" },
    6: { message: "BadTop" },
    /**
     * The price is more than the seller signed as the most, or nothing at all.
     */
    7: { message: "BadPrice" }
};
