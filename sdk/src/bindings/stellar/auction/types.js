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
     * The price is not between the two that the seller signed, or more was kept than all bids can lose.
     */
    7: { message: "BadPrice" },
    /**
     * The lot's operator is not closed, so its session may still sell it.
     */
    8: { message: "StillOpen" },
    /**
     * The hub counts more for the seller than their lots sold for here. This lot's price may be in it.
     */
    9: { message: "MaybePaid" },
    /**
     * The lowest price is nothing, or above the top price.
     */
    10: { message: "BadLeast" }
};
