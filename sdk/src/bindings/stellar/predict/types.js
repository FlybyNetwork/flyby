/**
 * Error Enum: Error
 */
export const Error = {
    1: { message: "BadState" },
    2: { message: "NotAllowed" },
    /**
     * More is set aside for open bets than the market holds.
     */
    3: { message: "OwesTooMuch" },
    /**
     * A count fell, a bet that is here was changed, or there are more new bets than were counted.
     */
    4: { message: "GoesBack" },
    /**
     * A new bet started or ended at a price too far from the guard's.
     */
    5: { message: "TooFar" },
    /**
     * A bet ended at a time that has not come yet.
     */
    6: { message: "TooNew" }
};
